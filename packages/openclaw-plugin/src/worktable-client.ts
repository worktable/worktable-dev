import { name as packageName, version as packageVersion } from "../package.json"
import { isWorktableHandle } from "./router-core.js"
import type {
  ToolCallResult,
  ToolDefinition,
  WorktableLabel,
  ClaimedWorktableComments,
  ClaimedWorktableDelivery,
  WorktableClient,
  WorktableParticipant,
  WorktablePostResult,
  WorktableThreadSummary,
} from "./types.js"

export function worktableMcpEndpoint(server: string): URL {
  const url = new URL(server)
  const basePath = url.pathname.replace(/\/+$/, "")
  if (!basePath.endsWith("/mcp")) url.pathname = `${basePath}/mcp`
  return url
}

/** A Worktable's handle and name as a result gives them, or null. */
export function worktableLabelOf(result: Record<string, unknown>): WorktableLabel | null {
  const { handle, name } = (result.worktable ?? {}) as { handle?: unknown; name?: unknown }
  return typeof handle === "string" && isWorktableHandle(handle) && typeof name === "string" ? { handle, name } : null
}

/** Comments a recovered answer already reached, for OpenClaw's retries. */
const answeredComments = new Set<string>()
function rememberAnswered(key: string): void {
  answeredComments.add(key)
  if (answeredComments.size > 500)
    answeredComments.delete(answeredComments.values().next().value!)
}

function textResult(result: unknown): Record<string, unknown> {
  const response = result as {
    isError?: boolean
    content?: Array<{ type: string; text?: string }>
  }
  const text = response.content?.find((item) => item.type === "text")?.text
  if (!text) throw new Error("Worktable MCP returned no text result")
  if (response.isError) {
    // Worktable answered and refused, as opposed to not answering at all.
    const refusal = (error: Error) => Object.assign(error, { refused: true })
    try {
      const parsed = JSON.parse(text) as { code?: string; error?: string }
      const error = new Error(parsed.error ?? text)
      // What Worktable returned with it, such as the messages a refused post
      // missed.
      Object.assign(error, { code: parsed.code, details: parsed })
      throw refusal(error)
    } catch (error) {
      if (error instanceof Error && "code" in error) throw error
      throw refusal(new Error(text))
    }
  }
  return JSON.parse(text) as Record<string, unknown>
}

type ThreadDeliveryCall = (
  request: Record<string, unknown>
) => Promise<Record<string, unknown>>

export function claimWithThreadLocations(
  call: ThreadDeliveryCall,
  waitSeconds: number,
  comments = false,
  turns = false,
  guestMessages = true
): Promise<Record<string, unknown>> {
  return call({
    action: "claim",
    waitSeconds,
    threadLocationVersion: 2,
    ...(guestMessages ? { guestMessages: true } : {}),
    ...(comments ? { comments: true } : {}),
    ...(turns ? { turns: true } : {}),
  })
}

/** A Worktable from before an option refuses the option by name. */
function refusedOption(error: unknown, option: string): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return text.includes(option) && /unrecognized|unknown|invalid/i.test(text)
}

/** How long a Worktable that refused turns is believed before asking again. */
export const TURNS_REFUSAL_MS = 30 * 60 * 1_000

/**
 * Claim, asking for comments and turns too while this Worktable takes them.
 * One that refuses comments is asked once more without, and not asked again.
 * One that refuses turns is asked again later, in case it was upgraded.
 */
export async function claimAskingForComments(
  call: ThreadDeliveryCall,
  waitSeconds: number,
  asks: {
    comments: boolean
    turnsRefusedAt?: number
    guestsRefusedAt?: number
  },
  now = Date.now()
): Promise<Record<string, unknown>> {
  const guests =
    asks.guestsRefusedAt === undefined ||
    now - asks.guestsRefusedAt >= TURNS_REFUSAL_MS
  const turns =
    asks.turnsRefusedAt === undefined ||
    now - asks.turnsRefusedAt >= TURNS_REFUSAL_MS
  try {
    const result = await claimWithThreadLocations(
      call,
      waitSeconds,
      asks.comments,
      turns,
      guests
    )
    if (turns) asks.turnsRefusedAt = undefined
    return result
  } catch (error) {
    if (guests && refusedOption(error, "guestMessages")) {
      asks.guestsRefusedAt = now
      return claimAskingForComments(call, waitSeconds, asks, now)
    }
    if (turns && refusedOption(error, "turns")) {
      asks.turnsRefusedAt = now
      return claimAskingForComments(call, waitSeconds, asks, now)
    }
    if (!asks.comments || !refusedOption(error, "comments")) throw error
    asks.comments = false
    return claimAskingForComments(call, waitSeconds, asks, now)
  }
}

// Worktable answers MCP POSTs with plain JSON (stateless, no sessions), so the
// adapter speaks JSON-RPC over fetch itself instead of bundling an MCP SDK.
// Streamed (SSE) responses are still read for servers that choose them.
const MCP_PROTOCOL_VERSION = "2025-11-25"
const REQUEST_TIMEOUT_MS = 35_000
const MAX_ERROR_BODY_CHARS = 500

type JsonRpcMessage = {
  jsonrpc?: string
  id?: number | string | null
  method?: string
  result?: unknown
  error?: { code?: unknown; message?: unknown; data?: unknown }
}

function rpcError(error: NonNullable<JsonRpcMessage["error"]>): Error {
  const message =
    typeof error.message === "string" ? error.message : "Unknown error"
  return Object.assign(
    new Error(`MCP error ${String(error.code)}: ${message}`),
    {
      code: error.code,
      data: error.data,
      /** Worktable answered, with an error: not a failure to reach it. */
      rpc: true,
    }
  )
}

function matchingResponse(
  value: unknown,
  id: number
): JsonRpcMessage | undefined {
  const messages = Array.isArray(value) ? value : [value]
  return messages.find(
    (message): message is JsonRpcMessage =>
      typeof message === "object" &&
      message !== null &&
      (message as JsonRpcMessage).id === id &&
      ("result" in message || "error" in message)
  )
}

async function responseFromEventStream(
  body: ReadableStream<Uint8Array>,
  id: number
): Promise<JsonRpcMessage> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ""
  let data: string[] = []
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let newline: number
      while ((newline = buffer.search(/\r\n|\n|\r(?!$)/)) !== -1) {
        const line = buffer.slice(0, newline)
        buffer = buffer.slice(
          newline + (buffer.startsWith("\r\n", newline) ? 2 : 1)
        )
        if (line === "") {
          if (data.length > 0) {
            const response = matchingResponse(
              JSON.parse(data.join("\n")) as unknown,
              id
            )
            if (response) return response
          }
          data = []
        } else if (line.startsWith("data:")) {
          data.push(line.slice(line.startsWith("data: ") ? 6 : 5))
        }
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  throw new Error("Worktable MCP stream ended without a response")
}

export class McpWorktableClient implements WorktableClient {
  readonly #endpoint: URL
  readonly #send: (init: RequestInit) => Promise<Response>
  readonly #closing = new AbortController()
  #initialized = false
  #initializing?: Promise<void>
  #protocolVersion?: string
  #sessionId?: string
  #instructions?: string
  #nextId = 1

  constructor(server: string, token: string) {
    this.#endpoint = worktableMcpEndpoint(server)
    this.#send = (init) => {
      const headers = new Headers(init.headers)
      headers.set("Authorization", `Bearer ${token}`)
      return fetch(this.#endpoint, { ...init, headers, redirect: "error" })
    }
  }

  async #post(
    message: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Response> {
    if (this.#closing.signal.aborted)
      throw new Error("Worktable client is closed")
    const headers: Record<string, string> = {
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    }
    if (this.#protocolVersion)
      headers["mcp-protocol-version"] = this.#protocolVersion
    if (this.#sessionId) headers["mcp-session-id"] = this.#sessionId
    const signals = [
      this.#closing.signal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]
    if (signal) signals.push(signal)
    try {
      const response = await this.#send({
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", ...message }),
        signal: AbortSignal.any(signals),
      })
      if (!response.ok) {
        const text = await response.text().catch(() => "")
        throw Object.assign(
          new Error(
            `Worktable MCP returned HTTP ${response.status}${text ? `: ${text.slice(0, MAX_ERROR_BODY_CHARS)}` : ""}`
          ),
          { status: response.status }
        )
      }
      return response
    } catch (error) {
      if (this.#closing.signal.aborted)
        throw new Error("Worktable client is closed", { cause: error })
      throw error
    }
  }

  async #request(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ result: unknown; response: Response }> {
    const id = this.#nextId++
    const response = await this.#post({ id, method, params }, signal)
    let message: JsonRpcMessage | undefined
    try {
      message = response.headers
        .get("content-type")
        ?.includes("text/event-stream")
        ? response.body
          ? await responseFromEventStream(response.body, id)
          : undefined
        : matchingResponse(await response.json(), id)
    } catch (error) {
      if (this.#closing.signal.aborted)
        throw new Error("Worktable client is closed", { cause: error })
      throw error
    }
    if (!message)
      throw new Error(`Worktable MCP returned no response to ${method}`)
    if (message.error) throw rpcError(message.error)
    return { result: message.result, response }
  }

  async #initialize(): Promise<void> {
    const { result, response } = await this.#request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: packageName, version: packageVersion },
    })
    const negotiated = (result as { protocolVersion?: unknown } | undefined)
      ?.protocolVersion
    if (typeof negotiated !== "string")
      throw new Error(
        "Worktable MCP initialization returned no protocol version"
      )
    this.#protocolVersion = negotiated
    this.#sessionId = response.headers.get("mcp-session-id") ?? undefined
    const instructions = (result as { instructions?: unknown }).instructions
    this.#instructions = typeof instructions === "string" ? instructions : undefined
    const notified = await this.#post({ method: "notifications/initialized" })
    await notified.body?.cancel()
  }

  async #ensureInitialized(signal?: AbortSignal): Promise<void> {
    if (this.#closing.signal.aborted)
      throw new Error("Worktable client is closed")
    if (this.#initialized) return
    // Never start a handshake no caller is waiting for.
    signal?.throwIfAborted()
    // One shared handshake; a failed attempt is cleared so the connector's
    // bounded retry starts a fresh one. A caller's signal only abandons its
    // own wait, not the handshake other callers share.
    this.#initializing ??= this.#initialize().then(
      () => {
        this.#initialized = true
        this.#initializing = undefined
      },
      (error: unknown) => {
        this.#protocolVersion = undefined
        this.#sessionId = undefined
        this.#initializing = undefined
        throw error
      }
    )
    const initializing = this.#initializing
    if (!signal) return initializing
    await new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason)
      signal.addEventListener("abort", abort, { once: true })
      initializing.then(resolve, reject).finally(() => {
        signal.removeEventListener("abort", abort)
      })
    })
  }

  async #call(
    name: string,
    request: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    await this.#ensureInitialized(signal)
    const { result } = await this.#request(
      "tools/call",
      { name, arguments: { request } },
      signal
    )
    return textResult(result)
  }

  /** What this Worktable tells an agent on connecting. */
  async instructions(signal?: AbortSignal): Promise<string | undefined> {
    await this.#ensureInitialized(signal)
    return this.#instructions
  }

  /** Every tool this Worktable lists, as it lists them. */
  async listTools(signal?: AbortSignal): Promise<ToolDefinition[]> {
    await this.#ensureInitialized(signal)
    const tools: ToolDefinition[] = []
    let cursor: string | undefined
    do {
      const { result } = await this.#request("tools/list", cursor ? { cursor } : {}, signal)
      const page = (result ?? {}) as { tools?: unknown; nextCursor?: unknown }
      if (!Array.isArray(page.tools)) throw new Error("Worktable MCP listed no tools")
      tools.push(...(page.tools as ToolDefinition[]))
      cursor = typeof page.nextCursor === "string" && page.nextCursor ? page.nextCursor : undefined
    } while (cursor)
    return tools
  }

  /**
   * A tool call passed through as it is: the Worktable's own result, refusals
   * included. Throws only when the Worktable didn't answer.
   */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<ToolCallResult> {
    await this.#ensureInitialized(signal)
    let result: unknown
    try {
      ;({ result } = await this.#request("tools/call", { name, arguments: args }, signal))
    } catch (error) {
      // An error the Worktable answered with is its answer to this call.
      if ((error as { rpc?: unknown }).rpc === true)
        return { isError: true, content: [{ type: "text", text: (error as Error).message }] }
      throw error
    }
    const answer = (result ?? {}) as Partial<ToolCallResult>
    if (!Array.isArray(answer.content)) throw new Error(`Worktable MCP returned no result for ${name}`)
    return answer as ToolCallResult
  }

  /**
   * Which Worktable this is, as agent previews name it beside every result.
   * Null where it doesn't say: before agent previews. Asked with the same
   * quiet call as the Library skills (see librarySkills).
   */
  async worktable(signal?: AbortSignal): Promise<WorktableLabel | null> {
    return worktableLabelOf(await this.librarySkills(signal))
  }

  async close(): Promise<void> {
    // Aborts in-flight requests, including an unfinished initialization.
    this.#closing.abort()
    this.#initialized = false
  }

  /**
   * The Library skills that apply to this agent. worktable_skills_read
   * without a name lists them without the agent seeing them; worktable_state
   * would, swallowing the change notice the model gets on its next call.
   */
  async librarySkills(signal?: AbortSignal): Promise<Record<string, unknown>> {
    // The skills tools take their arguments flat, not in a request wrapper.
    await this.#ensureInitialized(signal)
    const { result } = await this.#request(
      "tools/call",
      { name: "worktable_skills_read", arguments: {} },
      signal
    )
    return textResult(result)
  }

  async participants(signal?: AbortSignal): Promise<WorktableParticipant[]> {
    const result = await this.#call(
      "worktable_threads_read",
      {
        action: "participants",
      },
      signal
    )
    return result.participants as WorktableParticipant[]
  }

  async listThreads(spaceId?: string): Promise<WorktableThreadSummary[]> {
    const result = await this.#call("worktable_threads_read", {
      action: "list",
      ...(spaceId ? { spaceId } : {}),
    })
    return result.threads as WorktableThreadSummary[]
  }

  /**
   * Whether to ask for comments, until this Worktable says it doesn't know
   * them, and for turns, unless it refused them lately.
   */
  readonly #asks: { comments: boolean; turnsRefusedAt?: number } = {
    comments: true,
  }

  async claim(
    waitSeconds = 25,
    signal?: AbortSignal
  ): Promise<ClaimedWorktableDelivery | ClaimedWorktableComments | null> {
    const result = await claimAskingForComments(
      (request) => this.#call("worktable_thread_delivery", request, signal),
      waitSeconds,
      this.#asks
    )
    const delivery =
      (result.delivery as
        | ClaimedWorktableDelivery
        | ClaimedWorktableComments
        | null) ?? null
    // Agent previews name the Worktable beside every result.
    const worktable = worktableLabelOf(result)
    return delivery && worktable ? { ...delivery, worktable } : delivery
  }

  async answerComments(input: {
    spaceId: string
    annotationIds: string[]
    body: string
    /** OpenClaw's id for this send, the same when it sends it again. */
    deliveryId?: string
  }): Promise<string[]> {
    const answered: string[] = []
    for (const annotationId of new Set(input.annotationIds)) {
      // OpenClaw sends again after a failure; comments that already got
      // this send don't get it twice.
      const key = input.deliveryId
        ? `${input.deliveryId}\0${input.spaceId}\0${annotationId}`
        : undefined
      if (key && answeredComments.has(key)) {
        answered.push(annotationId)
        continue
      }
      try {
        await this.#call("worktable_annotations_write", {
          action: "reply",
          spaceId: input.spaceId,
          annotationId,
          body: input.body,
        })
        if (key) rememberAnswered(key)
        answered.push(annotationId)
      } catch (error) {
        // Worktable refused it: deleted or out of reach since the turn
        // began. Anything else, such as Worktable being down, fails the send
        // so OpenClaw tries again.
        if (!(error as { refused?: boolean }).refused) throw error
      }
    }
    return answered
  }

  async replyToComments(input: {
    messageId: string
    leaseId: string
    body: string
  }): Promise<void> {
    await this.#call("worktable_thread_delivery", { action: "reply", ...input })
  }

  async accept(messageId: string, leaseId: string): Promise<void> {
    await this.#call("worktable_thread_delivery", {
      action: "accept",
      messageId,
      leaseId,
    })
  }

  async progress(
    messageId: string,
    leaseId: string,
    phase: "working" | "receiving",
    receivedCharacters?: number
  ): Promise<void> {
    await this.#call("worktable_thread_delivery", {
      action: "progress",
      messageId,
      leaseId,
      phase,
      receivedCharacters,
    })
  }

  async fail(
    messageId: string,
    leaseId: string,
    retryable: boolean,
    code: string,
    message: string
  ): Promise<void> {
    await this.#call("worktable_thread_delivery", {
      action: "fail",
      messageId,
      leaseId,
      retryable,
      code,
      message,
    })
  }

  async reply(input: {
    location?: import("./types.js").WorktableThreadLocation
    spaceId?: string
    threadId: string
    inReplyTo: string
    to?: string
    responseTo?: string
    authorIdentityId?: string
    deliveryLeaseId?: string
    body: string
    title?: string
    idempotencyKey: string
    /** The newest message the agent has read, after others wrote since its turn. */
    readThrough?: number
  }): Promise<WorktablePostResult> {
    return (await this.#call("worktable_threads_write", {
      action: "post",
      ...input,
      ...(input.responseTo
        ? { notifyIdentityIds: [], responseIdentityId: null }
        : { expectsReply: false }),
      waitSeconds: 0,
    })) as unknown as WorktablePostResult
  }

  async post(input: {
    to?: string
    threadId?: string
    location?: import("./types.js").WorktableThreadLocation
    spaceId?: string
    /** Posted as this identity of the agent's, rather than its default. */
    authorIdentityId?: string
    body: string
    title?: string
    idempotencyKey: string
  }): Promise<WorktablePostResult> {
    return (await this.#call("worktable_threads_write", {
      action: "post",
      ...input,
      waitSeconds: 0,
    })) as unknown as WorktablePostResult
  }
}
