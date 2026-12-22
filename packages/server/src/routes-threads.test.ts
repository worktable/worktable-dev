import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import fc from "fast-check"
import { Hono } from "hono"
import {
  threadFileHref,
  threadFileMarkdown,
  type SpaceFile,
} from "@worktable/types"
import { ownerIdentity } from "./auth.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { pendingFor } from "./pending-list.ts"
import { resolveParticipant } from "./participant-store.ts"
import { threadsRouter } from "./routes/threads.ts"
import { setStorageLimitForTests } from "./storage-limit.ts"
import { postThreadMessage } from "./thread-service.ts"
import { writeSpace } from "./store.ts"
import type { TokenIdentity } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

let workspaceDir: string
let appDir: string
let app: Hono

const finn: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["threads:read", "threads:write"],
  agent: "claude-code@work",
  principal: {
    id: "token:finn",
    type: "agent",
    displayName: "Finn",
    authorizedBy: "local:owner",
  },
}
const atlas: TokenIdentity = {
  user: "owner",
  workspace: "test",
  scopes: ["threads:*"],
  agent: "openclaw@personal",
  principal: {
    id: "token:atlas",
    type: "agent",
    displayName: "Atlas",
    authorizedBy: "local:owner",
  },
}

function space(id: string): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: "Connected Agents",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

function buildApp(identity: TokenIdentity): Hono {
  const testApp = new Hono()
  testApp.use("*", async (c, next) => {
    c.set("identity", identity)
    await next()
  })
  testApp.route("/api/threads", threadsRouter)
  testApp.route("/api/spaces/:spaceId/threads", threadsRouter)
  return testApp
}

async function request(
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  )
  const json = await response.json().catch(() => ({}))
  return {
    status: response.status,
    json: json as Record<string, unknown>,
  }
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(
    join(tmpdir(), "worktable-thread-route-workspace-")
  )
  appDir = await mkdtemp(join(tmpdir(), "worktable-thread-route-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  await writeSpace(space("connected-agents"))
  await resolveParticipant(finn, {
    name: "Finn",
    defaultSpaceId: "connected-agents",
  })
  await resolveParticipant(atlas, {
    name: "Atlas",
    defaultSpaceId: "connected-agents",
  })
  app = buildApp(finn)
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("thread REST routes", () => {
  it("shares draft space across concurrent uploaders and frees it on removal", async () => {
    const upload = (client: Hono, body: string, declared?: string) =>
      client.request("/api/threads/uploads?name=notes.txt", {
        method: "PUT",
        headers: declared ? { "content-length": declared } : {},
        body,
      })
    const remove = async (client: Hono, response: Response) => {
      const id = (await response.json()).id
      const result = await client.request("/api/threads/uploads/" + id, {
        method: "DELETE",
      })
      expect(result.status).toBe(204)
    }
    const clients = [app, buildApp(atlas)]
    setStorageLimitForTests(10)
    try {
      const results = await Promise.all(
        clients.map((client) => upload(client, "123456", "6"))
      )
      expect(results.map((result) => result.status).sort()).toEqual([201, 413])
      const winner = results.findIndex((result) => result.ok)
      const other = clients[1 - winner]!
      // A stream with no declared length must fit alongside the saved draft.
      expect((await upload(other, "12345")).status).toBe(413)
      await remove(clients[winner]!, results[winner]!)
      const retry = await upload(other, "1234567890")
      expect(retry.status).toBe(201)
      await remove(other, retry)
    } finally {
      setStorageLimitForTests(null)
    }
  })

  it("plays a private media upload under its owner, then under the posted attachment", async () => {
    const previousPlayer = process.env["WORKTABLE_VIEWER_MEDIA"]
    try {
      process.env["WORKTABLE_VIEWER_MEDIA"] = "on"
      app = buildApp(ownerIdentity())
      const path = "/api/threads/uploads"
      const upload = await app.request(path + "?name=voice.opus", {
        method: "PUT",
        body: "OggS-voice-recording",
      })
      const file = await upload.json()
      const draft = path + "/" + file.id + "/playback"
      const read = (url: string) => app.request(url, { headers: { range: "bytes=5-9" } })
      const before = await read(draft)
      expect(before.status).toBe(206)
      expect(before.headers.get("content-type")).toBe("audio/ogg")
      expect(await before.text()).toBe("voice")
      expect((await buildApp(atlas).request(draft)).status).toBe(404)
      const posted = await request("POST", "/api/threads", {
        body: threadFileMarkdown(file),
        attachmentIds: [file.id],
        idempotencyKey: "publish-voice",
      })
      expect(posted.status).toBe(201)
      expect((await read(draft)).status).toBe(404)
      const response = await read(`/api/threads/${posted.json.threadId}/files/${file.id}/playback`)
      expect(response.headers.get("cache-control")).toBe("private, no-store")
      expect(await response.text()).toBe("voice")
    } finally {
      if (previousPlayer === undefined) delete process.env["WORKTABLE_VIEWER_MEDIA"]
      else process.env["WORKTABLE_VIEWER_MEDIA"] = previousPlayer
    }
  })

  it("previews a restored draft only for its uploader until removal", async () => {
    const path = "/api/threads/uploads"
    const upload = await app.request(path + "?name=notes.txt", {
      method: "PUT",
      body: "Private draft",
    })
    expect(upload.status).toBe(201)
    const url = path + "/" + (await upload.json()).id
    expect((await buildApp(atlas).request(url)).status).toBe(404)
    const preview = await app.request(url)
    expect(preview.headers.get("cache-control")).toBe("private, no-cache")
    expect(await preview.text()).toBe("Private draft")
    expect((await app.request(url, { method: "DELETE" })).status).toBe(204)
    expect((await app.request(url)).status).toBe(404)
  })

  it("publishes an upload only when a message links it outside code", async () => {
    const upload = await app.request("/api/threads/uploads?name=sample%3A2026.png", {
      method: "PUT",
      body: "Sample",
    })
    const file = await upload.json()
    const link = threadFileMarkdown(file)
    const created = await request("POST", "/api/threads", {
      body: [
        "Inline `" + link + "`",
        "```md\n" + link + "\n```",
        "    " + link,
        "\\" + link,
        "[unused]: " + threadFileHref(file),
      ].join("\n\n"),
      idempotencyKey: "example",
    })
    expect(created.status).toBe(201)
    const path = `/api/threads/${created.json.threadId}`
    const url = `${path}/files/${file.id}`
    const reader = buildApp(atlas)
    expect((await reader.request(url)).status).toBe(404)

    expect(await (await reader.request(path + "/shared")).json()).toEqual([])

    const incomplete = await request("POST", path + "/messages", {
      body: "```md\n" + link,
      attachmentIds: [file.id],
      idempotencyKey: "publish",
    })
    expect(incomplete.status).toBe(400)
    expect(incomplete.json.error).toContain("code block")

    const reply = await request("POST", path + "/messages", {
      body: `[Photo][shot]\n\n[shot]: ${threadFileHref(file).replace("/", "&#47;")}`,
      attachmentIds: [file.id],
      idempotencyKey: "publish",
    })
    expect(reply.status).toBe(200)
    const doc = "[Launch notes](/spaces/launch/documents/notes?wtRef=doc_notes)"
    await request("POST", path + "/messages", {
      body: doc + "\n\n" + doc,
      idempotencyKey: "linked-doc",
    })
    expect(await (await reader.request(path + "/shared")).json()).toEqual([
      expect.objectContaining({ kind: "doc", title: "Launch notes", documentId: "doc_notes" }),
      expect.objectContaining({ kind: "file", file, messageId: reply.json.messageId }),
    ])
    const posted = await reader.request(url)
    expect(await posted.text()).toBe("Sample")
    expect(posted.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable"
    )
    expect(posted.headers.get("vary")).toContain("Cookie")
    expect(posted.headers.get("vary")).toContain("Authorization")

    // A portable attachment name can still be invalid as a Space path.
    const writer = buildApp({ ...atlas, scopes: ["threads:*", "documents:write"] })
    const refused = await writer.request(url + "/save", {
      method: "POST",
      body: JSON.stringify({ spaceId: "connected-agents" }),
    })
    expect(refused.status).toBe(400)
    expect(await (await reader.request(url)).text()).toBe("Sample")
  })

  it("allows naming on released tools and rejects stale edits without changing the conversation", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    try {
      process.env.WORKTABLE_MCP_PREVIEW = "0"
      const created = await request("POST", "/api/threads", {
        to: "Atlas",
        body: "Can you help?",
        idempotencyKey: "rename-preview",
      })
      const path = `/api/threads/${created.json.threadId}`
      expect((await request("GET", path)).json.canRename).toBe(true)
      expect(
        (
          await request("POST", "/api/threads", {
            to: "Atlas",
            body: "Hello",
            title: "Topic",
            idempotencyKey: "title-disabled",
          })
        ).status
      ).toBe(201)
      expect((await request("GET", path)).json.canRename).toBe(true)
      expect(
        (
          await request("PATCH", path, {
            title: "New topic",
            expectedTitle: "Can you help?",
          })
        ).status
      ).toBe(200)
      expect(
        (
          await request("PATCH", path, {
            title: "Stale topic",
            expectedTitle: "Can you help?",
          })
        ).status
      ).toBe(409)
      expect(
        (await request("PATCH", path, { title: "two\nlines" })).status
      ).toBe(400)
      expect((await request("PATCH", path, { title: "  " })).status).toBe(400)
      expect((await request("GET", path)).json.thread).toMatchObject({
        title: "New topic",
        messages: [{ body: "Can you help?" }],
      })
      app = buildApp({ ...finn, scopes: ["threads:read"] })
      const readOnly = await request("GET", path)
      expect(readOnly.json.canRename).toBe(false)
      expect(
        (await request("PATCH", path, { title: "Forbidden" })).status
      ).toBe(403)
      // Who can't manage the thread can't settle its failed asks either.
      const { messages } = readOnly.json.thread as { messages: { id: string }[] }
      const asked = `${path}/messages/${messages[0]!.id}`
      for (const action of ["retry", "withdraw"])
        expect(
          (await request("POST", `${asked}/${action}`, { identityId: "any" }))
            .status
        ).toBe(403)
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("lets only a person in the app mark a place, settle a failed ask or see replies by opening a thread, not a connected app's token", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const person: TokenIdentity = {
        user: "owner",
        workspace: "test",
        scopes: ["*"],
        agent: null,
        principal: {
          id: "local:owner",
          type: "human",
          displayName: "Owner",
          authorizedBy: "local:owner",
        },
      }
      const connectedApp: TokenIdentity = {
        ...person,
        credentialClass: "resource",
        scopes: ["threads:*"],
      }
      app = buildApp(person)
      const created = await request("POST", "/api/threads", {
        to: "Atlas",
        body: "Plans for Friday?",
        idempotencyKey: "person-only",
      })
      const path = `/api/threads/${created.json.threadId}`
      const place = { sequence: 1 }
      expect((await request("PUT", `${path}/place`, place)).status).toBeLessThan(300)

      // Atlas answers: a reply waits for the person.
      await postThreadMessage(atlas, {
        location: created.json.location as { kind: "worktable" },
        threadId: created.json.threadId as string,
        body: "Friday is set.",
        idempotencyKey: "person-only-answer",
        inReplyTo: created.json.messageId as string,
        responseTo: created.json.messageId as string,
        responseIdentityId: null,
      })
      const waiting = async () => {
        const { participant } = await resolveParticipant(person)
        return (await pendingFor(participant.id)).filter(
          (entry) => entry.kind === "threadReply"
        ).length
      }
      expect(await waiting()).toBe(1)

      app = buildApp(connectedApp)
      expect((await request("PUT", `${path}/place`, place)).status).toBe(403)
      const asked = `${path}/messages/${created.json.messageId}`
      for (const action of ["retry", "withdraw"])
        expect(
          (await request("POST", `${asked}/${action}`, { identityId: "any" }))
            .status
        ).toBe(403)
      // Its reading the thread isn't the person seeing the reply.
      expect((await request("GET", path)).status).toBe(200)
      expect(await waiting()).toBe(1)

      app = buildApp(person)
      await request("GET", path)
      expect(await waiting()).toBe(0)
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("creates and filters Worktable and Space threads through the global surface", async () => {
    const worktableCreated = await request("POST", "/api/threads", {
      to: "Atlas",
      body: "A general Worktable conversation.",
      idempotencyKey: "route-worktable-create",
    })
    expect(worktableCreated.status).toBe(201)
    expect(worktableCreated.json.location).toEqual({ kind: "worktable" })

    const spaceCreated = await request(
      "POST",
      "/api/spaces/connected-agents/threads",
      {
        to: "Atlas",
        body: "A Space conversation.",
        idempotencyKey: "route-space-create",
      }
    )
    expect(spaceCreated.status).toBe(201)

    const all = await request("GET", "/api/threads")
    expect(all.status).toBe(200)
    expect((all.json.threads as unknown[]).length).toBe(2)

    const worktable = await request("GET", "/api/threads?location=worktable")
    expect(worktable.status).toBe(200)
    expect(worktable.json.threads).toMatchObject([
      { location: { kind: "worktable" } },
    ])

    const filteredSpace = await request(
      "GET",
      "/api/threads?location=space&spaceId=connected-agents"
    )
    expect(filteredSpace.status).toBe(200)
    expect(filteredSpace.json.threads).toMatchObject([
      {
        location: { kind: "space", spaceId: "connected-agents" },
        spaceId: "connected-agents",
      },
    ])

    for (const path of [
      "/api/threads?location=space",
      "/api/threads?location=worktable&spaceId=connected-agents",
      "/api/threads?spaceId=connected-agents",
    ]) {
      const invalid = await request("GET", path)
      expect(invalid.status).toBe(400)
      expect(invalid.json.code).toBe("VALIDATION_ERROR")
    }

    const rootFile = JSON.parse(
      await readFile(
        join(workspaceDir, "threads", `${worktableCreated.json.threadId}.json`),
        "utf8"
      )
    ) as Record<string, unknown>
    expect(rootFile).toMatchObject({
      version: 3,
      location: { kind: "worktable" },
    })
    expect(rootFile).not.toHaveProperty("spaceId")
  })

  it("moves a quiet thread to the archive until it is kept or gets a message", async () => {
    const created = await request("POST", "/api/threads", {
      to: "Atlas",
      body: "A question that was answered long ago.",
      idempotencyKey: "route-lifetime-create",
    })
    const threadId = created.json.threadId as string
    const listed = async (archived?: "exclude" | "only") => {
      const list = await request(
        "GET",
        `/api/threads${archived ? `?archived=${archived}` : ""}`
      )
      expect(list.status).toBe(200)
      return (list.json.threads as Array<{ id: string }>).map(
        (thread) => thread.id
      )
    }
    const choose = (state: string) =>
      request("PUT", `/api/threads/${threadId}/lifetime`, { state })

    expect(await listed("exclude")).toEqual([threadId])
    expect(await listed("only")).toEqual([])

    // Eight days pass without a message.
    const path = join(workspaceDir, "threads", `${threadId}.json`)
    const file = JSON.parse(await readFile(path, "utf8"))
    const longAgo = new Date(Date.now() - 8 * 86_400_000).toISOString()
    for (const message of file.messages) message.createdAt = longAgo
    await writeFile(path, `${JSON.stringify(file, null, 2)}\n`, "utf8")

    expect(await listed("exclude")).toEqual([])
    expect(await listed("only")).toEqual([threadId])
    // A list that names no filter still returns every thread.
    expect(await listed()).toEqual([threadId])

    const kept = await choose("kept")
    expect(kept.status).toBe(200)
    expect(kept.json).toMatchObject({
      threadId,
      lifetime: { state: "kept" },
      archived: false,
    })
    expect(await listed("exclude")).toEqual([threadId])

    // Giving up Keep starts the quiet period again rather than archiving at once.
    expect((await choose("temporary")).json.archived).toBe(false)
    expect(await listed("exclude")).toEqual([threadId])

    expect((await choose("archived")).json.archived).toBe(true)
    expect(await listed("exclude")).toEqual([])

    const reply = await request("POST", `/api/threads/${threadId}/messages`, {
      body: "One more thing.",
      idempotencyKey: "route-lifetime-reply",
    })
    expect(reply.status).toBe(200)
    expect(await listed("exclude")).toEqual([threadId])
    expect(await listed("only")).toEqual([])

    // A choice whose time cannot be read is ignored, not held against the
    // thread: its newest message is what counts.
    const edited = JSON.parse(await readFile(path, "utf8"))
    edited["worktable.threadLifetime"] = { state: "archived", at: "someday" }
    await writeFile(path, `${JSON.stringify(edited, null, 2)}\n`, "utf8")
    expect(await listed("exclude")).toEqual([threadId])

    expect((await choose("gone")).status).toBe(400)
    expect(
      (await request("GET", "/api/threads?archived=sometimes")).status
    ).toBe(400)
    app = buildApp({ ...finn, scopes: ["threads:read"] })
    expect((await choose("kept")).status).toBe(403)
  })

  it("creates, persists, lists, reads, and follows up in one thread", async () => {
    const created = await request(
      "POST",
      "/api/spaces/connected-agents/threads",
      {
        to: "Atlas",
        body: "Start a durable conversation.",
        idempotencyKey: "route-create",
        authorId: "ptc_spoofed",
      }
    )
    expect(created.status).toBe(201)
    const threadId = String(created.json.threadId)
    const listed = await request("GET", "/api/spaces/connected-agents/threads")
    expect(listed.status).toBe(200)
    expect((listed.json.threads as unknown[]).length).toBe(1)

    const queued = await request(
      "GET",
      "/api/spaces/connected-agents/threads?deliveryState=queued"
    )
    expect(queued.status).toBe(200)
    expect((queued.json.threads as unknown[]).length).toBe(1)

    const failed = await request(
      "GET",
      "/api/spaces/connected-agents/threads?deliveryState=failed"
    )
    expect(failed.status).toBe(200)
    expect((failed.json.threads as unknown[]).length).toBe(0)

    const assignment = await request(
      "PUT",
      `/api/spaces/connected-agents/threads/${threadId}/messages/${String(created.json.messageId)}/assignment`,
      { identityId: null }
    )
    expect(assignment.status).toBe(200)
    expect(assignment.json).toEqual({
      threadId,
      revision: expect.any(Number),
    })

    const followed = await request(
      "POST",
      `/api/spaces/connected-agents/threads/${threadId}/messages`,
      {
        body: "A second message in the same thread.",
        idempotencyKey: "route-follow-up",
        waitSeconds: 0,
      }
    )
    expect(followed.status).toBe(200)
    expect(followed.json.threadId).toBe(threadId)

    const read = await request(
      "GET",
      `/api/spaces/connected-agents/threads/${threadId}`
    )
    expect(read.status).toBe(200)
    const thread = read.json.thread as {
      members: Array<{ id: string; name: string }>
      messages: Array<{ authorMemberId: string; body: string }>
    }
    const finnMember = thread.members.find((member) => member.name === "Finn")
    expect(read.json.viewerMemberId).toBe(finnMember?.id)
    expect(thread.messages.map((message) => message.body)).toEqual([
      "Start a durable conversation.",
      "A second message in the same thread.",
    ])
    // The browser shows its reply from the response, without reading again.
    expect(followed.json.message).toEqual(thread.messages[1])
    expect(
      thread.messages.every(
        (message) => message.authorMemberId === finnMember?.id
      )
    ).toBe(true)

    const file = JSON.parse(
      await readFile(
        join(
          workspaceDir,
          "spaces",
          "connected-agents",
          "threads",
          `${threadId}.json`
        ),
        "utf8"
      )
    ) as { id: string }
    expect(file.id).toBe(threadId)

    const invalidCursor = await request(
      "GET",
      `/api/spaces/connected-agents/threads/${threadId}?after=not-a-number`
    )
    expect(invalidCursor.status).toBe(400)
    expect(invalidCursor.json.code).toBe("VALIDATION_ERROR")

    // List rows carry a short plain-text excerpt, not the whole message.
    const long = await request(
      "POST",
      `/api/spaces/connected-agents/threads/${threadId}/messages`,
      {
        body: `**Status:** [report](https://example.com/${"r".repeat(3_000)}) ${"all good. ".repeat(100)}`,
        idempotencyKey: "route-long-follow-up",
        waitSeconds: 0,
      }
    )
    const relisted = await request(
      "GET",
      "/api/spaces/connected-agents/threads"
    )
    const [row] = relisted.json.threads as Array<{
      lastMessage: { id: string; excerpt: string }
    }>
    expect(row?.lastMessage.id).toBe(String(long.json.messageId))
    expect(row?.lastMessage.excerpt).toStartWith("Status: report all good.")
    expect(row?.lastMessage.excerpt).toEndWith("…")
    expect(row?.lastMessage.excerpt.length).toBeLessThanOrEqual(280)
    expect(row?.lastMessage).not.toHaveProperty("body")

    // A message another process writes into the file shows in the next list,
    // also once the list trusts what it read, and when the writer keeps the
    // file's modification time.
    const threadFile = join(
      workspaceDir,
      "spaces",
      "connected-agents",
      "threads",
      `${threadId}.json`
    )
    const aMinuteAgo = new Date(Date.now() - 60_000)
    await utimes(threadFile, aMinuteAgo, aMinuteAgo)
    await request("GET", "/api/spaces/connected-agents/threads")
    const portable = JSON.parse(await readFile(threadFile, "utf8"))
    const previous = portable.messages.at(-1)
    portable.messages.push({
      id: "msg_writtenelsewhere",
      sequence: previous.sequence + 1,
      authorIdentityId: previous.authorIdentityId,
      authorMemberId: previous.authorMemberId,
      notifyIdentityIds: [],
      body: "Posted by another Worktable process.",
      idempotencyKey: "route-outside-writer",
      createdAt: new Date().toISOString(),
    })
    portable.revision += 1
    portable.updatedAt = new Date().toISOString()
    await writeFile(threadFile, `${JSON.stringify(portable, null, 2)}\n`)
    await utimes(threadFile, aMinuteAgo, aMinuteAgo)
    const outside = await request("GET", "/api/spaces/connected-agents/threads")
    const [outsideRow] = outside.json.threads as Array<{
      messageCount: number
      lastMessage: { id: string; excerpt: string }
    }>
    expect(outsideRow).toMatchObject({
      messageCount: portable.messages.length,
      lastMessage: {
        id: "msg_writtenelsewhere",
        excerpt: "Posted by another Worktable process.",
      },
    })
  })

  it("enforces the operation scopes at the REST boundary", async () => {
    app = buildApp({ ...finn, scopes: ["threads:read"] })
    const denied = await request(
      "POST",
      "/api/spaces/connected-agents/threads",
      {
        to: "Atlas",
        body: "Denied",
        idempotencyKey: "route-denied",
      }
    )
    expect(denied.status).toBe(403)
    expect(denied.json.code).toBe("FORBIDDEN")
  })

  it("says which member each credential posts as", async () => {
    const asFinn = await request("GET", "/api/threads/participants/self")
    app = buildApp(atlas)
    const asAtlas = await request("GET", "/api/threads/participants/self")
    expect(asFinn.json).toMatchObject({ kind: "agent", name: "Finn" })
    expect(asAtlas.json).toMatchObject({ kind: "agent", name: "Atlas" })
    expect(asAtlas.json.id).not.toBe(asFinn.json.id)

    app = buildApp({ ...finn, scopes: ["documents:read"] })
    expect((await request("GET", "/api/threads/participants/self")).status).toBe(403)
  })

  it("rejects an empty reply target before creating a thread", async () => {
    const invalid = await request(
      "POST",
      "/api/spaces/connected-agents/threads",
      {
        to: "Atlas",
        body: "This must not become a server error.",
        idempotencyKey: "empty-rest-reply-target",
        inReplyTo: "",
      }
    )
    expect(invalid.status).toBe(400)
    expect(invalid.json.code).toBe("VALIDATION_ERROR")

    const listed = await request("GET", "/api/spaces/connected-agents/threads")
    expect(listed.json.threads).toEqual([])
  })

  it("does not report a missing Space as an empty thread list", async () => {
    const missing = await request("GET", "/api/spaces/missing-space/threads")
    expect(missing.status).toBe(400)
    expect(missing.json.code).toBe("THREAD_SPACE_MISMATCH")
  })

  it("returns a retryable service error when idempotency cannot be scanned safely", async () => {
    const input = {
      to: "Atlas",
      body: "Create this exactly once.",
      idempotencyKey: "route-incomplete-scan",
    }
    const created = await request(
      "POST",
      "/api/spaces/connected-agents/threads",
      input
    )
    expect(created.status).toBe(201)
    await writeFile(
      join(
        workspaceDir,
        "spaces",
        "connected-agents",
        "threads",
        "thr_unreadable.json"
      ),
      '{"type":',
      "utf8"
    )

    const retry = await request(
      "POST",
      "/api/spaces/connected-agents/threads",
      input
    )
    expect(retry.status).toBe(503)
    expect(retry.json.code).toBe("THREAD_STORE_INCOMPLETE")
  })

  it("rejects encoded traversal segments without touching outside files", async () => {
    const sentinel = join(workspaceDir, "sentinel.txt")
    await writeFile(sentinel, "safe", "utf8")
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          "..",
          "../sentinel",
          "../../sentinel",
          "thr_ok/../../sentinel",
          ".",
          "thr_%"
        ),
        async (unsafeId) => {
          const encoded = encodeURIComponent(unsafeId)
          const response = await request(
            "GET",
            `/api/spaces/connected-agents/threads/${encoded}`
          )
          expect(response.status).not.toBe(200)
          expect(await readFile(sentinel, "utf8")).toBe("safe")
        }
      ),
      { numRuns: 24 }
    )
  })
})
