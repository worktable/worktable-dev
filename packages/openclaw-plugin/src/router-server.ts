// The stdio MCP server OpenClaw runs as the agent's one `worktable` tools
// entry, when agent previews are on. Every call goes through
// @worktable/mcp-router, with the same rules as the Worktable CLI's bridge
// (`worktable mcp --client`): the `worktable` argument, ids that carry their
// Worktable, then the Default.
//
// Like the rest of the plugin it speaks JSON-RPC itself instead of bundling
// an MCP SDK: one JSON message per line on stdio.

import { createInterface } from "node:readline"
import type { Readable, Writable } from "node:stream"
import { createRouter, routedInstructions, type Tool, type ToolResult } from "./router-core.js"
import { createRouterHost, trustedReadOnly, type RouterHostOptions, type Routes } from "./router-host.js"

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
/** How long start-up waits for the tool list and instructions before answering without instructions. */
const START_BUDGET_MS = 8_000

type Id = string | number

interface Message {
  jsonrpc?: string
  id?: Id | null
  method?: string
  params?: Record<string, unknown>
}

export interface RouterServerOptions extends RouterHostOptions {
  routes: Routes
  version: string
  input: Readable
  output: Writable
}

function errorText(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] }
}

/** What `work` gives, unless `signal` gives up on it first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener("abort", stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

/** Serves until the input ends. */
export async function serveRouter(options: RouterServerOptions): Promise<void> {
  const { routes, output } = options
  const log = options.log ?? (() => undefined)
  const { host, toolList, close, knownKind } = createRouterHost(routes, options)
  const router = createRouter(host)
  const inFlight = new Map<Id, AbortController>()

  let listed: Promise<{ tools: Tool[]; instructions?: string }> | undefined
  /**
   * The tool list. Discovery runs to its end, each Worktable in turn with its
   * own short limit, whoever stops waiting; `signal` only ends this wait.
   */
  function tools(signal: AbortSignal) {
    listed ??= toolList(new AbortController().signal).catch((error: unknown) => {
      listed = undefined
      throw error
    })
    const discovery = listed
    return new Promise<Awaited<typeof discovery>>((resolve, reject) => {
      const stop = () => reject(signal.reason)
      if (signal.aborted) return stop()
      signal.addEventListener("abort", stop, { once: true })
      discovery.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
    })
  }

  function write(message: Record<string, unknown>): void {
    output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
  }

  async function initialize(params: Record<string, unknown> | undefined) {
    const asked = typeof params?.protocolVersion === "string" ? params.protocolVersion : undefined
    let instructions: string | undefined
    // One budget for everything start-up waits on.
    const deadline = AbortSignal.timeout(START_BUDGET_MS)
    try {
      instructions = (await tools(deadline)).instructions
    } catch (error) {
      log(`Starting without the Default's instructions: ${error instanceof Error ? error.message : String(error)}`)
    }
    // Every Worktable it reaches and its Default, where the Default named itself alone.
    let text = instructions ?? ""
    if (routes.worktables.length > 1) {
      const directory = await untilAborted(host.directory(deadline), deadline).catch(() => null)
      // A Worktable not yet known to be personal goes by its handle, as a Team one does.
      text = routedInstructions(
        instructions,
        (directory?.worktables ?? routes.worktables.map((worktable) => ({ ...worktable, isDefault: worktable.handle === routes.default }))).map(
          (worktable) => ({
            handle: worktable.handle,
            name: worktable.name,
            kind: knownKind(worktable.handle) === "personal" ? ("personal" as const) : ("team" as const),
            isDefault: worktable.isDefault,
          })
        )
      )
    }
    return {
      protocolVersion: asked && PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "worktable", version: options.version },
      ...(text ? { instructions: text } : {}),
    }
  }

  async function answer(message: Message): Promise<unknown> {
    switch (message.method) {
      case "initialize":
        return initialize(message.params)
      case "ping":
        return {}
      case "tools/list":
        return { tools: router.listTools(trustedReadOnly((await tools(new AbortController().signal)).tools)) }
      case "tools/call": {
        const name = message.params?.name
        if (typeof name !== "string") throw Object.assign(new Error("tools/call needs a name"), { code: -32602 })
        const args = (message.params?.arguments ?? {}) as Record<string, unknown>
        const controller = new AbortController()
        if (message.id !== undefined && message.id !== null) inFlight.set(message.id, controller)
        try {
          // The router names each Worktable and learns which tools only read
          // from the list, so it must be known first.
          const known = await tools(controller.signal).catch(() => undefined)
          if (known) router.listTools(trustedReadOnly(known.tools))
          return await router.callTool(name, args, controller.signal)
        } catch (error) {
          if (controller.signal.aborted) throw Object.assign(new Error("Cancelled"), { cancelled: true })
          return errorText(error instanceof Error ? error.message : String(error))
        } finally {
          if (message.id !== undefined && message.id !== null) inFlight.delete(message.id)
        }
      }
      default:
        throw Object.assign(new Error(`Method not found: ${message.method}`), { code: -32601 })
    }
  }

  function handle(line: string): void {
    if (!line.trim()) return
    let message: Message
    try {
      message = JSON.parse(line) as Message
    } catch {
      write({ id: null, error: { code: -32700, message: "Parse error" } })
      return
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) {
      write({ id: null, error: { code: -32600, message: "Invalid Request" } })
      return
    }
    if (message.id === undefined || message.id === null) {
      // A notification: only a cancel needs anything done.
      if (message.method === "notifications/cancelled") {
        const requestId = message.params?.requestId as Id | undefined
        if (requestId !== undefined) inFlight.get(requestId)?.abort(new Error("Cancelled"))
      }
      return
    }
    const id = message.id
    answer(message).then(
      (result) => write({ id, result }),
      (error: unknown) => {
        // A cancelled request gets no answer.
        if ((error as { cancelled?: unknown }).cancelled) return
        const code = (error as { code?: unknown }).code
        write({
          id,
          error: {
            code: typeof code === "number" ? code : -32603,
            message: error instanceof Error ? error.message : String(error),
          },
        })
      }
    )
  }

  const lines = createInterface({ input: options.input, crlfDelay: Infinity })
  lines.on("line", handle)
  await new Promise<void>((resolve) => lines.once("close", resolve))
  for (const controller of inFlight.values()) controller.abort(new Error("Closed"))
  await close()
}
