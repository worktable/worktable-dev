// ============================================================
// Waiting for what's addressed to an agent
// ============================================================
//
// An agent that asks to wait gets the pending read's answer once something
// new arrives in its scope. Clients that support MCP tasks wait in the
// background (mcp/modern.ts); others hold one call for a bounded time, as a
// thread wait does. Either way the answer is the pending read in notices mode,
// so a wait shows and marks exactly what that read would.
//
// A wait that continues (with since) selects by revision only, never by what
// was already shown. Marking is what completes a wait, so a wait that skipped
// shown items would lose them if its answer were lost on the way: asked again,
// it would find nothing. A wait that starts (without since) first returns
// what the agent hasn't been shown, so nothing sent before it began is missed.

import { randomBytes } from "node:crypto"
import { resolveParticipant } from "./participant-store.ts"
import { onPendingChange } from "./pending-list.ts"
import { releaseForWait, type TurnKinds } from "./session-turns.ts"
import {
  readPending,
  type PendingReadInput,
  type PendingReadResult,
} from "./pending-read.ts"
import type { TokenIdentity } from "./token-store.ts"

/** The longest one held call waits, the same as a thread wait. */
export const PENDING_WAIT_SECONDS = 25

/**
 * How long after its last check an agent still counts as waiting: longer than
 * a held call, and than a task's poll interval, with room for the call after.
 */
const WAITING_FOR_MS = 35_000

const waitingAt = new Map<string, number>()
const waitingListeners = new Set<() => void>()
let waitingTimer: ReturnType<typeof setTimeout> | undefined

/** That an agent is waiting for what's sent to it now. Kept in memory only. */
export function noteWaiting(participantId: string): void {
  const started = !isWaiting(participantId)
  waitingAt.set(participantId, Date.now())
  if (started) for (const listener of waitingListeners) listener()
  scheduleWaitingExpiry()
}

/** Whether an agent has waited, or polled its wait, within the last moments. */
export function isWaiting(participantId: string): boolean {
  const at = waitingAt.get(participantId)
  return at !== undefined && Date.now() - at < WAITING_FOR_MS
}

/** Called when an agent starts or stops waiting. */
export function onWaitingChange(listener: () => void): () => void {
  waitingListeners.add(listener)
  return () => waitingListeners.delete(listener)
}

function scheduleWaitingExpiry(): void {
  if (waitingTimer) clearTimeout(waitingTimer)
  waitingTimer = undefined
  if (!waitingAt.size) return
  const next = Math.min(...waitingAt.values()) + WAITING_FOR_MS
  waitingTimer = setTimeout(
    () => {
      waitingTimer = undefined
      let stopped = false
      for (const [id, at] of waitingAt)
        if (Date.now() - at >= WAITING_FOR_MS) {
          waitingAt.delete(id)
          stopped = true
        }
      if (stopped) for (const listener of waitingListeners) listener()
      scheduleWaitingExpiry()
    },
    Math.max(next - Date.now(), 0)
  )
  waitingTimer.unref?.()
}

type Reader = Pick<TokenIdentity, "agent" | "principal" | "scopes"> &
  Partial<TokenIdentity>

/**
 * The revision a wait reads after. Without one, what arrives from now on. A
 * revision the list never gave (state lost, or from elsewhere) reads from the
 * start: every open item in scope, shown or not, beats one missed.
 */
export function waitSince(since: number | undefined, revision: number): number {
  if (since === undefined) return revision
  return since > revision ? 0 : since
}

/** Fresh identity for one wait so its holds belong to it alone. */
export function newPendingHoldId(): string {
  return randomBytes(9).toString("base64url")
}

/**
 * The pending read once something after `since` arrives in scope, or the
 * count (0) when nothing does within `seconds`.
 */
export async function waitForPending(
  reader: Reader,
  input: Pick<PendingReadInput, "scope" | "since" | "holdId">,
  options: {
    seconds?: number
    signal?: AbortSignal
    hold?: boolean
    /** Which held items take their conversation's turn (preview). */
    holdTurns?: TurnKinds
    holdDurationMs?: number
  } = {}
): Promise<PendingReadResult & { holdId: string }> {
  const { participant } = await resolveParticipant(reader)
  const useHold = options.hold !== false
  const suppliedHoldId = useHold ? input.holdId?.trim() || undefined : undefined
  const holdId = suppliedHoldId ?? newPendingHoldId()
  const activeHoldId = useHold ? holdId : undefined
  let changed = Promise.withResolvers<void>()
  const carry: Carry = { items: [] }
  const off = onPendingChange((change) => {
    const source = change.entry.source
    if (
      (change.type === "added" || change.type === "released") &&
      change.entry.recipient.participantId === participant.id &&
      // An agent's reply wakes nobody: it comes with what does.
      !(
        (source.kind === "threadReply" || source.kind === "commentReply") &&
        source.from.kind === "agent"
      )
    ) {
      // An item is given its new revision just before its holder lets go, so
      // this wait may have started after the one and before the other. Read it
      // again whatever its revision.
      if (change.type === "released")
        carry.items = [...new Set([...carry.items, change.entry.itemId])]
      changed.resolve()
    }
  })
  // Never past what the wait's reads left for a waking item.
  const cursor = (since: number) => Math.min(since, carry.floor ?? since)
  try {
    const currentRevision = (await readPending(reader, { mode: "count" })).revision
    const since = waitSince(input.since, currentRevision)
    if (options.signal?.aborted) {
      return { revision: since, count: 0, holdId }
    }
    if (input.since === undefined) {
      noteWaiting(participant.id)
      let newlyAcquired: string[] = []
      const unshown = await readyPending(reader, {
        scope: input.scope,
        since: 0,
        undelivered: true,
        includeReleased: true,
        holdId: activeHoldId,
        holdTurns: options.holdTurns,
        skipHeldTurns: true,
        holdDurationMs: options.holdDurationMs,
        signal: options.signal,
        onNewlyAcquired: (ids) => {
          newlyAcquired = ids
        },
      }, carry)
      if (options.signal?.aborted) {
        if (activeHoldId && newlyAcquired.length > 0) {
          await releaseForWait(participant.id, newlyAcquired, activeHoldId)
        }
        return { revision: cursor(since), count: 0, holdId }
      }
      if (unshown) return { ...unshown, holdId }
    }
    const seconds = Math.min(
      Math.max(options.seconds ?? PENDING_WAIT_SECONDS, 0),
      PENDING_WAIT_SECONDS
    )
    const deadline = Date.now() + seconds * 1000
    const ended = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, Math.max(deadline - Date.now(), 0))
      timer.unref?.()
      options.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(timer)
          resolve()
        },
        { once: true }
      )
    })
    while (true) {
      if (options.signal?.aborted) {
        return { revision: cursor(since), count: 0, holdId }
      }
      noteWaiting(participant.id)
      const waiting = changed.promise
      let newlyAcquired: string[] = []
      const ready = await readyPending(reader, {
        scope: input.scope,
        since,
        holdId: activeHoldId,
        holdTurns: options.holdTurns,
        skipHeldTurns: true,
        holdDurationMs: options.holdDurationMs,
        signal: options.signal,
        onNewlyAcquired: (ids) => {
          newlyAcquired = ids
        },
      }, carry)
      if (options.signal?.aborted) {
        if (activeHoldId && newlyAcquired.length > 0) {
          await releaseForWait(participant.id, newlyAcquired, activeHoldId)
        }
        return { revision: cursor(since), count: 0, holdId }
      }
      if (ready) return { ...ready, holdId }
      if (Date.now() >= deadline)
        return { revision: cursor(since), count: 0, holdId }
      await Promise.race([waiting, ended])
      changed = Promise.withResolvers<void>()
    }
  } finally {
    off()
  }
}

/**
 * The pending read in notices mode when something after `since` (and not yet
 * shown, with `undelivered`) waits in scope, else null. A read that returns nothing marks nothing.
 */
async function readyPending(
  reader: Reader,
  input: Pick<
    PendingReadInput,
    | "scope"
    | "undelivered"
    | "includeReleased"
    | "holdId"
    | "holdTurns"
    | "skipHeldTurns"
    | "holdDurationMs"
    | "signal"
    | "onNewlyAcquired"
  > & { since: number },
  carry: Carry
): Promise<PendingReadResult | null> {
  const result = await readPending(reader, {
    ...input,
    mode: "notices",
    quietAlone: true,
    carried: carry.items,
  })
  if (result.items?.length) return result
  // Left for what wakes the wait: read again then, and the cursor this wait
  // returns stays below them.
  if (result.quiet?.length) {
    carry.items = [...new Set([...carry.items, ...result.quiet])]
    carry.floor = Math.min(carry.floor ?? result.revision, result.revision)
  }
  return null
}

/**
 * What a wait reads again whatever its revision: agents' replies its reads
 * left alone, for what wakes it, and items given back while it waits.
 */
interface Carry {
  items: string[]
  floor?: number
}
