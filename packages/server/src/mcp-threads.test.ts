import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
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
import { createWorktableMcpServer } from "./mcp/server.ts"
import {
  resolveParticipant,
} from "./participant-store.ts"
import { writeSpace } from "./store.ts"
import { setStorageLimitForTests } from "./storage-limit.ts"
import type { RequestPrincipal } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import * as threadWaiters from "./thread-waiters.ts"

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
  urlOrigin?: string,
  requestSignal?: AbortSignal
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
      undefined,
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
})

it("an agent can send an attachment once and another can open it only in that thread", async () => {
  const sender = await connect(
    "claude-code@work",
    finn,
    ["threads:*"],
    "claude-code@work",
    "released",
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
    "openclaw@personal", "preview", "http://127.0.0.1:7480")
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
