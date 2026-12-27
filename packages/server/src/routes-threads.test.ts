import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, readFile, utimes, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import {
  threadFileHref,
  threadFileMarkdown,
  type SpaceFile,
} from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { resolveParticipant } from "./participant-store.ts"
import { threadsRouter } from "./routes/threads.ts"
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

  it("keeps an upload its uploader's own until a message links it outside code", async () => {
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
    const draft = "/api/threads/uploads/" + file.id
    expect((await reader.request(draft)).status).toBe(404)
    expect(await (await app.request(draft)).text()).toBe("Sample")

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

    // Reading threads isn't writing in them.
    app = buildApp({ ...finn, scopes: ["threads:read"] })
    const denied = await request("POST", path + "/messages", {
      body: "Denied",
      idempotencyKey: "denied",
    })
    expect(denied.status).toBe(403)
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
      members: { id: string; name: string }[]
      lastMessage: {
        id: string
        excerpt: string
        authorMemberId: string
        toMemberIds: string[]
      }
    }>
    expect(row?.lastMessage.id).toBe(String(long.json.messageId))
    expect(row?.lastMessage.excerpt).toStartWith("Status: report all good.")
    expect(row?.lastMessage.excerpt).toEndWith("…")
    expect(row?.lastMessage.excerpt.length).toBeLessThanOrEqual(280)
    expect(row?.lastMessage).not.toHaveProperty("body")
    // And who wrote it to whom: a phone tells its person only of their own.
    const named = (id?: string) =>
      row?.members.find((member) => member.id === id)?.name
    expect(named(row?.lastMessage.authorMemberId)).toBe("Finn")
    expect(row?.lastMessage.toMemberIds.map(named)).toEqual(["Atlas"])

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
  })})
