import type { PendingCursor } from "./cursor.ts"
import type { Directory, WorktableEntry } from "./directory.ts"
import { defaultUnreachable, outcomeUnknown, worktableRefused, worktableUnreachable, type RouterError } from "./errors.ts"
import { mergePending, mergeSearch, mergeState, type PerWorktable } from "./merge.ts"
import { withToolCallers } from "./panel-tools.ts"
import { PANEL_LISTEN, PANEL_LOAD, PANEL_SHOW } from "./panel.ts"
import { routeCall, withWorktableArgument, type Route } from "./route.ts"
import { isNoAnswerInTime, isWorktableRefused, type Tool, type ToolResult } from "./tool.ts"

/**
 * What a host does for the router: where its Worktables are, and the calls.
 * `call` and `locate` throw, or return null for `locate`, when a Worktable
 * can't be reached; a Worktable's own error comes back as a result. `call`
 * throws a WorktableRefused when the Worktable turned the agent away.
 */
export interface RouterHost {
  directory(signal: AbortSignal): Promise<Directory>
  call(handle: string, name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult>
  locate(handle: string, ids: string[], signal: AbortSignal): Promise<{ here: string[] } | null>
}

export interface RouterOptions {
  /** How long search waits for every Worktable before leaving the late ones out. */
  searchBudgetMs?: number
  /** How long each Worktable gets to say whether it has an old id, before it counts as not answering. */
  locateBudgetMs?: number
}

/** A router error as a tool result, in the form a Worktable returns its own. */
export function errorResult(error: RouterError): ToolResult {
  const { message, ...rest } = error
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: message, ...rest }, null, 2) }] }
}

/** Revisions handed to agents, so an integer `since` maps back to a cursor. Most recent kept. */
const CURSORS_KEPT = 256
/** Old ids and result ids whose Worktable the router remembers. Most recent kept. */
const LOCATED_KEPT = 10_000
/** How long a failed call keeps a Worktable marked unavailable before it is tried again. */
const RETRY_AFTER_MS = 30_000
/** A pending call's answers from each Worktable, and where the agent's cursor goes from there. */
type PendingAnswer = { settled: PerWorktable<ToolResult>; cursor: PendingCursor }

/** Answers kept for waits to come, after the agent gave up on the wait they were for. Most recent kept. */
const LATE_KEPT = 8
/** Items handed to the agent per Worktables and scope, so a late answer never hands one out twice. Most recent kept. */
const DELIVERED_KEPT = 512

/**
 * One router per agent connection. It keeps what it learns for its lifetime:
 * where old ids live (they never move), which Worktables failed last, and the
 * pending cursors it has handed out.
 */
export function createRouter(host: RouterHost, options: RouterOptions = {}) {
  const searchBudgetMs = options.searchBudgetMs ?? 1500
  const locateBudgetMs = options.locateBudgetMs ?? 5000
  // A Default that isn't asked as an app with panels doesn't list these.
  const readOnly = new Map<string, boolean>([PANEL_SHOW, PANEL_LOAD, PANEL_LISTEN].map((name) => [name, true]))
  /** Tools whose results may carry fields their output schema doesn't list. */
  const openOutput = new Set<string>()
  const located = new Map<string, string[]>()
  /** Each Worktable's last call: whether it answered, and if not, whether it turned the agent away. */
  const lastCall = new Map<string, { ok: boolean; at: number; refused?: boolean }>()
  const cursors = new Map<number, PendingCursor>()
  /** Late pending answers no wait has taken yet, oldest first, by the Worktables and scope they were for. */
  const late: Array<{ key: string; settled: PerWorktable<ToolResult> }> = []
  /** Waits in progress, by the Worktables and scope they're for: each takes one late answer it hasn't seen. */
  const waiting = new Map<string, Set<(settled: PerWorktable<ToolResult>) => "taken" | "seen" | "busy">>()
  /**
   * Items handed to the agent by waits, by the Worktables and scope they were
   * for: `handle itemId` to the revision it was handed out at. A request that
   * reopens comes back under its id at a later revision, and is new again.
   */
  const delivered = new Map<string, Map<string, number>>()
  // Starting from the clock keeps a restarted router from taking a revision
  // its predecessor handed out for one of its own.
  let lastRevision = Date.now()

  /** Whether the router's own last call says a Worktable is up, while that still counts. */
  function reachable(handle: string): boolean | undefined {
    const last = lastCall.get(handle)
    if (!last) return undefined
    return last.ok || Date.now() - last.at < RETRY_AFTER_MS ? last.ok : undefined
  }

  function remember(id: string, handles: string[]) {
    located.delete(id)
    located.set(id, handles)
    if (located.size > LOCATED_KEPT) located.delete(located.keys().next().value!)
  }

  async function directory(signal: AbortSignal): Promise<Directory> {
    const listed = await host.directory(signal)
    return {
      ...listed,
      worktables: listed.worktables.map((worktable) => {
        const available = reachable(worktable.handle) ?? worktable.available
        // Down because it turned the agent away, which the agent is told.
        return !available && lastCall.get(worktable.handle)?.refused
          ? { ...worktable, available, refused: true }
          : { ...worktable, available }
      }),
    }
  }

  /** A call to one Worktable; undefined when it couldn't be reached or didn't answer. */
  async function reach(
    handle: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<ToolResult | undefined> {
    const result = await attempt(handle, name, args, signal)
    return result === "no-answer" ? undefined : result
  }

  /** As reach, telling a call that was sent and went unanswered from one that never arrived. */
  async function attempt(
    handle: string,
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal
  ): Promise<ToolResult | undefined | "no-answer"> {
    try {
      const result = await host.call(handle, name, args, signal)
      lastCall.set(handle, { ok: true, at: Date.now() })
      return result
    } catch (error) {
      if (signal.aborted) throw error
      lastCall.set(handle, { ok: false, at: Date.now(), ...(isWorktableRefused(error) ? { refused: true } : {}) })
      return isNoAnswerInTime(error) ? "no-answer" : undefined
    }
  }

  async function locate(ids: string[], dir: Directory, signal: AbortSignal): Promise<Record<string, string[]>> {
    const answers = await Promise.all(
      dir.worktables.map(async ({ handle }) => {
        // A stalled Worktable must not hold up the one that has the id.
        const attempt = linked(signal)
        const timer = setTimeout(() => attempt.abort(new Error("No answer in time")), locateBudgetMs)
        const answer = await host
          .locate(handle, ids, attempt.signal)
          .catch(() => {
            if (signal.aborted) throw signal.reason
            return null
          })
          .finally(() => clearTimeout(timer))
        return { handle, here: answer ? new Set(answer.here) : null }
      })
    )
    const everyoneAnswered = answers.every((answer) => answer.here !== null)
    const found: Record<string, string[]> = {}
    for (const id of ids) {
      found[id] = answers.filter((answer) => answer.here?.has(id)).map((answer) => answer.handle)
      // "Nowhere" is only certain when every Worktable answered.
      if (found[id]!.length > 0 || everyoneAnswered) remember(id, found[id]!)
    }
    return found
  }

  /**
   * The result names its Worktable, as a preview Worktable's own results do:
   * in its data, which is all some clients show the agent, and in its text.
   */
  function named(result: ToolResult, worktable: WorktableEntry, tool: string): ToolResult {
    if (result.isError || result.structuredContent?.["worktable"]) return result
    if (result.content.some((item) => item.type === "text" && item.text?.startsWith("From the Worktable "))) return result
    const structured = result.structuredContent && openOutput.has(tool)
    return {
      ...result,
      content: [
        ...result.content,
        { type: "text", text: `From the Worktable ${JSON.stringify(worktable.name)} (@${worktable.handle}).` },
      ],
      ...(structured
        ? { structuredContent: { ...result.structuredContent, worktable: { handle: worktable.handle, name: worktable.name } } }
        : {}),
    }
  }

  function entry(dir: Directory, handle: string): WorktableEntry {
    return dir.worktables.find((worktable) => worktable.handle === handle)!
  }

  /** Why the router's last call to a Worktable got no result: it turned the agent away, or wasn't reached. */
  function notReached(worktable: WorktableEntry): ToolResult {
    return errorResult(
      lastCall.get(worktable.handle)?.refused ? worktableRefused(worktable) : worktableUnreachable(worktable)
    )
  }

  async function one(
    route: Extract<Route, { kind: "one" }>,
    name: string,
    dir: Directory,
    retry: () => Promise<ToolResult>,
    signal: AbortSignal
  ): Promise<ToolResult> {
    const target = entry(dir, route.handle)
    const sent = await attempt(route.handle, name, route.args, signal)
    // A change that went unanswered may have been made: never "try again" blind.
    if (sent === "no-answer" && !readOnly.get(name)) return errorResult(outcomeUnknown(target))
    const result = sent === "no-answer" ? undefined : sent
    if (result?.isError && route.then) {
      // A Space no Worktable lists yet: the first that has it answers.
      for (const next of route.then) {
        const other = await reach(next, name, route.args, signal)
        if (other && !other.isError) return named(other, entry(dir, next), name)
      }
    }
    if (result) return named(result, target, name)
    // Nothing named this Worktable: a read goes on elsewhere, a write stops (D4).
    if (route.unnamed && readOnly.get(name)) return retry()
    // Turned away, it is up: naming another Worktable is no way round that.
    if (route.unnamed && target.isDefault && !lastCall.get(target.handle)?.refused)
      return errorResult(
        defaultUnreachable(
          target.name,
          dir.worktables.filter((worktable) => worktable !== target && worktable.available)
        )
      )
    return notReached(target)
  }

  /** Each Worktable in turn until one answers; its state carries the whole list. */
  async function state(handles: string[], args: Record<string, unknown>, dir: Directory, signal: AbortSignal) {
    for (const handle of handles) {
      const result = await reach(handle, "worktable_state", args, signal)
      if (result) return mergeState(result, await directory(signal))
    }
    return notReached(entry(dir, handles[0]!))
  }

  async function search(
    name: string,
    handles: string[],
    args: Record<string, unknown>,
    dir: Directory,
    signal: AbortSignal
  ): Promise<ToolResult> {
    const controller = linked(signal)
    const settled = new Map<string, ToolResult | undefined>()
    let answered!: () => void
    const firstAnswer = new Promise<void>((resolve) => (answered = resolve))
    const calls = handles.map((handle) =>
      reach(handle, name, args, controller.signal).then(
        (result) => {
          settled.set(handle, result)
          if (result) answered()
        },
        () => undefined
      )
    )
    const all = Promise.all(calls)
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      all,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, searchBudgetMs)
      }),
    ])
    clearTimeout(timer)
    // None has answered yet: the first that does answers, rather than none.
    if (![...settled.values()].some(Boolean)) await Promise.race([all, firstAnswer])
    controller.abort()
    if (signal.aborted) throw signal.reason
    // Late isn't down: a slow search leaves a Worktable marked as it was.
    // One that turned the agent away answered, and says so.
    const refused = handles.filter((handle) => settled.has(handle) && !settled.get(handle) && lastCall.get(handle)?.refused)
    const late = handles.filter((handle) => settled.get(handle) === undefined && !refused.includes(handle))
    const results: PerWorktable<ToolResult> = handles.flatMap((handle) => {
      const result = settled.get(handle)
      return result ? [{ worktable: entry(dir, handle), result }] : []
    })
    for (const { worktable, result } of results) {
      // Released Worktables' result ids don't say where they're from: remember.
      const items = result.structuredContent?.["results"]
      if (name === "search" && Array.isArray(items))
        for (const item of items) {
          const id = (item as { id?: unknown }).id
          // Two Worktables can return the same id; then a fetch of it asks which.
          if (typeof id === "string")
            remember(id, [...new Set([...(located.get(id) ?? []), worktable.handle])])
        }
    }
    return (
      mergeSearch(name, results, late.map((handle) => entry(dir, handle)), {
        maxResults: typeof args["maxResults"] === "number" ? args["maxResults"] : undefined,
        refused: refused.map((handle) => entry(dir, handle)),
      }) ??
      notReached(entry(dir, handles[0]!))
    )
  }

  /**
   * One round of a pending call: every Worktable's answer, and the cursor the
   * round moved on to. `signal` cuts it short; a wait is never cut short just
   * because the agent gave up on it (see pending).
   */
  async function pendingRound(
    handles: string[],
    args: Record<string, unknown>,
    start: PendingCursor,
    dir: Directory,
    signal: AbortSignal
  ): Promise<PendingAnswer> {
    const rest = { ...args }
    delete rest["since"]
    let cursor = start
    let settled: PerWorktable<ToolResult> = []
    // A wait is cut short once another Worktable answers, and a Worktable
    // marks what it answers with as shown before its answer arrives. A wait
    // without since could then lose what it marked. So a Worktable without a
    // position is first read without waiting, a read that always completes,
    // and waits only from the position that read gives it.
    const fresh = args["wait"] === true ? handles.filter((handle) => cursor[handle] === undefined) : []
    if (fresh.length > 0) {
      const read: Record<string, unknown> = { ...rest, mode: "notices", undelivered: true }
      delete read["wait"]
      const first = await Promise.all(
        fresh.map(async (handle) => ({
          handle,
          result: await reach(handle, "worktable_pending", read, signal),
        }))
      )
      for (const { handle, result } of first) if (result) settled.push({ worktable: entry(dir, handle), result })
      if (settled.some(({ result }) => hasItems(result))) return { settled, cursor }
      cursor = mergePending(settled, cursor, 0)?.cursor ?? cursor
      settled = []
    }
    const controller = linked(signal)
    await new Promise<void>((resolve) => {
      let left = handles.length
      for (const handle of handles) {
        const position = cursor[handle]
        reach(handle, "worktable_pending", position === undefined ? rest : { ...rest, since: position }, controller.signal)
          .then(
            (result) => {
              if (controller.signal.aborted) return
              if (result) settled.push({ worktable: entry(dir, handle), result })
              // A wait answers as soon as any Worktable has something.
              if (args["wait"] === true && result && hasItems(result)) resolve()
            },
            () => undefined
          )
          .finally(() => {
            if (--left === 0) resolve()
          })
      }
    })
    controller.abort()
    if (signal.aborted) throw signal.reason
    return { settled, cursor }
  }

  function noteDelivered(key: string, settled: PerWorktable<ToolResult>): void {
    let handed = delivered.get(key)
    if (!handed) delivered.set(key, (handed = new Map()))
    for (const { worktable, result } of settled)
      for (const { id, revision } of itemsOf(result)) {
        const at = `${worktable.handle} ${id}`
        const before = handed.get(at) ?? -Infinity
        handed.delete(at)
        handed.set(at, Math.max(before, revision))
      }
    while (handed.size > DELIVERED_KEPT) handed.delete(handed.keys().next().value!)
  }

  /** Answers without the items waits for the same have already handed the agent. */
  function undelivered(key: string, settled: PerWorktable<ToolResult>): PerWorktable<ToolResult> {
    const handed = delivered.get(key)
    if (!handed?.size) return settled
    return settled.map(({ worktable, result }) => {
      const items = result.structuredContent?.["items"]
      if (result.isError || !Array.isArray(items)) return { worktable, result }
      const left = items.filter((item) => {
        const known = pendingItem(item)
        const at = known && handed.get(`${worktable.handle} ${known.id}`)
        return at === undefined || known!.revision > at
      })
      if (left.length === items.length) return { worktable, result }
      const count = result.structuredContent!["count"]
      const structuredContent = {
        ...result.structuredContent,
        items: left,
        count: typeof count === "number" ? count - (items.length - left.length) : count,
      }
      return { worktable, result: { ...result, structuredContent } }
    })
  }

  /**
   * What a wait found after the agent gave up on it: the Worktable marked it
   * shown when it answered, so this may be the only copy. It goes to a wait
   * for the same Worktables and scope, one in progress or else the next one.
   */
  function keepLate(key: string, found: PerWorktable<ToolResult>): void {
    const settled = undelivered(key, found)
    if (!settled.some(({ result }) => hasItems(result))) return
    const answers: Array<"seen" | "busy"> = []
    for (const take of waiting.get(key) ?? []) {
      const answer = take(settled)
      if (answer === "taken") return
      answers.push(answer)
    }
    // Waits in progress that have all got past it need it no more.
    if (answers.length > 0 && answers.every((answer) => answer === "seen")) return
    late.push({ key, settled })
    if (late.length > LATE_KEPT) late.shift()
  }

  /**
   * A wait that the agent's giving up never cuts short. If the agent gives up,
   * or another wait's late answer completes this one first, its round goes on
   * to its end and what it finds is kept for the next wait (keepLate).
   */
  async function heldWait(
    key: string,
    handles: string[],
    args: Record<string, unknown>,
    cursor: PendingCursor,
    newer: (settled: PerWorktable<ToolResult>) => PerWorktable<ToolResult>,
    dir: Directory,
    signal: AbortSignal
  ): Promise<PendingAnswer> {
    const round = pendingRound(handles, args, cursor, dir, new AbortController().signal)
    let handed: PerWorktable<ToolResult> | undefined
    let handOver!: (settled: PerWorktable<ToolResult>) => void
    const handedOver = new Promise<PerWorktable<ToolResult>>((resolve) => (handOver = resolve))
    const take = (settled: PerWorktable<ToolResult>) => {
      const fresh = newer(settled)
      if (!fresh.some(({ result }) => hasItems(result))) return "seen" as const
      if (handed) return "busy" as const
      handed = fresh
      handOver(fresh)
      return "taken" as const
    }
    let takers = waiting.get(key)
    if (!takers) waiting.set(key, (takers = new Set()))
    takers.add(take)
    let answeredBy: "round" | "handover" | undefined
    let gaveUp: (() => void) | undefined
    try {
      const first = await Promise.race([
        round.then((own) => ({ by: "round" as const, ...own })),
        handedOver.then((settled) => ({ by: "handover" as const, settled, cursor })),
        new Promise<never>((_, reject) => {
          gaveUp = () => reject(signal.reason)
          if (signal.aborted) gaveUp()
          else signal.addEventListener("abort", gaveUp, { once: true })
        }),
      ])
      answeredBy = first.by
      return first
    } finally {
      if (gaveUp) signal.removeEventListener("abort", gaveUp)
      takers.delete(take)
      if (takers.size === 0) waiting.delete(key)
      // Handed over just as this call ended otherwise: it goes on to the next wait.
      if (handed && answeredBy !== "handover") keepLate(key, handed)
      void round.then(
        ({ settled }) => {
          if (answeredBy !== "round" && settled.some(({ result }) => hasItems(result))) keepLate(key, settled)
        },
        () => undefined
      )
    }
  }

  async function pending(handles: string[], args: Record<string, unknown>, dir: Directory, signal: AbortSignal) {
    const { since, ...rest } = args
    // A revision this router didn't hand out (say, after a restart) starts
    // afresh, which first returns whatever the agent hasn't been shown.
    const cursor = (typeof since === "number" ? cursors.get(since) : undefined) ?? {}
    // A late answer from a Worktable the agent has already got past is old news.
    const newer = (settled: PerWorktable<ToolResult>) =>
      settled.filter(({ worktable, result }) => {
        const revision = result.structuredContent?.["revision"]
        const position = cursor[worktable.handle]
        return !(typeof revision === "number" && position !== undefined && revision <= position)
      })

    let answered: PendingAnswer | undefined
    if (args["wait"] !== true) {
      answered = await pendingRound(handles, args, cursor, dir, signal)
    } else {
      const key = `${handles.join(" ")} ${stable(rest)}`
      while (!answered) {
        const index = late.findIndex((kept) => kept.key === key)
        if (index < 0) break
        const kept = newer(undelivered(key, late.splice(index, 1)[0]!.settled))
        if (kept.some(({ result }) => hasItems(result))) answered = { settled: kept, cursor }
      }
      answered ??= await heldWait(key, handles, args, cursor, newer, dir, signal)
    }
    const { settled } = answered
    if (args["wait"] === true) noteDelivered(`${handles.join(" ")} ${stable(rest)}`, settled)
    const order = new Map(handles.map((handle, index) => [handle, index]))
    settled.sort((a, b) => order.get(a.worktable.handle)! - order.get(b.worktable.handle)!)
    const revision = lastRevision + 1
    const merged = mergePending(settled, answered.cursor, revision)
    if (!merged)
      return settled.find(({ result }) => result.isError)?.result ?? notReached(entry(dir, handles[0]!))
    lastRevision = revision
    cursors.set(revision, merged.cursor)
    if (cursors.size > CURSORS_KEPT) cursors.delete(cursors.keys().next().value!)
    return merged.result
  }

  /** One Worktable at a time, until one hands over a delivery: never two leases. */
  async function claim(handles: string[], args: Record<string, unknown>, dir: Directory, signal: AbortSignal) {
    // A claim without waitSeconds waits the server's longest, so the first
    // pass asks each Worktable not to wait at all.
    const sweep = handles.length > 1 ? { ...args, waitSeconds: 0 } : args
    let last: ToolResult | undefined
    for (const handle of handles) {
      if (!entry(dir, handle).available && handles.length > 1) continue
      const sent = await attempt(handle, "worktable_delivery_claim", sweep, signal)
      // It may hold a lease the agent doesn't know of: claiming on would take a second.
      if (sent === "no-answer") return errorResult(outcomeUnknown(entry(dir, handle)))
      const result = sent
      if (!result) continue
      last = named(result, entry(dir, handle), "worktable_delivery_claim")
      if (!result.isError && result.structuredContent?.["delivery"]) return last
    }
    // Nothing waiting anywhere. A claim that asked to wait waits on the first
    // Worktable that's up, the Default if it is, and only there:
    // - Waiting claims on several Worktables can each hand out a lease. A wait
    //   given up when another answers may still claim on its server after the
    //   router stopped listening, leaving a lease nobody holds: its message
    //   is stuck until the lease runs out, and the try counts.
    // - The only wait that wakes without claiming is worktable_pending, and
    //   it marks what it answers as shown, which would hide it from the
    //   agent's own pending reads.
    // - Agents that wait for messages wait with worktable_pending, which does
    //   listen on every Worktable. A claim is a check when asked, and the
    //   next claim's first pass finds what arrived elsewhere meanwhile.
    if (args["waitSeconds"] !== 0 && handles.length > 1) {
      const first = handles.find((handle) => reachable(handle) !== false)
      if (first) {
        const result = await attempt(first, "worktable_delivery_claim", args, signal)
        if (result === "no-answer") return errorResult(outcomeUnknown(entry(dir, first)))
        if (result) return named(result, entry(dir, first), "worktable_delivery_claim")
      }
    }
    return last ?? notReached(entry(dir, handles[0]!))
  }

  async function callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    const dir = await directory(signal)
    const call = { name, arguments: args }
    const options = { located: Object.fromEntries(located), readOnly: readOnly.get(name) ?? false }
    let route = routeCall(call, dir, options)
    if (route.kind === "locate") {
      const found = await locate(route.ids, dir, signal)
      route = routeCall(call, dir, { ...options, located: { ...options.located, ...found } })
    }
    switch (route.kind) {
      case "error":
        return errorResult(route.error)
      case "locate":
        // Every id now has an answer, so routing again never asks twice.
        throw new Error("The router asked to locate ids it had already located.")
      case "one":
        return one(route, name, dir, () => callTool(name, args, signal), signal)
      case "fanout":
        if (route.merge === "state") return state(route.handles, route.args, dir, signal)
        if (route.merge === "search") return search(name, route.handles, route.args, dir, signal)
        if (route.merge === "pending") return pending(route.handles, route.args, dir, signal)
        return claim(route.handles, route.args, dir, signal)
    }
  }

  return {
    /**
     * The host learned some other way that a Worktable didn't answer, such as
     * a missed connection handshake: treated as a failed call, until it is
     * tried again.
     */
    noteUnreachable(handle: string): void {
      lastCall.set(handle, { ok: false, at: Date.now() })
    },
    listTools<T extends Tool>(base: T[]): T[] {
      for (const tool of base) {
        readOnly.set(tool.name, tool.annotations?.readOnlyHint === true)
        const output = tool["outputSchema"] as { additionalProperties?: unknown } | undefined
        if (output && output.additionalProperties !== false) openOutput.add(tool.name)
        else openOutput.delete(tool.name)
      }
      return withToolCallers(withWorktableArgument(base))
    },
    callTool,
  }
}

/** A controller that also aborts when `parent` does. */
function linked(parent: AbortSignal): AbortController {
  const controller = new AbortController()
  if (parent.aborted) controller.abort(parent.reason)
  else parent.addEventListener("abort", () => controller.abort(parent.reason), { once: true })
  return controller
}

function hasItems(result: ToolResult): boolean {
  const count = result.structuredContent?.["count"]
  return !result.isError && typeof count === "number" && count > 0
}

/** A call's arguments in one stable form, to tell when two waits ask for the same. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`
  return JSON.stringify(value) ?? "null"
}

/** A pending item's id and revision. Without a revision, any later copy counts as the same item. */
function pendingItem(item: unknown): { id: string; revision: number } | undefined {
  const { itemId, revision } = (item ?? {}) as { itemId?: unknown; revision?: unknown }
  if (typeof itemId !== "string") return undefined
  return { id: itemId, revision: typeof revision === "number" ? revision : Infinity }
}

function itemsOf(result: ToolResult): Array<{ id: string; revision: number }> {
  const items = result.structuredContent?.["items"]
  return Array.isArray(items) ? items.flatMap((item) => pendingItem(item) ?? []) : []
}
