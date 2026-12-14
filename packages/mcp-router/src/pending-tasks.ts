import type { ToolResult } from "./tool.ts"

// A pending wait as an MCP task, for a program that runs tasks (Claude Code on
// 2026-07-28), wherever a router serves it: the CLI bridge, and Worktable
// Cloud's agent router. The wait answers at once with a task, and the program asks for
// it with tasks/get until it completes, while it carries on or sits idle. The
// router's host keeps waiting meanwhile: each round is one held
// wait on every Worktable, which returns when any of them has items, or empty
// after the server's 25 s limit, when the next round starts from where the
// last one got to.
//
// A Worktable marks items shown when it answers a wait, before the program
// has collected them from the task, so what the bridge holds may be the only
// copy. A finished result is kept until the program collects it. A task the
// program drops (it cancelled it, or left too many waiting or uncollected)
// isn't cut short: its round in flight finishes, and whatever it or an
// uncollected result holds goes to a wait for the same Worktables and scope:
// one still working, else the next one started. Only the program leaving
// stops a round.

/** A timer that doesn't keep the process alive where it can say so (Bun, Node); Workers have no such thing. */
function background(timer: unknown): void {
  ;(timer as { unref?: () => void } | null)?.unref?.()
}

/** How often the program should ask. Asking is local and cheap; it bounds how late a wake is. */
export const TASK_POLL_MS = 2_000
/** A waiting task the program stopped asking about is dropped after this long. */
const ABANDONED_MS = 60_000
/** How long a collected result is kept for a program that asks again. */
const COLLECTED_KEPT_MS = 5 * 60_000
/** Waits held at once; a new one beyond this stops the oldest. */
const MAX_WAITING = 8
/** Finished results kept for the program, collected or not. */
const MAX_UNCOLLECTED = 8
/** A round that comes back empty sooner than this waits before the next, so a Worktable that doesn't hold waits isn't asked in a loop. */
const MIN_ROUND_MS = 1_000

/** One round of the wait: the router's own worktable_pending call. Never throws for a Worktable's answer. */
export type PendingRound = (args: Record<string, unknown>, signal: AbortSignal) => Promise<ToolResult>

export class UnknownTaskError extends Error {
  constructor() {
    super("Unknown task")
  }
}

interface Task {
  createdAt: string
  updatedAt: string
  askedAt: number
  controller: AbortController
  /** The program dropped it; a round in flight still finishes. */
  dropped?: boolean
  /** What the wait asked for, apart from where it started; a result replays only into the same. */
  asked: string
  result?: ToolResult
  collected?: boolean
}

/** A wait's arguments without its starting position, in a stable form. */
function askedFor(args: Record<string, unknown>): string {
  const rest = { ...args }
  delete rest["since"]
  return stable(rest)
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(",")}}`
  return JSON.stringify(value) ?? "null"
}

export function createPendingTasks(round: PendingRound) {
  const tasks = new Map<string, Task>()
  /** Results whose task went away before the program collected them; the next wait for the same answers with them. */
  const unclaimed: Array<{ asked: string; result: ToolResult }> = []
  /** Rounds in flight, dropped tasks' included: only the program leaving stops them. */
  const running = new Set<AbortController>()
  let next = 0

  function status(taskId: string, task: Task) {
    return {
      taskId,
      createdAt: task.createdAt,
      lastUpdatedAt: task.updatedAt,
      ttlMs: null,
      pollIntervalMs: TASK_POLL_MS,
    }
  }

  function keep(asked: string, result: ToolResult): void {
    const waiting = [...tasks.values()].find((task) => task.asked === asked && !task.result)
    if (waiting) return finish(waiting, result)
    unclaimed.push({ asked, result })
    if (unclaimed.length > MAX_UNCOLLECTED) unclaimed.shift()
  }

  function forget(taskId: string): void {
    const task = tasks.get(taskId)
    if (!task) return
    task.dropped = true
    tasks.delete(taskId)
    if (task.result && !task.collected) keep(task.asked, task.result)
  }

  function finish(task: Task, result: ToolResult): void {
    task.result = result
    task.updatedAt = new Date().toISOString()
    const uncollected = [...tasks].filter(([, other]) => other.result && !other.collected)
    if (uncollected.length > MAX_UNCOLLECTED) forget(uncollected[0]![0])
  }

  async function wait(taskId: string, task: Task, args: Record<string, unknown>): Promise<void> {
    const { signal } = task.controller
    let since = args["since"]
    for (;;) {
      const started = Date.now()
      const result = await round(since === undefined ? args : { ...args, since }, signal)
      if (signal.aborted) return
      const data = result.structuredContent
      const count = data?.["count"]
      // Dropped, or finished meanwhile with what another round left.
      const done = task.dropped || task.result !== undefined
      if (result.isError || typeof count !== "number" || count > 0) {
        if (!done) return finish(task, result)
        if (!result.isError) keep(task.asked, result)
        return
      }
      if (done) return
      if (Date.now() - task.askedAt > ABANDONED_MS) return forget(taskId)
      if (typeof data?.["revision"] === "number") since = data["revision"]
      const left = MIN_ROUND_MS - (Date.now() - started)
      if (left > 0) await new Promise<void>((resolve) => setTimeout(() => resolve(), left))
      if (signal.aborted || task.dropped || task.result) return
    }
  }

  return {
    /** Start a wait; the answer the program gets in place of the tool's result. */
    start(args: Record<string, unknown>) {
      const waiting = [...tasks].filter(([, task]) => !task.result)
      if (waiting.length >= MAX_WAITING) forget(waiting[0]![0])
      const at = new Date().toISOString()
      const taskId = `wait-${Date.now().toString(36)}-${(next++).toString(36)}`
      const asked = askedFor(args)
      const task: Task = { createdAt: at, updatedAt: at, askedAt: Date.now(), controller: new AbortController(), asked }
      tasks.set(taskId, task)
      const index = unclaimed.findIndex((left) => left.asked === asked)
      if (index >= 0) finish(task, unclaimed.splice(index, 1)[0]!.result)
      else {
        running.add(task.controller)
        void wait(taskId, task, args)
          .catch(() => forget(taskId))
          .finally(() => running.delete(task.controller))
      }
      return { resultType: "task" as const, status: "working" as const, ...status(taskId, task) }
    },

    /** tasks/get: still working, or completed with the wait's result. */
    get(taskId: string) {
      const task = tasks.get(taskId)
      if (!task) throw new UnknownTaskError()
      task.askedAt = Date.now()
      if (!task.result) return { status: "working" as const, ...status(taskId, task) }
      if (!task.collected) {
        task.collected = true
        background(setTimeout(() => forget(taskId), COLLECTED_KEPT_MS))
      }
      return { status: "completed" as const, ...status(taskId, task), result: task.result }
    },

    /** tasks/cancel: stop waiting. A result not yet collected goes to the next wait for the same. */
    cancel(taskId: string): void {
      forget(taskId)
    },

    /** The program has gone: stop every round. */
    close(): void {
      for (const controller of running) controller.abort()
      running.clear()
      tasks.clear()
    },
  }
}
