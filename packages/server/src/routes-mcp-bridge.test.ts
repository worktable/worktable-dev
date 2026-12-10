import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js"
import { setAppDirOverride } from "./app-storage.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { MCP_MODERN_PROTOCOL_VERSIONS } from "./mcp/surface.ts"
import { resolveParticipant } from "./participant-store.ts"
import { mcpRouter } from "./routes/mcp.ts"
import { drainActivity } from "./activity-log.ts"
import { createAnnotation } from "./annotation-store.ts"
import { pendingList } from "./pending-list.ts"
import { writeDoc, writeSpace } from "./store.ts"
import {
  createToken,
  verifyToken,
  type RequestPrincipal,
} from "./token-store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"
import { worktableLabel } from "./worktable-handle.ts"
import {
  isStrongClientMismatch,
  mcpClientsForCredential,
  resetMcpClientSightingsForTests,
} from "./mcp-client-sightings.ts"

// The local MCP bridge (stdio forwarding, Claude Desktop) reaches this
// stateless route over HTTP. These tests drive the route the way the bridge
// does: one client tagged with a bridge id on a loopback URL.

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

async function inMemoryAgent(
  agent: string,
  principal: RequestPrincipal,
  scopes: string[]
): Promise<Client> {
  const server = createWorktableMcpServer({
    version: "test",
    scopes,
    identity: { agent, principal },
    principal,
  })
  const client = new Client({ name: agent, version: "1" })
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
  const response = await client.callTool({ name, arguments: { request } })
  const item = (response as { content: Array<{ text?: string }> }).content[0]
  return JSON.parse(item?.text ?? "{}") as Record<string, unknown>
}

/**
 * A bridge-shaped client: loopback URL, bridge id header, in-process fetch.
 * `onCallStream` sees each tool call's streamed (SSE) response as soon as the
 * server opens it, which happens once the tool handler is running.
 */
async function bridgeClient(
  responses: Response[],
  onCallStream: (response: Response) => void = () => {}
): Promise<Client> {
  const app = new Hono()
  app.route("/mcp", mcpRouter)
  const transport = new StreamableHTTPClientTransport(
    new URL("http://127.0.0.1/mcp"),
    {
      requestInit: {
        headers: { "x-worktable-mcp-bridge": crypto.randomUUID() },
      },
      fetch: async (input, init) => {
        const response = await app.fetch(new Request(input, init))
        responses.push(response.clone())
        const toolCall =
          typeof init?.body === "string" && init.body.includes('"tools/call"')
        if (
          toolCall &&
          response.headers.get("content-type")?.includes("text/event-stream")
        ) {
          onCallStream(response.clone())
        }
        return response
      },
    }
  )
  const client = new Client({ name: "bridge", version: "1" })
  clients.push(client)
  await client.connect(transport)
  return client
}

async function postToAtlas(): Promise<{
  threadId: string
  cursor: number
  activityRevision: number
}> {
  const finnClient = await inMemoryAgent("claude-code@work", finn, [
    "threads:read",
    "threads:write",
  ])
  const posted = await call(finnClient, "worktable_threads_write", {
    action: "post",
    to: "Atlas",
    body: "Please look at the bridge.",
    idempotencyKey: `bridge-${crypto.randomUUID()}`,
    waitSeconds: 0,
  })
  return {
    threadId: posted.threadId as string,
    cursor: posted.cursor as number,
    activityRevision: (posted.activity as { revision: number }).revision,
  }
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-mcp-bridge-ws-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-mcp-bridge-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "connected-agents",
    name: "Connected Agents",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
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
  delete process.env["WORKTABLE_MCP_MODERN"]
  delete process.env["WORKTABLE_MCP_PREVIEW"]
  await Promise.all(clients.splice(0).map((client) => client.close()))
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("MCP bridge over HTTP", () => {
  it("streams progress while a thread wait is open", async () => {
    const { threadId, cursor, activityRevision } = await postToAtlas()
    const bridge = await bridgeClient([])
    const progress: Array<{ progress: number; message?: string }> = []
    let progressed!: () => void
    const firstProgress = new Promise<void>((resolve) => {
      progressed = resolve
    })
    // From the activity the post returned, so the wait reports Atlas's work
    // however late it starts.
    const waiting = bridge.callTool(
      {
        name: "worktable_threads_read",
        arguments: {
          request: {
            action: "wait",
            threadId,
            after: cursor,
            activityRevision,
            waitSeconds: 10,
          },
        },
      },
      CallToolResultSchema,
      {
        onprogress: (update) => {
          progress.push(update)
          progressed()
        },
      }
    )

    const atlasClient = await inMemoryAgent("openclaw@personal", atlas, [
      "threads:read",
      "threads:write",
      "threads:participate",
    ])
    const claimed = await call(atlasClient, "worktable_thread_delivery", {
      action: "claim",
      waitSeconds: 0,
    })
    const delivery = claimed.delivery as Record<string, unknown>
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
      receivedCharacters: 42,
    })
    // A reply that lands first ends the wait before it reports anything.
    await Promise.race([firstProgress, waiting])
    await call(atlasClient, "worktable_threads_write", {
      action: "post",
      threadId,
      inReplyTo: delivery.messageId,
      responseTo: delivery.messageId,
      body: "Looked.",
      idempotencyKey: `atlas-${crypto.randomUUID()}`,
      expectsReply: false,
    })

    await waiting
    expect(progress.length).toBeGreaterThan(0)
  })

  it("ends a cancelled call instead of letting it run on", async () => {
    const { threadId, cursor } = await postToAtlas()
    let callStreamOpened!: (response: Response) => void
    const callStream = new Promise<Response>((resolve) => {
      callStreamOpened = resolve
    })
    const bridge = await bridgeClient([], (response) =>
      callStreamOpened(response)
    )
    const abort = new AbortController()
    const startedAt = Date.now()
    const waiting = bridge.callTool(
      {
        name: "worktable_threads_read",
        arguments: {
          request: { action: "wait", threadId, after: cursor, waitSeconds: 20 },
        },
      },
      CallToolResultSchema,
      { signal: abort.signal }
    )
    const callResponse = await callStream
    abort.abort()
    await expect(waiting).rejects.toThrow()

    // The wait's own stream must end well before its 20 s would have.
    await callResponse.text()
    expect(Date.now() - startedAt).toBeLessThan(5_000)
  })
})

// A 2026-07-28 client carries its version and capabilities in every request's
// _meta, mirrored in headers, instead of opening with initialize. The same
// endpoint serves both eras while the modern one is on.

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "modern", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
}

interface JsonRpcReply {
  result?: Record<string, unknown>
  error?: { code: number; data?: Record<string, unknown> }
}

async function modernPost(
  method: string,
  params: Record<string, unknown> = {},
  {
    version = "2026-07-28",
    mcpName = params.name ?? params.taskId,
    token,
    capabilities = {},
  }: {
    version?: string
    mcpName?: unknown
    token?: string
    capabilities?: Record<string, unknown>
  } = {}
): Promise<{ status: number; reply: JsonRpcReply }> {
  const app = new Hono()
  app.route("/mcp", mcpRouter)
  const response = await app.fetch(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": version,
        "mcp-method": method,
        ...(typeof mcpName === "string" ? { "mcp-name": mcpName } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            ...MODERN_META,
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": capabilities,
          },
        },
      }),
    })
  )
  return {
    status: response.status,
    reply: (await response.json()) as JsonRpcReply,
  }
}

/** A legacy (initialize) client over HTTP; `replies` gets each JSON reply. */
async function legacyClient(replies: JsonRpcReply[]): Promise<Client> {
  const app = new Hono()
  app.route("/mcp", mcpRouter)
  const transport = new StreamableHTTPClientTransport(
    new URL("http://127.0.0.1/mcp"),
    {
      fetch: async (input, init) => {
        const response = await app.fetch(new Request(input, init))
        if (response.headers.get("content-type")?.includes("application/json"))
          replies.push((await response.clone().json()) as JsonRpcReply)
        return response
      },
    }
  )
  const client = new Client({ name: "legacy", version: "1" })
  clients.push(client)
  await client.connect(transport)
  return client
}

const formatSpec = {
  name: "worktable_guidance",
  arguments: { request: { action: "format_spec" } },
}

describe("MCP 2026-07-28 beside the legacy revisions", () => {
  it("serves legacy and modern clients the same tools and results", async () => {
    process.env["WORKTABLE_MCP_MODERN"] = "1"
    const replies: JsonRpcReply[] = []
    const legacy = await legacyClient(replies)
    await legacy.listTools()
    const legacyTools = replies.find((reply) => reply.result?.tools)?.result
    const legacyCall = await legacy.callTool(formatSpec)
    expect(JSON.stringify(legacyCall.structuredContent)).toContain(
      "Worktable format"
    )

    const discover = await modernPost("server/discover")
    expect(discover.status).toBe(200)
    expect(discover.reply.result).toMatchObject({
      supportedVersions: [...MCP_MODERN_PROTOCOL_VERSIONS],
      capabilities: { tools: {} },
      instructions: legacy.getInstructions(),
      resultType: "complete",
    })
    // The same tools; only execution.taskSupport, which 2026-07-28 deleted
    // (its tasks extension declares no per-tool support), stays legacy.
    const tools = await modernPost("tools/list")
    expect(tools.reply.result?.tools).toEqual(
      (legacyTools?.tools as Array<Record<string, unknown>>).map(
        ({ execution, ...tool }) => {
          expect(execution).toEqual({ taskSupport: "forbidden" })
          return tool
        }
      )
    )
    const modernCall = await modernPost("tools/call", formatSpec)
    expect(modernCall.status).toBe(200)
    expect(modernCall.reply.result).toEqual({
      ...legacyCall,
      resultType: "complete",
      _meta: {
        "io.modelcontextprotocol/serverInfo": {
          name: "worktable",
          version: "0.0.1",
        },
      },
    })
  })

  it("answers with modern errors a modern client can act on", async () => {
    process.env["WORKTABLE_MCP_MODERN"] = "1"
    const mismatch = await modernPost("tools/call", formatSpec, {
      mcpName: "worktable_delete",
    })
    expect(mismatch.status).toBe(400)
    expect(mismatch.reply.error?.code).toBe(-32020)

    const unsupported = await modernPost(
      "tools/list",
      {},
      {
        version: "2099-01-01",
      }
    )
    expect(unsupported.status).toBe(400)
    expect(unsupported.reply.error?.code).toBe(-32022)
    expect(unsupported.reply.error?.data?.supported).toEqual([
      ...MCP_MODERN_PROTOCOL_VERSIONS,
    ])
  })

  it("answers a wait with what the agent hasn't seen, then with what arrives", async () => {
    const { token } = await createToken({ scopes: ["*"], agent: "claude-code" })
    const { participant } = await resolveParticipant(
      (await verifyToken(token))!
    )
    await writeDoc("connected-agents", "plan", "# Plan\n\nShip it.\n")
    const comment = (body: string, docPath = "plan") =>
      createAnnotation("connected-agents", {
        target: { type: "doc", docPath },
        category: "comment",
        body,
        author: { type: "user", id: "user", name: "Karo" },
        to: [{ id: participant.id, kind: "agent", name: participant.name }],
      })
    await pendingList()
    await comment("Sent before the wait started.")
    const tasks = { extensions: { "io.modelcontextprotocol/tasks": {} } }
    const wait = (request: Record<string, unknown>) =>
      modernPost(
        "tools/call",
        {
          name: "worktable_pending",
          arguments: { wait: true, ...request },
        },
        { token, capabilities: tasks }
      )
    const poll = (taskId: string) =>
      modernPost("tasks/get", { taskId }, { token, capabilities: tasks })

    const discover = await modernPost("server/discover", {}, { token })
    expect(discover.reply.result?.capabilities).toMatchObject({
      extensions: { "io.modelcontextprotocol/tasks": {} },
    })
    type Read = {
      revision: number
      items: Array<{ excerpt: string }>
    }
    const excerpts = (read: Read) => read.items.map((item) => item.excerpt)
    // A wait that starts answers at once with what the agent hasn't seen.
    const first = await wait({ scope: { spaceId: "connected-agents" } })
    expect(excerpts(first.reply.result?.structuredContent as Read)).toEqual([
      "Sent before the wait started.",
    ])
    const started = await wait({ scope: { spaceId: "connected-agents" } })
    expect(started.reply.result).toMatchObject({
      resultType: "task",
      status: "working",
      ttlMs: null,
    })
    const taskId = started.reply.result?.taskId as string
    // An earlier client asking through worktable_discover gets the same task.
    const earlier = await modernPost(
      "tools/call",
      {
        name: "worktable_discover",
        arguments: { request: { action: "pending", wait: true } },
      },
      { token, capabilities: tasks }
    )
    expect(earlier.reply.result).toMatchObject({
      resultType: "task",
      status: "working",
    })
    expect((await poll(taskId)).reply.result).toMatchObject({
      status: "working",
    })

    await comment("Arrived while waiting.")
    const done = (await poll(taskId)).reply.result as {
      status: string
      result: { structuredContent: Read }
    }
    expect(done.status).toBe("completed")
    const read = done.result.structuredContent
    expect(read.items.map((item) => item.excerpt)).toEqual([
      "Arrived while waiting.",
    ])
    // A poll repeated after a lost answer gets the same items again, though
    // the first answer marked them shown.
    expect((await poll(taskId)).reply.result).toMatchObject({
      status: "completed",
      result: { structuredContent: { items: read.items } },
    })

    // Without the tasks extension the same call waits in place, bounded. One
    // that starts without since, after something arrived between waits,
    // still gets it.
    await comment("Sent between waits.")
    const between = (
      await modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { wait: true } },
        { token }
      )
    ).reply.result?.structuredContent as Read
    expect(excerpts(between)).toEqual(["Sent between waits."])
    const held = modernPost(
      "tools/call",
      {
        name: "worktable_discover",
        arguments: {
          request: { action: "pending", wait: true, since: between.revision },
        },
      },
      { token }
    )
    await comment("Arrived during a held wait.")
    const heldRead = (await held).reply.result?.structuredContent as Read
    expect(heldRead.items.map((item) => item.excerpt)).toEqual([
      "Arrived during a held wait.",
    ])

    // A wait from before lost state names a revision the list never gave:
    // it reads from the start, every open unheld item in scope, never silence.
    await modernPost("tasks/cancel", { taskId }, { token, capabilities: tasks })
    await comment("Arrived after the list forgot.")
    const forgotten = (await wait({ since: 999 })).reply.result?.taskId as string
    const recovered = (await poll(forgotten)).reply.result as {
      status: string
      result: { structuredContent: Read }
    }
    expect(recovered.status).toBe("completed")
    expect(
      recovered.result.structuredContent.items.map((item) => item.excerpt)
    ).toEqual([
      "Sent before the wait started.",
      "Sent between waits.",
      "Arrived during a held wait.",
      "Arrived while waiting.",
      "Arrived after the list forgot.",
    ])
    // That answer marked all five shown; a repeated poll still gets them.
    expect((await poll(forgotten)).reply.result).toMatchObject({
      status: "completed",
      result: {
        structuredContent: { items: recovered.result.structuredContent.items },
      },
    })
    await drainActivity()
  })

  it("waits on a Space named with this Worktable's handle, and refuses another's", async () => {
    process.env["WORKTABLE_MCP_PREVIEW"] = "1"
    const { handle } = worktableLabel()!
    const { token } = await createToken({ scopes: ["*"], agent: "claude-code" })
    const { participant } = await resolveParticipant((await verifyToken(token))!)
    await writeDoc("connected-agents", "plan", "# Plan\n\nShip it.\n")
    await pendingList()
    const tasks = { extensions: { "io.modelcontextprotocol/tasks": {} } }
    const wait = (spaceId: string) =>
      modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { wait: true, scope: { spaceId } } },
        { token, capabilities: tasks }
      )
    const started = await wait(`connected-agents@${handle}`)
    expect(started.reply.result).toMatchObject({ resultType: "task", status: "working" })
    await createAnnotation("connected-agents", {
      target: { type: "doc", docPath: "plan" },
      category: "comment",
      body: "Arrived while waiting.",
      author: { type: "user", id: "user", name: "Karo" },
      to: [{ id: participant.id, kind: "agent", name: participant.name }],
    })
    const polled = (
      await modernPost("tasks/get", { taskId: started.reply.result?.taskId }, { token, capabilities: tasks })
    ).reply.result as { status: string }
    expect(polled.status).toBe("completed")
    const refused = (await wait("connected-agents@k7q2m9xd")).reply.result as {
      isError?: boolean
      content: Array<{ text: string }>
    }
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toContain("wrong_worktable")
    await drainActivity()
  })

  it("holds items per task wait with nonced task ids and preview holdId", async () => {
    const { token } = await createToken({ scopes: ["*"], agent: "claude-code" })
    const { participant } = await resolveParticipant((await verifyToken(token))!)
    await writeDoc("connected-agents", "plan", "# Plan\n\nShip it.\n")
    await pendingList()
    const tasks = { extensions: { "io.modelcontextprotocol/tasks": {} } }
    const wait = (args: Record<string, unknown>) =>
      modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { wait: true, ...args } },
        { token, capabilities: tasks }
      )
    const poll = (taskId: string) =>
      modernPost("tasks/get", { taskId }, { token, capabilities: tasks })

    // Released surface refuses holdId, gives distinct nonced task ids, and holds items per wait.
    const refusedReleased = await wait({ holdId: "client-hold-1" })
    expect(refusedReleased.reply.result?.isError).toBe(true)

    // On the released surface, an immediate unshown return carries neither taskId nor holdId,
    // so it must not acquire an unrecoverable hold that blocks a later wait from reading it.
    await createAnnotation("connected-agents", {
      target: { type: "doc", docPath: "plan" },
      category: "comment",
      body: "Already waiting before first wait.",
      author: { type: "user", id: "user", name: "Sam" },
      to: [{ id: participant.id, kind: "agent", name: participant.name }],
    })
    const immediate = (await wait({})).reply.result as {
      resultType?: string
      structuredContent?: { revision: number; holdId?: string; items: Array<{ excerpt: string }> }
    }
    expect(immediate.resultType).not.toBe("task")
    expect(immediate.structuredContent?.holdId).toBeUndefined()
    expect(immediate.structuredContent?.items.map((i) => i.excerpt)).toEqual([
      "Already waiting before first wait.",
    ])
    const recoverImmediateTask = (await wait({ since: 0 })).reply.result as { taskId: string }
    const recoveredImmediate = (await poll(recoverImmediateTask.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { items: Array<{ excerpt: string }> } }
    }
    expect(recoveredImmediate.status).toBe("completed")
    expect(recoveredImmediate.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Already waiting before first wait.",
    ])
    await modernPost("tasks/cancel", { taskId: recoverImmediateTask.taskId }, { token, capabilities: tasks })
    // Cancelling the task released the un-replied item so a brand-new wait without since picks it up.
    const afterCancelFresh = (await wait({})).reply.result as {
      resultType?: string
      structuredContent?: { revision: number; items: Array<{ excerpt: string }> }
    }
    expect(afterCancelFresh.resultType).not.toBe("task")
    expect(afterCancelFresh.structuredContent?.items.map((i) => i.excerpt)).toEqual([
      "Already waiting before first wait.",
    ])

    const relA = (await wait({})).reply.result as { taskId: string }
    const relB = (await wait({})).reply.result as { taskId: string }
    expect(relA.taskId).not.toBe(relB.taskId)

    await createAnnotation("connected-agents", {
      target: { type: "doc", docPath: "plan" },
      category: "comment",
      body: "Only one wait should get this.",
      author: { type: "user", id: "user", name: "Sam" },
      to: [{ id: participant.id, kind: "agent", name: participant.name }],
    })
    const relDoneA = (await poll(relA.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { revision: number; items: Array<{ excerpt: string }>; holdId?: string } }
    }
    expect(relDoneA.status).toBe("completed")
    expect(relDoneA.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Only one wait should get this.",
    ])
    expect(relDoneA.result?.structuredContent.holdId).toBeUndefined()
    // Second concurrent wait skips the held item and stays working.
    expect((await poll(relB.taskId)).reply.result).toMatchObject({ status: "working" })
    // A late wait started after A held the item also skips it while held, then receives
    // it when A cancels because explicit release advances the item's revision.
    const relLate = (await wait({ since: relDoneA.result!.structuredContent.revision }))
      .reply.result as { taskId: string }
    expect((await poll(relLate.taskId)).reply.result).toMatchObject({ status: "working" })
    await modernPost("tasks/cancel", { taskId: relA.taskId }, { token, capabilities: tasks })
    const relDoneLate = (await poll(relLate.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { revision: number; items: Array<{ excerpt: string }> } }
    }
    expect(relDoneLate.status).toBe("completed")
    expect(relDoneLate.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Only one wait should get this.",
    ])
    expect(relDoneLate.result!.structuredContent.revision).toBeGreaterThan(
      relDoneA.result!.structuredContent.revision
    )

    // Released non-task waits cannot receive or send holdId, so repeating the same since
    // after a lost response must still recover the item instead of blocking on an unrecoverable hold.
    const nonTaskBefore = relDoneLate.result!.structuredContent.revision
    await createAnnotation("connected-agents", {
      target: { type: "doc", docPath: "plan" },
      category: "comment",
      body: "Released non-task retryable.",
      author: { type: "user", id: "user", name: "Sam" },
      to: [{ id: participant.id, kind: "agent", name: participant.name }],
    })
    const nonTask1 = (
      await modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { wait: true, since: nonTaskBefore } },
        { token }
      )
    ).reply.result?.structuredContent as { revision: number; items: Array<{ excerpt: string }>; holdId?: string }
    expect(nonTask1.items.map((i) => i.excerpt)).toEqual(["Released non-task retryable."])
    expect(nonTask1.holdId).toBeUndefined()
    const nonTaskRetry = (
      await modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { wait: true, since: nonTaskBefore } },
        { token }
      )
    ).reply.result?.structuredContent as { items: Array<{ excerpt: string }> }
    expect(nonTaskRetry.items.map((i) => i.excerpt)).toEqual(["Released non-task retryable."])

    // Preview surface returns holdId and keeps holds scoped to each acquiring task nonce.
    process.env["WORKTABLE_MCP_PREVIEW"] = "1"
    const since = nonTask1.revision
    const prevA = (await wait({ since })).reply.result as { taskId: string }
    const prevB = (await wait({ since })).reply.result as { taskId: string }
    expect(prevA.taskId).not.toBe(prevB.taskId)

    await createAnnotation("connected-agents", {
      target: { type: "doc", docPath: "plan" },
      category: "comment",
      body: "Preview held comment.",
      author: { type: "user", id: "user", name: "Sam" },
      to: [{ id: participant.id, kind: "agent", name: participant.name }],
    })
    const prevDoneA = (await poll(prevA.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { revision: number; holdId?: string; items: Array<{ excerpt: string }> } }
    }
    expect(prevDoneA.status).toBe("completed")
    const holdIdA = prevDoneA.result?.structuredContent.holdId
    expect(holdIdA).toBeString()
    expect(prevDoneA.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Preview held comment.",
    ])
    // Second wait skips it while held by A.
    expect((await poll(prevB.taskId)).reply.result).toMatchObject({ status: "working" })
    // Repeating poll on A still returns it (lost-answer safety).
    expect((await poll(prevA.taskId)).reply.result).toMatchObject({ status: "completed" })
    // A starts a successor wait reusing holdIdA: the earlier item stays held until replied,
    // cancelled, or expired, and a newly arrived item is claimed under nextA's own nonce.
    const nextA = (await wait({
      since: prevDoneA.result!.structuredContent.revision,
      holdId: holdIdA,
    })).reply.result as { status: string; taskId: string }
    expect(nextA.status).toBe("working")
    expect((await poll(prevB.taskId)).reply.result).toMatchObject({ status: "working" })
    await createAnnotation("connected-agents", {
      target: { type: "doc", docPath: "plan" },
      category: "comment",
      body: "Second preview comment.",
      author: { type: "user", id: "user", name: "Sam" },
      to: [{ id: participant.id, kind: "agent", name: participant.name }],
    })
    const nextDoneA = (await poll(nextA.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { holdId?: string; items: Array<{ excerpt: string }> } }
    }
    expect(nextDoneA.status).toBe("completed")
    expect(nextDoneA.result?.structuredContent.holdId).toBe(holdIdA)
    expect(nextDoneA.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Second preview comment.",
    ])
    // An unknown cursor from another session still skips items held by another live holder.
    const unknownOther = (await wait({ since: 999 })).reply.result as { taskId: string }
    const unknownOtherPoll = (await poll(unknownOther.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { items: Array<{ excerpt: string }> } }
    }
    const unknownExcerpts =
      unknownOtherPoll.result?.structuredContent.items.map((i) => i.excerpt) ?? []
    expect(unknownExcerpts).not.toContain("Preview held comment.")
    expect(unknownExcerpts).not.toContain("Second preview comment.")
    // Both comments are on one page, one conversation, and its turn is A's.
    // Cancelling predecessor task prevA gives back ONLY prevA's comment; the
    // page stays A's through successor task nextA, so B still waits.
    await modernPost("tasks/cancel", { taskId: prevA.taskId }, { token, capabilities: tasks })
    expect((await poll(prevB.taskId)).reply.result).toMatchObject({ status: "working" })
    // A wait that starts now, past both comments, skips the page too.
    const pastBoth = (nextDoneA.result?.structuredContent as unknown as { revision: number })
      .revision
    const lateC = (await wait({ since: pastBoth })).reply.result as { taskId: string }
    expect((await poll(lateC.taskId)).reply.result).toMatchObject({ status: "working" })
    // Once A's last wait there is cancelled, the page is free: both comments
    // are offered again, the one given back earlier too, and C takes both.
    await modernPost("tasks/cancel", { taskId: nextA.taskId }, { token, capabilities: tasks })
    const lateDoneC = (await poll(lateC.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { items: Array<{ excerpt: string }> } }
    }
    expect(lateDoneC.status).toBe("completed")
    expect(lateDoneC.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Preview held comment.",
      "Second preview comment.",
    ])
    // B finds the page now C's, until C's wait is cancelled too.
    expect((await poll(prevB.taskId)).reply.result).toMatchObject({ status: "working" })
    await modernPost("tasks/cancel", { taskId: lateC.taskId }, { token, capabilities: tasks })
    const prevDoneB = (await poll(prevB.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { holdId?: string; items: Array<{ excerpt: string }> } }
    }
    expect(prevDoneB.status).toBe("completed")
    expect(prevDoneB.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Preview held comment.",
      "Second preview comment.",
    ])
    expect(prevDoneB.result?.structuredContent.holdId).toBeString()
    expect(prevDoneB.result?.structuredContent.holdId).not.toBe(holdIdA)
    await modernPost("tasks/cancel", { taskId: unknownOther.taskId }, { token, capabilities: tasks })
    await drainActivity()
  })

  it("refuses oversized, unsigned, and altered task ids without writing holds", async () => {
    process.env["WORKTABLE_MCP_PREVIEW"] = "1"
    const { token } = await createToken({ scopes: ["*"], agent: "claude-code" })
    const { participant } = await resolveParticipant((await verifyToken(token))!)
    await writeDoc("connected-agents", "plan", "# Plan\n\nShip it.\n")
    await pendingList()
    const tasks = { extensions: { "io.modelcontextprotocol/tasks": {} } }
    const wait = (args: Record<string, unknown>) =>
      modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { wait: true, ...args } },
        { token, capabilities: tasks }
      )
    const poll = (taskId: string) =>
      modernPost("tasks/get", { taskId }, { token, capabilities: tasks })

    // Oversized holdId or scope (including multi-byte UTF-8 payloads that exceed the
    // 6 KiB task JSON limit) is refused with an error instead of returning an unusable taskId.
    const oversizedInput = await wait({ since: 0, holdId: "a".repeat(200) })
    expect(oversizedInput.reply.result?.isError).toBe(true)
    const oversizedDocPath = await wait({ since: 0, scope: { docPath: "a".repeat(4097) } })
    expect(oversizedDocPath.reply.result?.isError).toBe(true)
    expect(oversizedDocPath.reply.result?.taskId).toBeUndefined()
    const oversizedMultiByte = await wait({ since: 0, scope: { docPath: "é".repeat(3020) } })
    expect(oversizedMultiByte.reply.result?.isError).toBe(true)
    expect(oversizedMultiByte.reply.result?.taskId).toBeUndefined()
    delete process.env["WORKTABLE_MCP_PREVIEW"]
    const oversizedReleased = await wait({ since: 0, scope: { docPath: "a".repeat(4097) } })
    expect(oversizedReleased.reply.result?.isError).toBe(true)
    expect(oversizedReleased.reply.result?.taskId).toBeUndefined()
    process.env["WORKTABLE_MCP_PREVIEW"] = "1"

    const genuine = (await wait({ since: 0 })).reply.result as { taskId: string }
    expect(genuine.taskId).toContain(".")

    await createAnnotation("connected-agents", {
      target: { type: "doc", docPath: "plan" },
      category: "comment",
      body: "Must not be held by forged task ids.",
      author: { type: "user", id: "user", name: "Sam" },
      to: [{ id: participant.id, kind: "agent", name: participant.name }],
    })

    // 1. Oversized forged task id (multi-KB holder id) is refused before decoding.
    const oversizedTask = Buffer.from(
      JSON.stringify({
        v: 1,
        at: new Date().toISOString(),
        since: 0,
        id: "x".repeat(20_000),
      })
    ).toString("base64url")
    expect((await poll(`${oversizedTask}.fakesig`)).reply.error).toBeDefined()

    // 2. Unsigned task id is refused.
    const unsignedTask = Buffer.from(
      JSON.stringify({
        v: 1,
        at: new Date().toISOString(),
        since: 0,
        id: "forged-holder",
      })
    ).toString("base64url")
    expect((await poll(unsignedTask)).reply.error).toMatchObject({
      code: -32602,
    })

    // 3. Altered server-issued task id (modified payload or signature) is refused.
    const [payloadB64, sigB64] = genuine.taskId.split(".")
    const decoded = JSON.parse(Buffer.from(payloadB64!, "base64url").toString("utf8")) as Record<string, unknown>
    const alteredPayload = Buffer.from(
      JSON.stringify({ ...decoded, id: "tampered-holder" })
    ).toString("base64url")
    expect((await poll(`${alteredPayload}.${sigB64}`)).reply.error).toMatchObject({
      code: -32602,
    })
    const flippedSig = `${sigB64!.slice(0, -1)}${sigB64!.endsWith("A") ? "B" : "A"}`
    expect((await poll(`${payloadB64}.${flippedSig}`)).reply.error).toMatchObject({
      code: -32602,
    })

    // None of the forged polls held or delivered the item: the genuine task still receives it.
    const undeliveredCount = (
      await modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { undelivered: true } },
        { token }
      )
    ).reply.result?.structuredContent as { count: number }
    expect(undeliveredCount.count).toBe(1)

    const completed = (await poll(genuine.taskId)).reply.result as {
      status: string
      result?: { structuredContent: { items: Array<{ excerpt: string }> } }
    }
    expect(completed.status).toBe("completed")
    expect(completed.result?.structuredContent.items.map((i) => i.excerpt)).toEqual([
      "Must not be held by forged task ids.",
    ])
    await drainActivity()
  })

  it("offers events to subscribe to with the released tools", async () => {
    process.env["WORKTABLE_MCP_MODERN"] = "1"
    const { token } = await createToken({ scopes: ["*"], agent: "chatgpt" })
    const discover = await modernPost("server/discover", {}, { token })
    expect(discover.reply.result?.capabilities).toMatchObject({ events: {} })
    const listed = await modernPost("events/list", {}, { token })
    expect(listed.reply.result?.events).toMatchObject([
      { name: "item.sent_to_you", delivery: ["webhook"] },
    ])
    // Only a public HTTPS callback is accepted; nothing is sent to this one.
    const refused = await modernPost(
      "events/subscribe",
      {
        name: "item.sent_to_you",
        arguments: {},
        delivery: {
          mode: "webhook",
          url: "http://receiver.example/cb",
          secret: `whsec_${Buffer.alloc(32).toString("base64")}`,
        },
      },
      { token }
    )
    expect(refused.reply.error?.code).toBe(-32602)
  })

  it("answers modern requests as a legacy-only server while the era is off", async () => {
    process.env["WORKTABLE_MCP_MODERN"] = "0"
    // A 400 without a modern error code: a dual-era client falls back to
    // initialize, as against any server from before this revision.
    for (const method of ["server/discover", "tools/list"]) {
      const { status, reply } = await modernPost(method)
      expect(status).toBe(400)
      expect(reply.error?.code).toBe(-32000)
    }
  })
})

// Each MCP client names itself when it connects. Worktable keeps, per agent
// credential, the first client and each one since, so work done through a
// copied key can later be shown under the program that did it.

async function initializeAs(token: string, clientInfo: Record<string, unknown>) {
  const app = new Hono()
  app.route("/mcp", mcpRouter)
  const response = await app.fetch(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo },
      }),
    })
  )
  expect(response.status).toBe(200)
}

describe("Programs that use an agent's credential", () => {
  it("keeps the first client and each one since, writing only on a change", async () => {
    const cursor = await createToken({ scopes: ["*"], agent: "cursor" })
    const other = await createToken({ scopes: ["*"], agent: "claude-code" })
    await initializeAs(cursor.token, { name: "cursor-vscode", version: "1.2" })
    await initializeAs(other.token, { name: "claude-code", version: "2.0" })
    // The key copied into OpenClaw's config.
    await initializeAs(cursor.token, { name: "@worktable/openclaw", version: "0.0.20" })

    const record = await mcpClientsForCredential(cursor.metadata.principal.id)
    expect(record?.first).toMatchObject({ name: "cursor-vscode", version: "1.2", platform: "cursor" })
    expect(record?.clients.map((client) => client.platform)).toEqual(["cursor", "openclaw"])
    expect(isStrongClientMismatch(record!.first.name, record!.clients[1]!.name)).toBe(true)
    expect((await mcpClientsForCredential(other.metadata.principal.id))?.clients).toHaveLength(1)

    // The same client again changes nothing, so nothing is written.
    const file = join(appDir, "mcp-clients.json")
    const before = await stat(file)
    await initializeAs(cursor.token, { name: "cursor-vscode", version: "1.2" })
    await mcpClientsForCredential(cursor.metadata.principal.id)
    expect((await stat(file)).ino).toBe(before.ino)

    // A 2026-07-28 client names itself in every request's _meta.
    process.env["WORKTABLE_MCP_MODERN"] = "1"
    await modernPost("tools/list", {}, { token: other.token })
    expect(
      (await mcpClientsForCredential(other.metadata.principal.id))?.clients.map((client) => client.name)
    ).toEqual(["claude-code", "modern"])

    // A write that fails isn't taken as recorded, and what was saved stays:
    // the next request retries.
    const late = await createToken({ scopes: ["*"], agent: "codex" })
    const blocked = `${file}.tmp-${process.pid}`
    await mkdir(blocked)
    await initializeAs(late.token, { name: "codex-mcp-client", version: "1" })
    expect(await mcpClientsForCredential(late.metadata.principal.id)).toBeNull()
    await rm(blocked, { recursive: true })
    await initializeAs(late.token, { name: "codex-mcp-client", version: "1" })
    expect((await mcpClientsForCredential(cursor.metadata.principal.id))?.clients).toHaveLength(2)
    expect((await mcpClientsForCredential(late.metadata.principal.id))?.first.name).toBe("codex-mcp-client")
  })

  it("drops a malformed entry it finds on disk and keeps recording", async () => {
    const cursor = await createToken({ scopes: ["*"], agent: "cursor" })
    const credential = cursor.metadata.principal.id
    await writeFile(
      join(appDir, "mcp-clients.json"),
      JSON.stringify({
        type: "worktable.mcp-clients",
        version: 1,
        credentials: { [credential]: "not a list", other: [{ name: 1 }] },
      })
    )
    resetMcpClientSightingsForTests()
    await initializeAs(cursor.token, { name: "cursor-vscode", version: "1.2" })
    expect((await mcpClientsForCredential(credential))?.first.name).toBe("cursor-vscode")
    expect(await mcpClientsForCredential("other")).toBeNull()
  })

  it("calls only two known, unrelated programs a strong mismatch", () => {
    expect(isStrongClientMismatch("claude-code", "codex-mcp-client")).toBe(true)
    // A name Worktable doesn't know, or its own bridge, says nothing.
    expect(isStrongClientMismatch("my-agent", "cursor-vscode")).toBe(false)
    expect(isStrongClientMismatch("worktable-cli-bridge", "claude-code")).toBe(false)
    // One chat app's own surfaces under one grant.
    expect(isStrongClientMismatch("openai-mcp", "codex-mcp-client")).toBe(false)
    expect(isStrongClientMismatch("claude-ai", "worktable-claude-desktop")).toBe(false)
  })
})
