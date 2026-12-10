import { createHmac, randomBytes, timingSafeEqual } from "node:crypto"
import { chmod, link, readFile, rename, unlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import {
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler,
  isLegacyRequest,
  ProtocolError,
  Server,
  type ServerCapabilities,
  type ServerContext,
} from "@modelcontextprotocol/server"
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js"
import type {
  CallToolResult,
  JSONRPCMessage,
} from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import { ensureAppDir } from "../app-storage.ts"
import { PendingHoldIdSchema, PendingInput, PendingInputPreview } from "./schemas.ts"
import { matchLegacyCall } from "./legacy-calls.ts"
import { resolveParticipant } from "../participant-store.ts"
import { currentRequestIdentity } from "../team-policy.ts"
import {
  pendingIfReady,
  pendingRevision,
  type PendingEntry,
} from "../pending-list.ts"
import {
  newPendingHoldId,
  noteWaiting,
  waitSince,
} from "../pending-wait.ts"
import { heldElsewhere, noteWaitPoll, releaseWaitTask } from "../session-turns.ts"
import { ownSpaceId, WrongWorktableError } from "../worktable-handle.ts"
import {
  EventsError,
  listEvents,
  subscribe,
  unsubscribe,
  type EventsCaller,
} from "../mcp-events.ts"
import { SKILLS_EXTENSION } from "./skills-extension.ts"
import { JOIN_PENDING_MESSAGE } from "./helpers.ts"
import {
  createWorktableMcpServer,
  serverIdentity,
  type WorktableMcpServerOptions,
} from "./server.ts"

// ============================================================
// MCP 2026-07-28 ("modern" era) beside the initialize-based revisions
// ============================================================
//
// The SDK v2 handler owns the modern wire: server/discover, the per-request
// _meta envelope, header checks (-32020), unsupported versions (-32022) and
// resultType. The tools stay on the one server both eras share
// (createWorktableMcpServer): a modern tools/list or tools/call is handed to
// it as the same JSON-RPC request a legacy client sends, so both eras list
// and answer identically. Methods only the modern era has, such as the tasks
// extension's tasks/get or events/*, register on the modern Server below.

export interface ModernMcpExchange {
  /** The options the shared server is built with for this request. */
  server: WorktableMcpServerOptions
  /**
   * Relay progress notifications, which streams the response (SSE). Only for
   * local connections, as on the legacy path.
   */
  stream: boolean
  /** The Link destination the request came through, when it did. */
  link?: string
}

/** Per-request exchanges, keyed by the request the handler hands its factory. */
const exchanges = new WeakMap<Request, ModernMcpExchange>()

// Stateless: a fresh Server per request, from the factory. "auto" answers
// with JSON unless a handler sends progress first, which only a streaming
// exchange relays.
const handler = createMcpHandler(
  ({ requestInfo }) => {
    const exchange = requestInfo && exchanges.get(requestInfo)
    if (!exchange) throw new Error("No MCP exchange for this request")
    return createModernServer(exchange)
  },
  { legacy: "reject", responseMode: "auto" }
)

/**
 * The parsed body of a modern-era request, or undefined when the request is
 * legacy: no JSON body, or no per-request _meta claim (initialize and every
 * 2025-era message). Classification is the SDK's own, so a request with a
 * malformed or mismatched claim still goes to the modern path, which answers
 * it with the right error.
 */
export async function modernMcpRequestBody(
  request: Request
): Promise<{ body: unknown } | undefined> {
  if (request.method !== "POST") return undefined
  let body: unknown
  try {
    body = await request.clone().json()
  } catch {
    return undefined
  }
  // Passing the parsed body also keeps the SDK's 4 MiB read limit, which the
  // legacy path doesn't have, from classifying a large legacy call modern.
  return (await isLegacyRequest(request, body)) ? undefined : { body }
}

export async function handleModernMcpRequest(
  request: Request,
  body: unknown,
  exchange: ModernMcpExchange
): Promise<Response> {
  exchanges.set(request, exchange)
  try {
    return await handler.fetch(request, { parsedBody: body })
  } finally {
    exchanges.delete(request)
  }
}

function createModernServer(exchange: ModernMcpExchange): Server {
  const { info, instructions } = serverIdentity(exchange.server)
  // A waiting agent sees no skills until it may work here.
  const skills =
    exchange.server.skillsExtension === true && !exchange.server.joinPending
  // Pending waits are released. Both tool surfaces use the same task path.
  const server = new Server(info, {
    capabilities: {
      tools: {},
      events: {},
      ...(skills ? { resources: {} } : {}),
      extensions: { [TASKS_EXTENSION]: {}, ...(skills ? { [SKILLS_EXTENSION]: {} } : {}) },
    } as ServerCapabilities,
    instructions,
  })
  if (skills) {
    // The shared server answers these as it does on the earlier revisions.
    for (const method of ["resources/list", "resources/read"] as const) {
      server.setRequestHandler(method, (request, ctx) => relay(exchange, request, ctx))
    }
    for (const method of ["skills/list", "skills/get"]) {
      server.setRequestHandler(method, { params: z.unknown() }, (params, ctx) =>
        relay<Record<string, unknown>>(exchange, { method, params: (params ?? {}) as Record<string, unknown> }, ctx)
      )
    }
  }
  server.setRequestHandler("tools/list", (request, ctx) =>
    relay(exchange, request, ctx)
  )
  server.setRequestHandler("tools/call", (request, ctx) => {
    // A waiting agent's wait answers at once, with join_pending.
    const wait = runsTasks(ctx) && !exchange.server.joinPending
      ? pendingWait(request, exchange.server.surface)
      : undefined
    return wait
      ? (startPendingWait(exchange, request, wait, ctx) as never)
      : relay(exchange, request, ctx)
  })
  server.setRequestHandler("tasks/get", { params: TaskParams }, (params, ctx) =>
    pendingWaitTask(exchange, params.taskId, ctx)
  )
  server.setRequestHandler("tasks/cancel", { params: TaskParams }, (params) =>
    cancelPendingWaitTask(exchange, params.taskId)
  )
  server.setRequestHandler("tasks/update", { params: TaskParams }, () => ({}))
  server.setRequestHandler("events/list", { params: z.unknown() }, () =>
    listEvents()
  )
  server.setRequestHandler(
    "events/subscribe",
    { params: z.unknown() },
    (params) => eventsCall(exchange, (caller) => subscribe(caller, params))
  )
  server.setRequestHandler(
    "events/unsubscribe",
    { params: z.unknown() },
    (params) => eventsCall(exchange, (caller) => unsubscribe(caller, params))
  )
  return server
}

/**
 * Run an events method as the calling agent. Subscriptions belong to an agent's
 * sign-in, so the local owner, who has none, cannot subscribe.
 */
async function eventsCall<T>(
  exchange: ModernMcpExchange,
  run: (caller: EventsCaller) => Promise<T>
): Promise<T> {
  const partial = exchange.server.identity
  if (!partial) {
    throw new ProtocolError(-32600, "Subscribe with an agent's sign-in")
  }
  if (exchange.server.joinPending) throw new ProtocolError(-32600, JOIN_PENDING_MESSAGE)
  // The request's whole identity when it is this caller's: on Teams,
  // deliveries check access with its team binding.
  const full = currentRequestIdentity()
  const identity =
    full && full.principal.id === partial.principal.id
      ? full
      : { ...partial, scopes: exchange.server.scopes ?? [] }
  try {
    return await run({
      identity,
      origin: exchange.server.urlOrigin ?? "",
      ...(exchange.link ? { link: exchange.link } : {}),
    })
  } catch (error) {
    if (error instanceof EventsError)
      throw new ProtocolError(error.code, error.message, error.data)
    throw error
  }
}

// ============================================================
// Waiting for pending items as an MCP task
// ============================================================
//
// worktable_pending with wait: true answers a task-capable
// client at once with a task. Each tasks/get asks the pending read, as the
// caller, for items after the revision the wait started from; the first answer
// with items completes the task with exactly what that read returned, and
// marks those items delivered. The task id carries the whole wait (scope and
// revision), so the server keeps no task state and a restart loses nothing.
// As with every wait (pending-wait.ts), polls select by revision only, so a
// poll repeated after a lost answer gets the same items again.
// Whoever asks reads only their own pending items, so a copied id reveals
// nothing.

const TASKS_EXTENSION = "io.modelcontextprotocol/tasks"
/** How often a waiting client should ask; also how long items batch. */
const WAIT_POLL_MS = 5_000
const WAIT_TASK_SIG_PREFIX = "wt.wait-task.v1."
const MAX_TASK_ID_LEN = 8_192
const MAX_TASK_JSON_BYTES = 6_144

const TaskParams = z.object({ taskId: z.string().min(1).max(MAX_TASK_ID_LEN) })

const WaitTask = z.strictObject({
  v: z.literal(1),
  at: z.string().min(1).max(64),
  since: z.number().int().nonnegative(),
  /** Server-issued nonce for this task wait, so concurrent waits get distinct holds. */
  id: PendingHoldIdSchema,
  /** Optional caller-supplied holdId (preview) carried across consecutive waits. */
  holdId: PendingHoldIdSchema.optional(),
  scope: z
    .strictObject({
      spaceId: z.string().min(1).max(128).optional(),
      docPath: z.string().min(1).max(4096).optional(),
      threadId: z.string().min(1).max(128).optional(),
    })
    .optional(),
})
type WaitTask = z.infer<typeof WaitTask>
type WaitArgs = Omit<WaitTask, "v" | "at" | "since" | "id"> & { since?: number }

let cachedTaskSecret: { dir: string; key: Buffer } | null = null

/**
 * App-dir HMAC key authenticating issued wait task IDs across restarts so a
 * client cannot forge or alter a task's holder id, revision, or scope.
 */
async function waitTaskSecret(): Promise<Buffer> {
  const dir = ensureAppDir()
  if (cachedTaskSecret?.dir === dir) return cachedTaskSecret.key
  const file = join(dir, "mcp-task-secret")
  const loadExisting = async (): Promise<Buffer | null> => {
    try {
      const raw = (await readFile(file, "utf8")).trim()
      const key = Buffer.from(raw, "base64url")
      return key.length >= 32 ? key : null
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
      throw error
    }
  }
  const existing = await loadExisting()
  if (existing) {
    cachedTaskSecret = { dir, key: existing }
    return existing
  }
  const key = randomBytes(32)
  const tmp = join(
    dir,
    `.mcp-task-secret.${process.pid}.${randomBytes(6).toString("hex")}`
  )
  try {
    await writeFile(tmp, `${key.toString("base64url")}\n`, {
      mode: 0o600,
      flag: "wx",
    })
    await chmod(tmp, 0o600)
    try {
      await link(tmp, file)
      cachedTaskSecret = { dir, key }
      return key
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
      const winner = await loadExisting()
      if (winner) {
        cachedTaskSecret = { dir, key: winner }
        return winner
      }
      // Existing file is empty or corrupt (< 32 decoded bytes); replace it atomically.
      await rename(tmp, file)
      cachedTaskSecret = { dir, key }
      return key
    }
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

function signWaitTaskPayload(secret: Buffer, payloadB64: string): string {
  return createHmac("sha256", secret)
    .update(`${WAIT_TASK_SIG_PREFIX}${payloadB64}`)
    .digest("base64url")
}

async function encodeWaitTask(task: WaitTask): Promise<string> {
  const payloadB64 = Buffer.from(JSON.stringify(task), "utf8").toString(
    "base64url"
  )
  const sig = signWaitTaskPayload(await waitTaskSecret(), payloadB64)
  return `${payloadB64}.${sig}`
}

async function parseWaitTask(taskId: string): Promise<WaitTask | null> {
  if (taskId.length === 0 || taskId.length > MAX_TASK_ID_LEN) return null
  const dot = taskId.indexOf(".")
  if (dot <= 0 || dot !== taskId.lastIndexOf(".")) return null
  const payloadB64 = taskId.slice(0, dot)
  const presentedSig = taskId.slice(dot + 1)
  if (!payloadB64 || !presentedSig) return null
  const expectedSig = signWaitTaskPayload(await waitTaskSecret(), payloadB64)
  const presented = Buffer.from(presentedSig, "utf8")
  const expected = Buffer.from(expectedSig, "utf8")
  if (
    presented.length !== expected.length ||
    !timingSafeEqual(presented, expected)
  ) {
    return null
  }
  const decoded = Buffer.from(payloadB64, "base64url")
  if (decoded.length === 0 || decoded.length > MAX_TASK_JSON_BYTES) return null
  try {
    const parsed = WaitTask.safeParse(JSON.parse(decoded.toString("utf8")))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** Whether this request's client declared the tasks extension. */
function runsTasks(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as
    | { extensions?: Record<string, unknown> }
    | undefined
  return Boolean(capabilities?.extensions?.[TASKS_EXTENSION])
}

/** The wait a tools/call asks for, when it is a pending read with wait. */
function pendingWait(
  request: {
    params?: Record<string, unknown>
  },
  surface?: WorktableMcpServerOptions["surface"]
): WaitArgs | undefined {
  const name = request.params?.["name"]
  const args = request.params?.["arguments"]
  // An earlier client asks through worktable_discover action pending.
  const legacy =
    typeof name === "string" ? matchLegacyCall(name, args) : null
  const read =
    name === "worktable_pending"
      ? (args as Record<string, unknown> | undefined)
      : legacy?.ok &&
          legacy.call.tool === "worktable_discover" &&
          legacy.call.request["action"] === "pending"
        ? Object.fromEntries(
            Object.entries(legacy.call.request).filter(([key]) => key !== "action")
          )
        : undefined
  if (read?.["wait"] !== true) return undefined
  if (surface === "preview") {
    const parsed = PendingInputPreview.strict().safeParse(read)
    return parsed.success
      ? {
          since: parsed.data.since,
          scope: parsed.data.scope,
          ...(parsed.data.holdId ? { holdId: parsed.data.holdId } : {}),
        }
      : undefined
  }
  const parsed = PendingInput.strict().safeParse(read)
  return parsed.success
    ? { since: parsed.data.since, scope: parsed.data.scope }
    : undefined
}

function pendingCall(read: Record<string, unknown>) {
  return {
    method: "tools/call",
    params: {
      name: "worktable_pending",
      arguments: read,
    },
  }
}

function taskStatus(task: WaitTask, taskId: string, now: string) {
  return {
    taskId,
    createdAt: task.at,
    lastUpdatedAt: now,
    ttlMs: null,
    pollIntervalMs: WAIT_POLL_MS,
  }
}

function waitArgumentError(message: string): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
    isError: true,
  }
}

async function startPendingWait(
  exchange: ModernMcpExchange,
  request: { method: string; params?: Record<string, unknown> },
  wait: WaitArgs,
  ctx: ServerContext
) {
  let since = wait.since
  // The task keeps the Space as the pending list names it, so a Space given
  // with this Worktable's handle is matched without it; another's is refused.
  let scope = wait.scope
  if (scope?.spaceId?.includes("@") && exchange.server.surface === "preview") {
    try {
      scope = { ...scope, spaceId: ownSpaceId(scope.spaceId) }
    } catch (error) {
      if (!(error instanceof WrongWorktableError)) throw error
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({ error: error.message, code: error.code, ...error.details }, null, 2),
          },
        ],
        isError: true,
      } satisfies CallToolResult
    }
  }
  const suppliedHoldId =
    exchange.server.surface === "preview"
      ? wait.holdId?.trim() || undefined
      : undefined
  const nonce = newPendingHoldId()
  const holderId = suppliedHoldId ?? nonce
  // Validate scope bounds and encoded task size before reading unshown items or
  // issuing a task ID, so an oversized scope never mutates state or returns an
  // unparseable taskId.
  if (scope !== undefined && !WaitTask.shape.scope.safeParse(scope).success) {
    return waitArgumentError(
      "scope exceeds the maximum length supported for a background wait"
    )
  }
  const probeTask: WaitTask = {
    v: 1,
    at: new Date().toISOString(),
    since: since ?? Number.MAX_SAFE_INTEGER,
    id: nonce,
    ...(suppliedHoldId ? { holdId: suppliedHoldId } : {}),
    ...(scope ? { scope } : {}),
  }
  if (
    !WaitTask.safeParse(probeTask).success ||
    Buffer.byteLength(JSON.stringify(probeTask), "utf8") > MAX_TASK_JSON_BYTES ||
    (await encodeWaitTask(probeTask)).length > MAX_TASK_ID_LEN
  ) {
    return waitArgumentError(
      "wait arguments exceed the maximum size supported for a background wait task"
    )
  }
  if (since === undefined) {
    // A wait that starts answers at once with what the agent hasn't been
    // shown (or what was previously released/expired); else it waits for what
    // arrives from the revision this read gives. On the released surface this
    // immediate return carries neither a taskId nor a holdId, so only hold when
    // preview returns the holdId to the caller.
    const unshown = await relay<CallToolResult>(
      exchange,
      pendingCall({
        mode: "notices",
        undelivered: true,
        ...(scope ? { scope } : {}),
      }),
      ctx,
      exchange.server.surface === "preview"
        ? { holdId: holderId, nonce, includeReleased: true }
        : { includeReleased: true }
    )
    const content = unshown.structuredContent as
      | { revision?: unknown; items?: unknown[] }
      | undefined
    if (unshown.isError || content?.items?.length) return unshown
    since = Number(content?.revision ?? 0)
  }
  const at = new Date().toISOString()
  const task: WaitTask = {
    v: 1,
    at,
    since,
    id: nonce,
    ...(suppliedHoldId ? { holdId: suppliedHoldId } : {}),
    ...(scope ? { scope } : {}),
  }
  const taskJsonBytes = Buffer.byteLength(JSON.stringify(task), "utf8")
  const taskId = await encodeWaitTask(task)
  if (taskJsonBytes > MAX_TASK_JSON_BYTES || taskId.length > MAX_TASK_ID_LEN) {
    return waitArgumentError(
      "wait arguments exceed the maximum size supported for a background wait task"
    )
  }
  return {
    resultType: "task",
    status: "working",
    ...taskStatus(task, taskId, at),
  }
}

/**
 * The caller's identity, as the pending read uses it: the request's whole
 * identity when it is this caller's (on Teams it carries the team binding),
 * else the partial one the server is built with. A local connection's
 * request runs as the owner while its tools act as its agent.
 */
function callerIdentity(exchange: ModernMcpExchange) {
  const partial = exchange.server.identity
  const full = currentRequestIdentity()
  return full && partial && full.principal.id === partial.principal.id
    ? full
    : partial
}

/**
 * The caller's pending revision, and its open items when the list is ready,
 * without a read where the caller is known.
 */
async function callerPending(
  exchange: ModernMcpExchange,
  ctx: ServerContext
): Promise<{ revision: number; entries: PendingEntry[] | null }> {
  const identity = callerIdentity(exchange)
  if (identity) {
    const { participant } = await resolveParticipant(identity)
    noteWaiting(participant.id)
    return {
      revision: await pendingRevision(participant.id),
      entries: pendingIfReady(participant.id),
    }
  }
  const counted = await relay<CallToolResult>(
    exchange,
    pendingCall({ mode: "count" }),
    ctx
  )
  return {
    revision: Number(
      (counted.structuredContent as { revision?: unknown } | undefined)
        ?.revision ?? 0
    ),
    entries: null,
  }
}

async function pendingWaitTask(
  exchange: ModernMcpExchange,
  taskId: string,
  ctx: ServerContext
) {
  const task = await parseWaitTask(taskId)
  if (!task) {
    throw new ProtocolError(-32602, "Unknown task")
  }
  const now = new Date().toISOString()
  const holderId = task.holdId ?? task.id
  if (exchange.server.surface === "preview") await noteWaitPoll()
  // Nothing new in scope since the wait started: answer without building a
  // read. Items elsewhere move the revision, so they are filtered here too,
  // or every later poll would run a full read.
  const { revision, entries } = await callerPending(exchange, ctx)
  if (revision === task.since) {
    return { status: "working", ...taskStatus(task, taskId, now) }
  }
  const since = waitSince(task.since, revision)
  const scope = task.scope ?? {}
  const fresh = entries?.filter(
    (entry) =>
      entry.revision > since &&
      (!scope.spaceId || entry.scope.spaceId === scope.spaceId) &&
      (!scope.threadId || entry.scope.threadId === scope.threadId)
  )
  if (
    fresh &&
    (fresh.length === 0 ||
      (
        await heldElsewhere(
          fresh[0]!.recipient.participantId,
          fresh,
          holderId,
          // A pre-check only: the read that follows holds by the caller's scopes.
          exchange.server.surface === "preview"
            ? { threads: true, comments: true }
            : undefined
        )
      ).size === fresh.length)
  ) {
    return { status: "working", ...taskStatus(task, taskId, now) }
  }
  const read = await relay<CallToolResult>(
    exchange,
    pendingCall({
      mode: "notices",
      since,
      ...(task.scope ? { scope: task.scope } : {}),
    }),
    ctx,
    { holdId: holderId, nonce: task.id }
  )
  const items = (read.structuredContent as { items?: unknown[] } | undefined)
    ?.items
  if (!read.isError && !items?.length) {
    return { status: "working", ...taskStatus(task, taskId, now) }
  }
  return { status: "completed", ...taskStatus(task, taskId, now), result: read }
}

async function cancelPendingWaitTask(
  exchange: ModernMcpExchange,
  taskId: string
): Promise<Record<string, never>> {
  const task = await parseWaitTask(taskId)
  if (!task) return {}
  const identity = callerIdentity(exchange)
  if (identity) {
    const { participant } = await resolveParticipant(identity)
    await releaseWaitTask(participant.id, task.id)
  }
  return {}
}

/**
 * Hand one modern request to a fresh shared server as its legacy form and
 * resolve with that server's result. Its progress goes to the modern client
 * when the exchange streams; a cancelled modern request closes the server,
 * which aborts the call.
 */
async function relay<T>(
  exchange: ModernMcpExchange,
  request: { method: string; params?: Record<string, unknown> },
  ctx: ServerContext,
  pendingWaitHold?: { holdId?: string; nonce?: string; includeReleased?: boolean }
): Promise<T> {
  const { id, signal } = ctx.mcpReq
  const server = createWorktableMcpServer({
    ...exchange.server,
    ...(pendingWaitHold ? { pendingWaitHold } : {}),
  })
  let transport!: Transport
  const response = new Promise<JSONRPCMessage>((resolve, reject) => {
    transport = {
      async start() {},
      async send(message) {
        if ("id" in message && message.id === id) {
          if ("result" in message || "error" in message) resolve(message)
        } else if (
          exchange.stream &&
          "method" in message &&
          !("id" in message)
        ) {
          await ctx.mcpReq.notify(message)
        }
      },
      async close() {
        reject(new Error("The MCP request was cancelled"))
        transport.onclose?.()
      },
    }
  })
  const cancel = () => void server.close()
  signal.addEventListener("abort", cancel, { once: true })
  try {
    await server.connect(transport)
    transport.onmessage?.({
      jsonrpc: "2.0",
      id,
      method: request.method,
      // The envelope's io.modelcontextprotocol/* keys are lifted out of
      // ctx.mcpReq._meta; what remains (progressToken) is legacy-shaped.
      params: { ...request.params, _meta: ctx.mcpReq._meta },
    })
    const message = await response
    if ("error" in message) {
      throw new ProtocolError(
        message.error.code,
        message.error.message,
        message.error.data
      )
    }
    return (message as { result: T }).result
  } finally {
    signal.removeEventListener("abort", cancel)
    void server.close()
  }
}
