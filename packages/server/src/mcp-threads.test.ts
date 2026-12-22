import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
  spyOn,
} from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { SpaceFile } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { fileLinksRouter } from "./routes/file-links.ts"
import { ownerIdentity } from "./auth.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import * as threadWaiters from "./thread-waiters.ts"
import {
  listParticipantBindings,
  resolveParticipant,
} from "./participant-store.ts"
import { writeSpace } from "./store.ts"
import { setStorageLimitForTests } from "./storage-limit.ts"
import { postThreadMessage, readThreadMessages } from "./thread-service.ts"
import {
  createToken,
  revokeToken,
  type RequestPrincipal,
  verifyToken,
} from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { drainWorkspaceChanges, onWorkspaceChange } from "./workspace-events.ts"

let workspaceDir: string
let appDir: string
const clients: Client[] = []

const finn: RequestPrincipal = {
  id: "token:finn",
  type: "agent",
  displayName: "Finn",
  authorizedBy: "local:owner",
}
const atlas: RequestPrincipal = {
  id: "token:atlas",
  type: "agent",
  displayName: "Atlas",
  authorizedBy: "local:owner",
}
const mara: RequestPrincipal = {
  id: "token:mara",
  type: "agent",
  displayName: "Mara",
  authorizedBy: "local:owner",
}
const nova: RequestPrincipal = {
  id: "token:nova",
  type: "agent",
  displayName: "Nova",
  authorizedBy: "local:owner",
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

async function connect(
  agent: string,
  principal: RequestPrincipal,
  scopes: string[],
  clientName = agent,
  surface: "released" | "preview" = "released",
  requestSignal?: AbortSignal,
  urlOrigin?: string
): Promise<Client> {
  const server = createWorktableMcpServer({
    version: "test",
    surface,
    scopes,
    identity: { agent, principal },
    principal,
    requestSignal,
    urlOrigin,
  })
  const client = new Client({ name: clientName, version: "1" })
  clients.push(client)
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ])
  return client
}

async function call(
  client: Client,
  name: string,
  request: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const response = await client.callTool({
    name,
    arguments: { request },
  })
  if (response.isError) {
    throw new Error(`Tool ${name} failed: ${JSON.stringify(response.content)}`)
  }
  const item = (response as { content: Array<{ type: string; text?: string }> })
    .content[0]
  if (!item || item.type !== "text") {
    throw new Error(`Missing text response for ${name}`)
  }
  const parsed = JSON.parse(item.text ?? "") as Record<string, unknown>
  expect(response.structuredContent).toEqual(parsed)
  return parsed
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(
    join(tmpdir(), "worktable-mcp-thread-workspace-")
  )
  appDir = await mkdtemp(join(tmpdir(), "worktable-mcp-thread-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  await writeSpace(space("connected-agents"))
  await resolveParticipant(
    { agent: "openclaw@personal", principal: atlas },
    { name: "Atlas", defaultSpaceId: "connected-agents" }
  )
  await resolveParticipant(
    { agent: "claude-code@work", principal: finn },
    { name: "Finn", defaultSpaceId: "connected-agents" }
  )
})

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("thread MCP operations", () => {
  it("lets a conversation-scoped agent register only its own participant", async () => {
    const client = await connect("openclaw@cloud-install", mara, [
      "threads:participate",
    ])
    const first = await call(client, "worktable_thread_delivery", {
      action: "register_participant",
      name: "Mara Cloud",
    })
    const second = await call(client, "worktable_thread_delivery", {
      action: "register_participant",
      name: "Mara Cloud",
    })
    expect(second).toEqual(first)
    expect(first.participant).toMatchObject({
      kind: "agent",
      name: "Mara Cloud",
    })
    await expect(
      call(client, "worktable_threads_write", {
        action: "post",
        to: "Atlas",
        body: "This scope cannot post directly.",
        idempotencyKey: "registration-is-not-write",
      })
    ).rejects.toThrow()
  })

  it("offers creation titles and conditional rename to released clients", async () => {
    const preview = await connect(
      "claude-code@work",
      finn,
      ["threads:*"],
      "preview-agent",
      "preview"
    )
    const released = await connect("claude-code@work", finn, ["threads:*"])
    const post = {
      action: "post",
      to: "Atlas",
      body: "Please review the plan",
      title: "Launch review",
      idempotencyKey: "preview-topic",
    }
    const created = await call(preview, "worktable_threads_write", post)
    const rename = {
      action: "rename",
      location: created.location,
      threadId: created.threadId,
      title: "Launch readiness",
    }
    expect(
      await call(preview, "worktable_threads_write", {
        ...rename,
        onlyIfAutomatic: true,
      })
    ).toMatchObject({ title: "Launch review" })
    expect(
      await call(preview, "worktable_threads_write", rename)
    ).toMatchObject({ title: "Launch readiness" })
    expect(
      (await call(preview, "worktable_threads_write", post)).messageId
    ).toBe(created.messageId)
    expect(await call(released, "worktable_threads_write", rename)).toMatchObject({ title: "Launch readiness" })
    expect(await call(released, "worktable_threads_write", {
      ...post,
      idempotencyKey: "released-title",
    })).toHaveProperty("messageId")
  })

  it("defaults new participants to Worktable and supports location filtering", async () => {
    await resolveParticipant(
      { agent: "codex@new-install", principal: nova },
      { name: "Nova" }
    )
    const client = await connect("codex@new-install", nova, [
      "threads:read",
      "threads:write",
    ])
    const posted = await call(client, "worktable_threads_write", {
      action: "post",
      to: "Atlas",
      body: "Start without a legacy default Space.",
      idempotencyKey: "mcp-worktable-default",
      waitSeconds: 0,
    })
    expect(posted.location).toEqual({ kind: "worktable" })

    const all = await call(client, "worktable_threads_read", {
      action: "list",
    })
    expect(all.threads).toMatchObject([{ location: { kind: "worktable" } }])
    const worktable = await call(client, "worktable_threads_read", {
      action: "list",
      location: { kind: "worktable" },
    })
    expect(worktable.threads).toHaveLength(1)
    const space = await call(client, "worktable_threads_read", {
      action: "list",
      location: { kind: "space", spaceId: "connected-agents" },
    })
    expect(space.threads).toEqual([])

    await expect(
      call(client, "worktable_threads_read", {
        action: "list",
        location: { kind: "worktable" },
        spaceId: "connected-agents",
      })
    ).rejects.toThrow("location and deprecated spaceId")
  })

  it("upgrades an existing adapter binding when its delivery claim supports locations", async () => {
    const client = await connect("openclaw@personal", atlas, [
      "threads:participate",
    ])
    expect(
      (await listParticipantBindings()).find(
        ({ participant }) => participant.name === "Atlas"
      )?.threadLocationVersion
    ).toBeUndefined()

    await call(client, "worktable_thread_delivery", {
      action: "claim",
      waitSeconds: 0,
      threadLocationVersion: 2,
    })

    expect(
      (await listParticipantBindings()).find(
        ({ participant }) => participant.name === "Atlas"
      )?.threadLocationVersion
    ).toBe(2)
  })

  it("carries a reply through the same durable thread across two identities", async () => {
    const finnClient = await connect("claude-code@work", finn, [
      "threads:read",
      "threads:write",
    ])
    const atlasClient = await connect("openclaw@personal", atlas, [
      "threads:read",
      "threads:write",
      "threads:participate",
    ])

    const posted = await call(finnClient, "worktable_threads_write", {
      action: "post",
      to: "Atlas",
      body: "Please inspect the channel seam.",
      idempotencyKey: "mcp-finn-1",
      waitSeconds: 0,
    })
    expect(posted.createdThread).toBe(true)

    const claimed = await call(atlasClient, "worktable_thread_delivery", {
      action: "claim",
      waitSeconds: 0,
    })
    const delivery = claimed.delivery as Record<string, unknown>
    expect((delivery.message as Record<string, unknown>).body).toBe(
      "Please inspect the channel seam."
    )

    await call(atlasClient, "worktable_thread_delivery", {
      action: "accept",
      messageId: delivery.messageId,
      leaseId: delivery.leaseId,
    })
    await call(atlasClient, "worktable_thread_delivery", {
      action: "progress",
      messageId: delivery.messageId,
      leaseId: delivery.leaseId,
      phase: "receiving",
      receivedCharacters: 81,
    })
    const replied = await call(atlasClient, "worktable_threads_write", {
      action: "post",
      threadId: posted.threadId,
      inReplyTo: posted.messageId,
      responseTo: posted.messageId,
      body: "The external channel path supports the required continuity.",
      idempotencyKey: "mcp-atlas-1",
      expectsReply: false,
    })
    expect(replied.threadId).toBe(posted.threadId)

    const read = await call(finnClient, "worktable_threads_read", {
      action: "read",
      threadId: posted.threadId,
      after: posted.cursor,
    })
    expect(
      (read.messages as Array<Record<string, unknown>>).map(
        (message) => message.body
      )
    ).toEqual(["The external channel path supports the required continuity."])
  })

  it("takes nothing for a runtime that went away while its claim waited", async () => {
    const finnClient = await connect("claude-code@work", finn, [
      "threads:read",
      "threads:write",
    ])
    const left = new AbortController()
    const leaving = await connect(
      "openclaw@personal",
      atlas,
      ["threads:participate"],
      "openclaw@personal",
      "released",
      left.signal
    )
    // Abort once the claim is parked on its wait, not before it gets there.
    const parked = Promise.withResolvers<void>()
    const wait = threadWaiters.waitForInboxSignal
    const watching = spyOn(threadWaiters, "waitForInboxSignal").mockImplementation(
      (...args) => {
        parked.resolve()
        return wait(...args)
      }
    )
    try {
      const waiting = call(leaving, "worktable_thread_delivery", {
        action: "claim",
        waitSeconds: 20,
      })
      await parked.promise
      left.abort()
      // The wait ends at once, well inside the test's timeout.
      expect((await waiting).delivery).toBeNull()
    } finally {
      watching.mockRestore()
    }
    // Work that arrives after goes to the next live claim, unspent.
    const posted = await call(finnClient, "worktable_threads_write", {
      action: "post",
      to: "Atlas",
      body: "Check the launch numbers.",
      idempotencyKey: "mcp-claim-left",
      waitSeconds: 0,
    })

    const back = await connect("openclaw@personal", atlas, [
      "threads:participate",
    ])
    expect(
      (
        await call(back, "worktable_thread_delivery", {
          action: "claim",
          waitSeconds: 0,
        })
      ).delivery
    ).toMatchObject({ messageId: posted.messageId, attempt: 1 })
  })

  it("normalizes idempotency keys before persisting and comparing retries", async () => {
    const client = await connect("claude-code@work", finn, [
      "threads:read",
      "threads:write",
    ])
    const request = {
      action: "post",
      to: "Atlas",
      body: "Normalize this retry key.",
      idempotencyKey: "  normalized-mcp-key  ",
      waitSeconds: 0,
    }
    const first = await call(client, "worktable_threads_write", request)
    const retry = await call(client, "worktable_threads_write", request)

    expect(retry.threadId).toBe(first.threadId)
    expect(retry.messageId).toBe(first.messageId)
    const read = await call(client, "worktable_threads_read", {
      action: "read",
      threadId: first.threadId,
    })
    expect(
      (read.messages as Array<{ idempotencyKey: string }>)[0]?.idempotencyKey
    ).toBe("normalized-mcp-key")
  })

  it("rejects an empty reply target at the MCP boundary", async () => {
    const client = await connect("claude-code@work", finn, [
      "threads:read",
      "threads:write",
    ])
    await expect(
      call(client, "worktable_threads_write", {
        action: "post",
        to: "Atlas",
        body: "This must fail validation.",
        idempotencyKey: "empty-mcp-reply-target",
        inReplyTo: "",
      })
    ).rejects.toThrow()

    const listed = await call(client, "worktable_threads_read", {
      action: "list",
      spaceId: "connected-agents",
    })
    expect(listed.threads).toEqual([])
  })

  it("exposes workspace threads to every agent with thread read access", async () => {
    await resolveParticipant(
      { agent: "codex@elsewhere", principal: mara },
      { name: "Mara", defaultSpaceId: "connected-agents" }
    )
    const finnClient = await connect("claude-code@work", finn, [
      "threads:read",
      "threads:write",
    ])
    const maraClient = await connect("codex@elsewhere", mara, ["threads:read"])
    const posted = await call(finnClient, "worktable_threads_write", {
      action: "post",
      to: "Atlas",
      spaceId: "connected-agents",
      body: "Workspace collaborators can discover this.",
      idempotencyKey: "workspace-mcp-thread",
      waitSeconds: 0,
    })

    const listed = await call(maraClient, "worktable_threads_read", {
      action: "list",
      spaceId: "connected-agents",
    })
    expect(listed.threads).toHaveLength(1)
    const read = await call(maraClient, "worktable_threads_read", {
      action: "read",
      threadId: posted.threadId,
    })
    expect((read.thread as { id: string }).id).toBe(posted.threadId as string)

    // The message waits for Atlas, not Mara: Mara's list never shows Atlas's
    // delivery as hers, so she can't take its request for her own.
    const queued = { action: "list", spaceId: "connected-agents", deliveryState: "queued" }
    expect((listed.threads as Array<{ activity?: unknown }>)[0]!.activity).toBeUndefined()
    expect((await call(maraClient, "worktable_threads_read", queued)).threads).toEqual([])
    const atlasClient = await connect("openclaw@personal", atlas, ["threads:read"])
    // Atlas's answer also carries its notices; the list is what matters here.
    const atlasAnswer = await atlasClient.callTool({ name: "worktable_threads_read", arguments: { request: queued } })
    const atlasQueued = (atlasAnswer.structuredContent as { threads: Array<{ id: string; activity?: { state: string } }> }).threads
    expect(atlasQueued.map((thread) => [thread.id, thread.activity?.state])).toEqual([[posted.threadId as string, "queued"]])
  })

  it("does not report a missing Space as an empty MCP thread list", async () => {
    const client = await connect("claude-code@work", finn, ["threads:read"])
    await expect(
      call(client, "worktable_threads_read", {
        action: "list",
        spaceId: "missing-space",
      })
    ).rejects.toThrow("THREAD_SPACE_MISMATCH")
  })

  it("leaves archived threads out of the preview list and still reaches them", async () => {
    const scopes = ["threads:read", "threads:write"]
    const preview = await connect(
      "claude-code@work",
      finn,
      scopes,
      "claude-code@work",
      "preview"
    )
    const released = await connect("claude-code@work", finn, scopes)
    const flat = async (client: Client, args: Record<string, unknown>) => {
      const response = await client.callTool({
        name: "worktable_threads_read",
        arguments: args,
      })
      expect(response.isError ?? false).toBe(false)
      return response.structuredContent as {
        threads?: Array<{ id: string; archived?: boolean }>
        messages?: unknown[]
      }
    }
    const ids = async (client: Client, args: Record<string, unknown> = {}) =>
      ((await flat(client, args)).threads ?? []).map((thread) => thread.id)

    // One thread went quiet nine days ago; the other is from today.
    setSystemTime(new Date(Date.now() - 9 * 86_400_000))
    const start = async (body: string, idempotencyKey: string) =>
      (
        await call(preview, "worktable_threads_write", {
          action: "post",
          to: "Atlas",
          body,
          idempotencyKey,
          waitSeconds: 0,
        })
      ).threadId as string
    let quiet: string
    try {
      quiet = await start("An old question.", "mcp-archived-quiet")
    } finally {
      setSystemTime()
    }
    const fresh = await start("Today's question.", "mcp-archived-fresh")

    expect(await ids(preview)).toEqual([fresh])
    const everything = (await flat(preview, { includeArchived: true })).threads!
    expect(everything.map(({ id, archived }) => [id, archived])).toEqual([
      [fresh, undefined],
      [quiet, true],
    ])
    // The archived thread still reads by its id.
    expect((await flat(preview, { threadId: quiet })).messages).toHaveLength(1)

    // The released listing and the earlier grouped call keep the whole list.
    expect(await ids(released)).toEqual([fresh, quiet])
    expect(
      (await released.callTool({
        name: "worktable_threads_read",
        arguments: { includeArchived: true },
      })).isError
    ).toBe(true)
    const grouped = await call(preview, "worktable_threads_read", {
      action: "list",
    })
    expect(
      (grouped.threads as Array<{ id: string }>).map((thread) => thread.id)
    ).toEqual([fresh, quiet])
  })

  it("lets an agent acknowledge a message with a reaction that asks nobody, on the preview surface only", async () => {
    const scopes = ["threads:read", "threads:write", "threads:participate"]
    const finnPreview = await connect("claude-code@work", finn, scopes, "claude-code@work", "preview")
    const finnReleased = await connect("claude-code@work", finn, scopes)
    const atlasPreview = await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview")
    const flat = async (client: Client, name: string, args: Record<string, unknown>) => {
      const response = await client.callTool({ name, arguments: args })
      return {
        error: response.isError ?? false,
        result: response.structuredContent as Record<string, unknown>,
      }
    }
    const posted = await call(atlasPreview, "worktable_threads_write", {
      action: "post",
      to: "Finn",
      body: "Deployed the fix.",
      idempotencyKey: "mcp-react-1",
      expectsReply: false,
    })
    const where = { location: { kind: "space", spaceId: "connected-agents" }, threadId: posted.threadId }
    const thread = (client: Client) =>
      flat(client, "worktable_threads_read", { threadId: posted.threadId })

    const before = (await thread(finnPreview)).result
    const reacted = await flat(finnPreview, "worktable_threads_update", {
      ...where,
      messageId: posted.messageId,
      emoji: "❤",
    })
    expect(reacted.error).toBe(false)
    expect(reacted.result.message).toMatchObject({
      reactions: [{ emoji: "❤️", kind: "agent", name: "Finn" }],
    })
    // The same emoji again is one reaction, and a second emoji is another.
    await flat(finnPreview, "worktable_threads_update", { ...where, messageId: posted.messageId, emoji: "❤️" })
    await flat(finnPreview, "worktable_threads_update", { ...where, messageId: posted.messageId, emoji: "👀" })

    const after = (await thread(atlasPreview)).result
    const message = (after.messages as Array<Record<string, unknown>>)[0]!
    expect((message.reactions as Array<{ emoji: string }>).map((reaction) => reaction.emoji)).toEqual(["❤️", "👀"])
    // Nothing new was said: no new message, the thread didn't move, and
    // nobody was asked anything.
    expect(after.messages).toHaveLength(1)
    expect((after.thread as { updatedAt: string }).updatedAt).toBe(
      (before.thread as { updatedAt: string }).updatedAt
    )
    expect(await call(atlasPreview, "worktable_thread_delivery", { action: "claim", waitSeconds: 0 })).toMatchObject({ delivery: null })

    // A runtime still claims work in a thread whose messages carry what only
    // the preview surface returns: reactions, and whom a reply answers.
    await call(finnPreview, "worktable_threads_write", {
      action: "post",
      ...where,
      inReplyTo: posted.messageId,
      body: "Thanks, checking it now.",
      idempotencyKey: "mcp-react-answer",
      expectsReply: false,
    })
    const ask = await call(finnPreview, "worktable_threads_write", {
      action: "post",
      ...where,
      to: "Atlas",
      body: "Can you confirm the deploy finished?",
      idempotencyKey: "mcp-react-ask",
      expectsReply: true,
    })
    // A client checks results against the schemas it was listed, as Grok's does.
    await atlasPreview.listTools()
    const claim = await atlasPreview.callTool({
      name: "worktable_delivery_claim",
      arguments: { waitSeconds: 0, threadLocationVersion: 2 },
    })
    expect(claim.isError ?? false, JSON.stringify(claim.content).slice(0, 400)).toBe(false)
    const claimed = (claim.structuredContent as Record<string, unknown>).delivery as {
      messageId: string
      thread: { messages: Array<Record<string, unknown>> }
    }
    expect(claimed.messageId).toBe(ask.messageId as string)
    expect(claimed.thread.messages.some((m) => "reactions" in m)).toBe(true)
    expect(claimed.thread.messages.some((m) => "answers" in m)).toBe(true)

    // Not one emoji, or nothing to react to: refused.
    expect((await flat(finnPreview, "worktable_threads_update", { ...where, messageId: posted.messageId, emoji: "ok" })).error).toBe(true)
    expect((await flat(finnPreview, "worktable_threads_update", { ...where, emoji: "👍" })).error).toBe(true)

    await flat(finnPreview, "worktable_threads_update", { ...where, messageId: posted.messageId, emoji: "👀", remove: true })
    const removed = (await thread(atlasPreview)).result.messages as Array<Record<string, unknown>>
    expect((removed[0]!.reactions as Array<{ emoji: string }>).map((reaction) => reaction.emoji)).toEqual(["❤️"])

    // The released surface neither takes nor returns reactions.
    expect((await flat(finnReleased, "worktable_threads_update", { ...where, messageId: posted.messageId, emoji: "👍" })).error).toBe(true)
    expect(
      (await finnReleased.callTool({
        name: "worktable_threads_write",
        arguments: { request: { action: "react", ...where, messageId: posted.messageId, emoji: "👍" } },
      })).isError
    ).toBe(true)
    const released = (await thread(finnReleased)).result.messages as Array<Record<string, unknown>>
    expect(released[0]).not.toHaveProperty("reactions")
  })

  it("hands a runtime that takes turns everything waiting in a thread under one lease, on the preview surface only", async () => {
    const scopes = ["threads:read", "threads:write", "threads:participate"]
    const finnClient = await connect("claude-code@work", finn, scopes)
    const atlasPreview = await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview")
    const atlasReleased = await connect("openclaw@personal", atlas, scopes)
    // A client checks results against the schemas it was listed.
    await atlasPreview.listTools()
    type Turn = {
      messageId: string
      threadId: string
      leaseId: string
      location: unknown
      turn: { asks: string[]; messages: Array<{ id: string }> }
    }
    const claim = async (client: Client) => {
      const response = await client.callTool({
        name: "worktable_delivery_claim",
        arguments: { waitSeconds: 0, threadLocationVersion: 2, turns: true },
      })
      expect(response.isError ?? false, JSON.stringify(response.content).slice(0, 400)).toBe(false)
      return (response.structuredContent as { delivery: Turn | null }).delivery
    }
    const post = async (body: string, extra: Record<string, unknown> = {}) =>
      (await call(finnClient, "worktable_threads_write", {
        action: "post",
        body,
        idempotencyKey: `turns-${body}`,
        ...extra,
      })) as { threadId: string; messageId: string }
    // Answers, and returns what others had said since its turn began, which
    // it reads before posting again.
    const answer = async (delivery: Turn, messageId: string, readThrough?: number): Promise<string[]> => {
      const response = await atlasPreview.callTool({
        name: "worktable_threads_post",
        arguments: {
          location: delivery.location,
          threadId: delivery.threadId,
          body: `Done: ${messageId}`,
          idempotencyKey: `turns-answer-${messageId}`,
          inReplyTo: messageId,
          responseTo: messageId,
          notifyIdentityIds: [],
          responseIdentityId: null,
          deliveryLeaseId: delivery.leaseId,
          ...(readThrough === undefined ? {} : { readThrough }),
        },
      })
      if (!response.isError) return []
      const moved = JSON.parse((response.content as Array<{ text: string }>)[0]!.text) as {
        code: string
        messages: Array<{ body: string }>
        readThrough: number
      }
      expect(moved.code, JSON.stringify(moved).slice(0, 400)).toBe("CONVERSATION_MOVED")
      expect(await answer(delivery, messageId, moved.readThrough)).toEqual([])
      return moved.messages.map((message) => message.body)
    }

    const first = await post("Check the launch link.", { to: "Atlas" })
    const where = { threadId: first.threadId }
    const second = await post("And the press page.", where)
    // Preview: both asks, oldest first, under one lease.
    const turn = (await claim(atlasPreview))!
    expect(turn.turn.asks).toEqual([first.messageId, second.messageId])
    expect(turn.messageId).toBe(first.messageId)
    expect(await claim(atlasPreview)).toBeNull()
    // Said while the turn is out: it waits for the next one.
    const added = await post("Use staging, not production.", {
      ...where,
      responseIdentityId: null,
      notifyIdentityIds: [],
    })
    const third = await post("Then tell Finn.", where)
    // Answering shows what was said since. The one answer, named to the
    // first ask, answers the turn's other ask too, and ends the turn.
    expect(await answer(turn, first.messageId)).toEqual([
      "Use staging, not production.",
      "Then tell Finn.",
    ])
    const read = (await call(finnClient, "worktable_threads_read", {
      action: "read",
      threadId: first.threadId,
    })) as { thread: { messages: Array<{ id: string; body: string; responseRequest?: { status: string; respondedBy?: string } }> } }
    const answered = read.thread.messages.find((message) => message.body === `Done: ${first.messageId}`)!
    expect(read.thread.messages.find((message) => message.id === second.messageId)?.responseRequest).toMatchObject({
      status: "responded",
      respondedBy: answered.id,
    })
    expect(read.thread).not.toHaveProperty("turnAnswers")
    // Sent again after a lost response, the same answer is the same message.
    expect(await answer(turn, first.messageId)).toEqual([])
    // Answered by the turn, the second ask takes no answer of its own.
    const direct = await atlasPreview.callTool({
      name: "worktable_threads_post",
      arguments: {
        location: turn.location,
        threadId: turn.threadId,
        body: "The press page is fine.",
        idempotencyKey: "turns-direct-second",
        inReplyTo: second.messageId,
        responseTo: second.messageId,
        notifyIdentityIds: [],
        responseIdentityId: null,
      },
    })
    expect(direct.isError).toBe(true)

    // Nothing waits on the turn's lease: the ask said since comes at once,
    // not marked interrupted; the line Atlas read before posting doesn't
    // come back as a turn of its own.
    const next = (await claim(atlasPreview))!
    expect(next).not.toHaveProperty("interrupted")
    expect(next.turn.messages.map((message) => message.id)).toEqual([
      third.messageId,
    ])
    void added
    expect(next.turn.asks).toEqual([third.messageId])
    expect(next.messageId).toBe(third.messageId)
    await answer(next, third.messageId)
    // Its last ask answered, the turn is over, the line it carried with it too.
    expect(await claim(atlasPreview)).toBeNull()

    // Released: one message per claim, whatever the runtime asks for.
    const other = await post("Check the docs site.", { to: "Atlas" })
    await post("And its search.", { threadId: other.threadId })
    const single = await call(atlasReleased, "worktable_thread_delivery", {
      action: "claim",
      waitSeconds: 0,
      threadLocationVersion: 2,
      turns: true,
    })
    expect(single.delivery).toMatchObject({ messageId: other.messageId })
    expect(single.delivery).not.toHaveProperty("turn")
  })

  it("hands back a turn its runtime went quiet on, flagged as interrupted on the preview surface only", async () => {
    const scopes = ["threads:read", "threads:write", "threads:participate"]
    const finnClient = await connect("claude-code@work", finn, scopes)
    const surfaces = {
      preview: await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview"),
      released: await connect("openclaw@personal", atlas, scopes),
    }
    // A client checks results against the schemas it was listed.
    await surfaces.preview.listTools()
    const claim = async (client: Client) => {
      const response = await client.callTool({
        name: "worktable_delivery_claim",
        arguments: { waitSeconds: 0, threadLocationVersion: 2 },
      })
      expect(response.isError ?? false, JSON.stringify(response.content).slice(0, 400)).toBe(false)
      return (response.structuredContent as {
        delivery: { messageId: string; leaseId: string; attempt: number; interrupted?: true } | null
      }).delivery!
    }
    for (const [surface, client] of Object.entries(surfaces)) {
      const ask = (await call(finnClient, "worktable_threads_write", {
        action: "post",
        to: "Atlas",
        body: `Send the pilot email (${surface}).`,
        idempotencyKey: `interrupted-${surface}`,
      })) as { messageId: string }
      const first = await claim(client)
      expect(first.messageId).toBe(ask.messageId)
      await client.callTool({
        name: "worktable_delivery_report",
        arguments: { messageId: first.messageId, leaseId: first.leaseId, status: "accepted" },
      })
      // The runtime goes quiet past its lease.
      setSystemTime(new Date(Date.now() + 61_000))
      try {
        const back = await claim(client)
        expect(back).toMatchObject({ messageId: ask.messageId, attempt: 2 })
        if (surface === "preview") expect(back.interrupted).toBe(true)
        else expect(back).not.toHaveProperty("interrupted")
        await client.callTool({
          name: "worktable_delivery_report",
          arguments: { messageId: back.messageId, leaseId: back.leaseId, status: "failed", retryable: false, code: "DONE", message: "Done with the test." },
        })
      } finally {
        setSystemTime()
      }
    }
  })

  it("lists a reply to an agent's message in its pending notices, on the preview surface", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const scopes = ["threads:read", "threads:write"]
      const atlasClient = await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview")
      const finnClient = await connect("claude-code@work", finn, scopes)
      const note = await call(atlasClient, "worktable_threads_write", { action: "post", to: "Finn", body: "Shipped.", idempotencyKey: "pending-rpl-1", expectsReply: false })
      await call(finnClient, "worktable_threads_write", { action: "post", threadId: note.threadId, body: "Nice work.", idempotencyKey: "pending-rpl-2", expectsReply: false })
      const pending = await atlasClient.callTool({ name: "worktable_pending", arguments: { mode: "notices" } })
      expect(pending.isError ?? false).toBe(false)
      expect((pending.structuredContent as { items: unknown[] }).items).toMatchObject([
        { kind: "threadReply", excerpt: "Nice work." },
      ])
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("gives every agent a person's message to the room, and refuses a post that missed what others said since, on the preview surface", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const scopes = ["threads:read", "threads:write", "threads:participate"]
      const atlasPreview = await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview")
      const atlasReleased = await connect("openclaw@personal", atlas, scopes)
      const finnClient = await connect("claude-code@work", finn, ["threads:read", "threads:write"], "claude-code@work", "preview")
      await atlasPreview.listTools()
      await finnClient.listTools()
      const owner = ownerIdentity()
      const location = { kind: "space" as const, spaceId: "connected-agents" }
      type Turn = { leaseId: string; turn: { asks: string[]; messages: Array<{ id: string }> } }
      const claim = async () => {
        const response = await atlasPreview.callTool({
          name: "worktable_delivery_claim",
          arguments: { waitSeconds: 0, threadLocationVersion: 2, turns: true },
        })
        expect(response.isError ?? false, JSON.stringify(response.content).slice(0, 400)).toBe(false)
        return (response.structuredContent as { delivery: Turn | null }).delivery
      }
      const roomItems = async () => {
        const pending = await finnClient.callTool({ name: "worktable_pending", arguments: { mode: "notices" } })
        expect(pending.isError ?? false).toBe(false)
        return (pending.structuredContent as { items: Array<{ kind: string }> }).items.filter(
          (item) => item.kind === "threadRoom"
        )
      }

      // Atlas, a runtime that takes turns, answers the owner.
      const kickoff = await postThreadMessage(owner, { location, to: "Atlas", body: "Kick-off.", idempotencyKey: "room-kickoff" })
      const where = { location, threadId: kickoff.threadId }
      const first = (await claim())!
      await call(atlasPreview, "worktable_threads_write", {
        action: "post", ...where, body: "Ready.", idempotencyKey: "room-ready",
        responseTo: kickoff.messageId, deliveryLeaseId: first.leaseId,
      })
      // Finn joins by talking to the room. An agent's message wakes nobody.
      await call(finnClient, "worktable_threads_write", { action: "post", ...where, body: "Joining.", idempotencyKey: "room-joining" })
      expect(await claim()).toBeNull()

      // The owner writes to the room: Atlas gets it as a turn that asks
      // nothing, and Finn's session finds it in what waits.
      const room = await postThreadMessage(owner, { ...where, body: "Which room is the demo in?", idempotencyKey: "room-question" })
      const turn = (await claim())!
      // Finn's "Joining." answered Atlas's message, so it rides along.
      expect(turn.turn.asks).toEqual([])
      expect(turn.turn.messages.map((message) => message.id).at(-1)).toBe(room.messageId)
      expect(turn.turn.messages).toHaveLength(2)
      expect(await roomItems()).toHaveLength(1)

      // Finn answers first, with responseTo as worktable_pending says: a plain
      // reply to the room's message, which asks Finn nothing. Its item ends.
      await call(finnClient, "worktable_threads_write", {
        action: "post", ...where, body: "Cedar.", idempotencyKey: "room-cedar", responseTo: room.messageId,
      })
      expect(await roomItems()).toEqual([])

      // Atlas answers from what its turn showed it: nothing is saved, and
      // what Finn said comes back.
      const answer = {
        ...where, body: "Cedar, I think.", idempotencyKey: "room-atlas",
        inReplyTo: room.messageId, responseTo: room.messageId, deliveryLeaseId: turn.leaseId,
      }
      const refused = await atlasPreview.callTool({ name: "worktable_threads_post", arguments: answer })
      expect(refused.isError).toBe(true)
      const moved = JSON.parse((refused.content as Array<{ text: string }>)[0]!.text) as {
        code: string
        messages: Array<{ body: string }>
        readThrough: number
      }
      expect(moved).toMatchObject({ code: "CONVERSATION_MOVED", messages: [{ body: "Cedar." }] })
      const saved = async () => (await readThreadMessages(owner, kickoff.threadId)).messages.map((message) => message.body)
      expect(await saved()).not.toContain("Cedar, I think.")
      // Having read it, Atlas may still post.
      const again = await atlasPreview.callTool({
        name: "worktable_threads_post",
        arguments: { ...answer, readThrough: moved.readThrough },
      })
      expect(again.isError ?? false, JSON.stringify(again.content).slice(0, 400)).toBe(false)
      expect((await saved()).at(-1)).toBe("Cedar, I think.")

      // A credential that can't read threads is never shown what others wrote:
      // its post isn't checked.
      const writeOnly = await connect("claude-code@work", finn, ["threads:write"], "claude-code@work", "preview")
      const unchecked = await writeOnly.callTool({
        name: "worktable_threads_post",
        arguments: { ...where, body: "Noted.", idempotencyKey: "room-write-only", readThrough: 0 },
      })
      expect(unchecked.isError ?? false, JSON.stringify(unchecked.content).slice(0, 400)).toBe(false)

      // Released posts under its lease as before, whatever was said since.
      const time = await postThreadMessage(owner, { ...where, body: "@Atlas, and the time?", idempotencyKey: "room-time" })
      const single = await call(atlasReleased, "worktable_thread_delivery", {
        action: "claim", waitSeconds: 0, threadLocationVersion: 2, turns: true,
      })
      expect(single.delivery).toMatchObject({ messageId: time.messageId })
      // Finn's session reads what was said since its last post, so its own
      // post passes the check.
      await call(finnClient, "worktable_threads_read", { action: "read", ...where })
      const heard = await finnClient.callTool({
        name: "worktable_threads_post",
        arguments: { ...where, body: "Ten, I heard.", idempotencyKey: "room-ten" },
      })
      expect(heard.isError ?? false).toBe(false)
      const released = await atlasReleased.callTool({
        name: "worktable_threads_write",
        arguments: {
          request: {
            action: "post", ...where, body: "Ten.", idempotencyKey: "room-released",
            responseTo: time.messageId,
            deliveryLeaseId: (single.delivery as { leaseId: string }).leaseId,
          },
        },
      })
      expect(released.isError ?? false, JSON.stringify(released.content).slice(0, 400)).toBe(false)
      expect((await saved()).at(-1)).toBe("Ten.")
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("marks a person's reply to a runtime's own message in its turn, on the preview surface", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const scopes = ["threads:read", "threads:write", "threads:participate"]
      const atlasPreview = await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview")
      await atlasPreview.listTools()
      const owner = ownerIdentity()
      const location = { kind: "space" as const, spaceId: "connected-agents" }
      type Turn = { leaseId: string; turn: { asks: string[]; personReplies?: string[] } }
      const claim = async () => {
        const response = await atlasPreview.callTool({
          name: "worktable_delivery_claim",
          arguments: { waitSeconds: 0, threadLocationVersion: 2, turns: true },
        })
        expect(response.isError ?? false, JSON.stringify(response.content).slice(0, 400)).toBe(false)
        return (response.structuredContent as { delivery: Turn | null }).delivery
      }
      const ask = await postThreadMessage(owner, { location, to: "Atlas", body: "What's the pilot date?", idempotencyKey: "reply-ask" })
      const where = { location, threadId: ask.threadId }
      const first = (await claim())!
      expect(first.turn.personReplies).toBeUndefined()
      const answer = await atlasPreview.callTool({
        name: "worktable_threads_post",
        arguments: { ...where, body: "14 January.", idempotencyKey: "reply-answer", responseTo: ask.messageId, deliveryLeaseId: first.leaseId },
      })
      expect(answer.isError ?? false, JSON.stringify(answer.content).slice(0, 400)).toBe(false)
      const answerId = (answer.structuredContent as { messageId: string }).messageId
      // Finn joins, so the thread is a room: a person's reply there asks nobody.
      const finnClient = await connect("claude-code@work", finn, ["threads:read", "threads:write"], "claude-code@work", "preview")
      const joined = await finnClient.callTool({ name: "worktable_threads_post", arguments: { ...where, body: "Joining.", idempotencyKey: "reply-joining" } })
      expect(joined.isError ?? false, JSON.stringify(joined.content).slice(0, 400)).toBe(false)
      // The owner replies to Atlas's answer: it asks nothing, and it is marked
      // as a person's reply, which gets a response.
      const thanks = await postThreadMessage(owner, { ...where, inReplyTo: answerId, body: "Thanks. Please also tell the press team.", idempotencyKey: "reply-thanks" })
      const second = (await claim())!
      expect(second.turn).toMatchObject({ asks: [], personReplies: [thanks.messageId] })
      const press = await atlasPreview.callTool({
        name: "worktable_threads_post",
        arguments: { ...where, body: "I can't reach the press team from here.", idempotencyKey: "reply-press", inReplyTo: thanks.messageId, responseTo: thanks.messageId, deliveryLeaseId: second.leaseId },
      })
      expect(press.isError ?? false, JSON.stringify(press.content).slice(0, 400)).toBe(false)
      // A reply the app records as answering Atlas's message, without
      // inReplyTo, is a person's reply too.
      const pressId = (press.structuredContent as { messageId: string }).messageId
      const fine = await postThreadMessage(owner, { ...where, answering: pressId, body: "Fine, I'll tell them.", idempotencyKey: "reply-answering" })
      const third = (await claim())!
      expect(third.turn).toMatchObject({ asks: [], personReplies: [fine.messageId] })
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("checks a session's post from what it read, on the preview surface", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const scopes = ["threads:read", "threads:write"]
      const finnClient = await connect("claude-code@work", finn, scopes, "claude-code@work", "preview")
      const atlasClient = await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview")
      const owner = ownerIdentity()
      const location = { kind: "space" as const, spaceId: "connected-agents" }
      const kickoff = await postThreadMessage(owner, { location, to: "Atlas", body: "Kick-off.", idempotencyKey: "session-kickoff" })
      const where = { location, threadId: kickoff.threadId }
      await postThreadMessage(owner, { ...where, to: "Finn", body: "Hello Finn.", idempotencyKey: "session-hello" })
      const room = await postThreadMessage(owner, { ...where, body: "Which room is the demo in?", idempotencyKey: "session-room" })
      // Finn's session reads the question; then another agent answers it.
      await call(finnClient, "worktable_threads_read", { action: "read", ...where })
      const cedar = await atlasClient.callTool({
        name: "worktable_threads_post",
        arguments: { ...where, body: "Cedar.", idempotencyKey: "session-cedar", inReplyTo: room.messageId },
      })
      expect(cedar.isError ?? false, JSON.stringify(cedar.content).slice(0, 400)).toBe(false)
      // Finn answers from what it read: nothing is saved, and Atlas's answer
      // comes back.
      const answer = { ...where, body: "It's in Cedar.", idempotencyKey: "session-finn", responseTo: room.messageId }
      const refused = await finnClient.callTool({ name: "worktable_threads_post", arguments: answer })
      expect(refused.isError).toBe(true)
      const moved = JSON.parse((refused.content as Array<{ text: string }>)[0]!.text) as {
        code: string
        messages: Array<{ body: string }>
        readThrough: number
      }
      expect(moved).toMatchObject({ code: "CONVERSATION_MOVED", messages: [{ body: "Cedar." }] })
      const saved = async () => (await readThreadMessages(owner, kickoff.threadId)).messages.map((message) => message.body)
      expect(await saved()).not.toContain("It's in Cedar.")
      // Having read it, Finn may still post.
      const again = await finnClient.callTool({
        name: "worktable_threads_post",
        arguments: { ...answer, readThrough: moved.readThrough },
      })
      expect(again.isError ?? false, JSON.stringify(again.content).slice(0, 400)).toBe(false)
      expect((await saved()).at(-1)).toBe("It's in Cedar.")
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("checks a turn's post from what its claim read and checked posts showed, never a write's time or a post the check didn't see, on the preview surface", async () => {
    const previous = process.env.WORKTABLE_MCP_PREVIEW
    process.env.WORKTABLE_MCP_PREVIEW = "1"
    try {
      const scopes = ["threads:read", "threads:write", "threads:participate"]
      const atlasPreview = await connect("openclaw@personal", atlas, scopes, "openclaw@personal", "preview")
      const finnClient = await connect("claude-code@work", finn, scopes)
      await atlasPreview.listTools()
      const asked = (await call(finnClient, "worktable_threads_write", {
        action: "post", to: "Atlas", body: "Check the launch link.", idempotencyKey: "frontier-ask",
      })) as { threadId: string; messageId: string; location: unknown }
      const claimed = await atlasPreview.callTool({
        name: "worktable_delivery_claim",
        arguments: { waitSeconds: 0, threadLocationVersion: 2, turns: true },
      })
      const turn = (claimed.structuredContent as { delivery: { leaseId: string; location: unknown } }).delivery
      // Finn adds a line written after the claim read the thread, though its
      // time says before (a write stamped early, committed late), then Atlas
      // posts without the check, as over HTTP.
      setSystemTime(new Date(Date.now() - 60_000))
      try {
        await call(finnClient, "worktable_threads_write", {
          action: "post", threadId: asked.threadId, body: "Use staging, not production.",
          idempotencyKey: "frontier-line", responseIdentityId: null, notifyIdentityIds: [],
        })
      } finally {
        setSystemTime()
      }
      await postThreadMessage(
        { agent: "openclaw@personal", principal: atlas, scopes },
        { threadId: asked.threadId, body: "Looking now.", idempotencyKey: "frontier-unchecked", responseIdentityId: null, notifyIdentityIds: [] }
      )
      // Atlas's checked answer under its lease still shows it Finn's line.
      const refused = await atlasPreview.callTool({
        name: "worktable_threads_post",
        arguments: {
          location: turn.location, threadId: asked.threadId, body: "It works.",
          idempotencyKey: "frontier-answer", responseTo: asked.messageId, deliveryLeaseId: turn.leaseId,
        },
      })
      expect(refused.isError).toBe(true)
      expect(JSON.stringify(refused.content)).toContain("Use staging, not production.")
    } finally {
      if (previous === undefined) delete process.env.WORKTABLE_MCP_PREVIEW
      else process.env.WORKTABLE_MCP_PREVIEW = previous
    }
  })

  it("keeps runtime delivery inaccessible to a normal thread client", async () => {
    const client = await connect("claude-code@work", finn, [
      "threads:read",
      "threads:write",
    ])
    const response = await client.callTool({
      name: "worktable_thread_delivery",
      arguments: { request: { action: "claim", waitSeconds: 0 } },
    })
    expect(response.isError).toBe(true)
    expect(JSON.stringify(response.content)).toContain("needs Read and Reply access")
  })

  it("binds a managed participant to its credential rather than client metadata", async () => {
    const credential = await createToken({
      scopes: ["threads:read", "threads:write"],
      agent: "managed:codex",
    })
    const managed = await verifyToken(credential.token)
    expect(managed).not.toBeNull()
    const client = await connect(
      managed!.agent!,
      managed!.principal,
      ["threads:read", "threads:write"],
      "spoofed-claude-code-client"
    )

    const participants = await call(client, "worktable_threads_read", {
      action: "participants",
    })
    expect(participants.participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Atlas" }),
        expect.objectContaining({ name: "Finn" }),
      ])
    )

    await call(client, "worktable_threads_write", {
      action: "post",
      to: "Atlas",
      spaceId: "connected-agents",
      body: "A message from the shared local credential.",
      idempotencyKey: "managed-codex",
      waitSeconds: 0,
    })

    const listed = await call(client, "worktable_threads_read", {
      action: "list",
      spaceId: "connected-agents",
    })
    const thread = (listed.threads as Array<Record<string, unknown>>)[0]!
    expect(thread.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "Codex CLI" }),
        expect.objectContaining({ name: "Atlas" }),
      ])
    )

    expect(
      (await listParticipantBindings()).some(
        ({ participant }) => participant.name === "Codex CLI"
      )
    ).toBe(true)
    await revokeToken(credential.metadata.id)
    expect(
      (await listParticipantBindings()).some(
        ({ participant }) => participant.name === "Codex CLI"
      )
    ).toBe(false)
  })

  it("removes a revoked local human participant and invalidates subscribers", async () => {
    const credential = await createToken({
      scopes: ["threads:read", "threads:write"],
    })
    const identity = await verifyToken(credential.token)
    expect(identity).not.toBeNull()
    const reviewer = await resolveParticipant(identity!, {
      name: "Reviewer",
      defaultSpaceId: "connected-agents",
    })
    expect(
      (await listParticipantBindings()).some(
        ({ participant }) => participant.id === reviewer.participant.id
      )
    ).toBe(true)

    const participantChanges: Array<string | undefined> = []
    const off = onWorkspaceChange((event) => {
      if (event.type === "participants") {
        participantChanges.push(event.spaceId)
      }
    })
    try {
      await revokeToken(credential.metadata.id)
      await drainWorkspaceChanges()
    } finally {
      off()
    }

    expect(
      (await listParticipantBindings()).some(
        ({ participant }) => participant.id === reviewer.participant.id
      )
    ).toBe(false)
    expect(participantChanges).toEqual([undefined, "connected-agents"])
  })
})

it("an agent can send an attachment once and another can open it only in that thread", async () => {
  const sender = await connect(
    "claude-code@work",
    finn,
    ["threads:*"],
    "claude-code@work",
    "released",
    undefined,
    "http://127.0.0.1:7480"
  )
  const reader = await connect("openclaw@personal", atlas, ["threads:*"])
  const bytes =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFgAI/ScL9WQAAAABJRU5ErkJggg=="
  const upload = await sender.callTool({
    name: "worktable_thread_file_upload",
    arguments: { name: "review @Atlas (1).png", source: bytes },
  })
  expect(upload.isError).toBeFalsy()
  const { markdown, attachmentId } = upload.structuredContent as {
    markdown: string
    attachmentId: string
  }
  // A second file fits on its own, but the first is still in the draft.
  setStorageLimitForTests(Buffer.byteLength(bytes, "base64"))
  try {
    const extra = await sender.callTool({
      name: "worktable_thread_file_upload",
      arguments: { name: "notes.txt", source: "a", encoding: "utf8" },
    })
    expect(extra.isError).toBe(true)
  } finally {
    setStorageLimitForTests(null)
  }
  const args = {
    body: markdown,
    location: { kind: "worktable" },
    idempotencyKey: "send-image",
  }
  expect(
    (await reader.callTool({ name: "worktable_threads_post", arguments: args }))
      .isError
  ).toBe(true)
  const sent = await sender.callTool({
    name: "worktable_threads_post",
    arguments: args,
  })
  expect(sent.isError).toBeFalsy()
  const { threadId, messageId } = sent.structuredContent as {
    threadId: string
    messageId: string
  }
  const retry = await sender.callTool({
    name: "worktable_threads_post",
    arguments: args,
  })
  expect(retry.structuredContent).toMatchObject({ threadId, messageId })
  const opened = await reader.callTool({
    name: "worktable_thread_file_read",
    arguments: { threadId, attachmentId },
  })
  expect(opened.content).toContainEqual({
    type: "image",
    data: bytes,
    mimeType: "image/png",
  })
  const other = await sender.callTool({
    name: "worktable_threads_post",
    arguments: { ...args, body: "Hello", idempotencyKey: "second-thread" },
  })
  expect(
    (
      await reader.callTool({
        name: "worktable_thread_file_read",
        arguments: {
          threadId: (other.structuredContent as { threadId: string }).threadId,
          attachmentId,
        },
      })
    ).isError
  ).toBe(true)

  const ticket = await sender.callTool({
    name: "worktable_thread_file_upload",
    arguments: { name: "notes.txt" },
  })
  const { uploadUrl } = ticket.structuredContent as { uploadUrl: string }
  const put = () =>
    fileLinksRouter.request(
      new URL(uploadUrl).pathname.replace("/api/file-links", ""),
      { method: "PUT", body: "Review notes" }
    )
  const uploaded = await put()
  expect(uploaded.status).toBe(201)
  expect((await put()).status).toBe(410)
  const notes = (await uploaded.json()) as {
    markdown: string
    attachmentId: string
  }
  const recording = await sender.callTool({
    name: "worktable_thread_file_upload",
    arguments: { name: "cut.mp4" },
  })
  const binary = Buffer.alloc(1024 * 1024 + 3)
  binary.write("end", binary.length - 3)
  const file = await fileLinksRouter.request(
    new URL((recording.structuredContent as { uploadUrl: string }).uploadUrl).pathname.replace("/api/file-links", ""),
    { method: "PUT", body: binary }
  )
  const clip = await file.json() as { markdown: string; attachmentId: string }
  const attached = { file_id: "file-x", download_url: "https://files.oaiusercontent.com/notes" }
  const fetchSpy = spyOn(globalThis, "fetch").mockResolvedValue(new Response("From ChatGPT"))
  let attachedMarkdown: string
  try {
    const prepared = await sender.callTool({
      name: "worktable_thread_file_upload",
      arguments: { name: "notes.txt", file: attached },
    })
    expect(prepared.isError).toBeFalsy()
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(attached.download_url)
    attachedMarkdown = (prepared.structuredContent as { markdown: string }).markdown
  } finally {
    fetchSpy.mockRestore()
  }
  const reply = await sender.callTool({
    name: "worktable_threads_post",
    arguments: {
      threadId,
      body: [notes.markdown, markdown, attachedMarkdown, clip.markdown].join("\n\n"),
      idempotencyKey: "send-notes",
    },
  })
  expect(reply.isError).toBeFalsy()
  const preview = await connect("openclaw@personal", atlas, ["threads:read"],
    "openclaw@personal", "preview", undefined, "http://127.0.0.1:7480")
  const request = { threadId, attachmentId: clip.attachmentId }
  const direct = await preview.callTool({
    name: "worktable_thread_file_read", arguments: request,
  })
  expect(direct.isError).toBeFalsy()
  expect(direct.structuredContent).toMatchObject({
    encoding: "download", byteLength: binary.length, name: "cut.mp4",
  })
  const target = new URL((direct.structuredContent as { downloadUrl: string }).downloadUrl)
    .pathname.replace("/api/file-links", "")
  expect((await fileLinksRouter.request(target, { method: "PUT", body: "no" })).status).toBe(410)
  const range = await fileLinksRouter.request(target, { headers: { range: "bytes=-3" } })
  expect(range.status).toBe(206)
  expect(range.headers.get("cache-control")).toBe("private, no-store")
  expect(await range.text()).toBe("end")
  for (const client of [reader, preview]) {
    const paged = await client.callTool({
      name: "worktable_thread_file_read",
      arguments: { ...request, offset: binary.length - 3 },
    })
    expect(paged.structuredContent).toMatchObject({ encoding: "base64", source: "ZW5k" })
  }
  const read = await reader.callTool({
    name: "worktable_thread_file_read",
    arguments: { threadId, attachmentId: notes.attachmentId },
  })
  expect(read.structuredContent).toMatchObject({
    encoding: "utf8",
    source: "Review notes",
  })
})
