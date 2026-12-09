// ============================================================
// Turns that waiting sessions take (preview)
// ============================================================
//
// One agent, one conversation, one holder. A runtime claims a conversation's
// turn from the delivery store; a session waiting with worktable_pending
// takes the turn of each conversation its wait shows it, in the same store,
// so a runtime and the sessions of one agent never both take one ask.
//
// Requests in threads and comments are held this way. Replies have no turn
// of their own yet, so the pending list still holds them for one wait.

import {
  acquirePendingHolds,
  isPendingHeldByOther,
  pendingFor,
  releasePendingHoldsByNonce,
  releasePendingHoldsForItems,
  releasePendingItems,
  type PendingEntry,
} from "./pending-list.ts"
import {
  onSessionTurnsEnded,
  releaseSessionTurns,
  sessionItemsHeldElsewhere,
  takeSessionTurns,
  type SessionTurnRef,
} from "./thread-delivery-store.ts"

/** The turn an item belongs to, when it has one. */
export function turnRef(entry: PendingEntry): SessionTurnRef | null {
  const source = entry.source
  if (source.kind === "threadRequest")
    return {
      key: entry.itemId,
      location: source.location,
      threadId: source.threadId,
      messageId: source.messageId,
      ...(entry.recipient.identityId
        ? { identityId: entry.recipient.identityId }
        : {}),
    }
  if (source.kind === "comment")
    return { key: entry.itemId, requestId: source.requestId }
  return null
}

/** The items another holder has: a runtime or another session of this agent. */
export async function heldElsewhere(
  participantId: string,
  entries: readonly PendingEntry[],
  holdId: string | undefined,
  turns: boolean
): Promise<Set<string>> {
  const ref = (entry: PendingEntry) => (turns ? turnRef(entry) : null)
  const refs = entries.flatMap((entry) => ref(entry) ?? [])
  const elsewhere = refs.length
    ? await sessionItemsHeldElsewhere(participantId, refs, holdId)
    : new Set<string>()
  for (const entry of entries)
    if (!ref(entry) && isPendingHeldByOther(entry.itemId, holdId))
      elsewhere.add(entry.itemId)
  return elsewhere
}

/**
 * Hold these items, oldest first, for one wait: up to `limit` of them. A
 * request or comment takes its conversation's turn; a reply is held by the
 * pending list. Returns the items held (with their live revision), the ones
 * newly held, and how many were left over the limit.
 */
export async function holdForWait(
  participantId: string,
  ordered: readonly PendingEntry[],
  holder: {
    holdId: string
    nonce?: string
    durationMs?: number
    limit: number
    /**
     * Requests and comments take their conversation's turn (preview). Off,
     * every item is held by the pending list alone, as before turns.
     */
    turns: boolean
  }
): Promise<{
  revisions: Map<string, number>
  newlyHeld: string[]
  remaining: number
}> {
  const chosen = ordered.slice(0, holder.limit)
  const remaining = ordered.length - chosen.length
  const ref = (entry: PendingEntry) => (holder.turns ? turnRef(entry) : null)
  const refs = chosen.flatMap((entry) => ref(entry) ?? [])
  if (refs.length) {
    // Comments sent to a session have a turn once the store knows them.
    const { reconcileParticipantDeliveries } = await import(
      "./thread-service.ts"
    )
    await reconcileParticipantDeliveries(participantId, undefined, {
      comments: true,
    })
  }
  const turns = await takeSessionTurns(participantId, refs, holder)
  const replies = acquirePendingHolds(
    chosen.flatMap((entry) => (ref(entry) ? [] : [entry.itemId])),
    holder.holdId,
    {
      ...(holder.durationMs !== undefined ? { durationMs: holder.durationMs } : {}),
      ...(holder.nonce !== undefined ? { nonce: holder.nonce } : {}),
    }
  )
  // Revisions as they are now: settling a lapsed turn offers it again.
  const live = new Map(
    (await pendingFor(participantId)).map((entry) => [entry.itemId, entry.revision])
  )
  const revisions = new Map<string, number>()
  for (const entry of chosen) {
    const held = ref(entry)
      ? turns.held.has(entry.itemId)
      : replies.claimedRevisions.has(entry.itemId)
    if (held) revisions.set(entry.itemId, live.get(entry.itemId) ?? entry.revision)
  }
  return {
    revisions,
    newlyHeld: [...turns.newlyHeld, ...replies.newlyAcquired],
    remaining,
  }
}

/** Give back what one wait newly held, as when its request was aborted. */
export async function releaseForWait(
  participantId: string,
  itemIds: readonly string[],
  holdId: string
): Promise<void> {
  if (!itemIds.length) return
  const wanted = new Set(itemIds)
  const entries = (await pendingFor(participantId)).filter((entry) =>
    wanted.has(entry.itemId)
  )
  const refs = entries.flatMap((entry) => turnRef(entry) ?? [])
  if (refs.length) await releaseSessionTurns(participantId, { holdId, refs })
  releasePendingHoldsForItems(
    entries.flatMap((entry) => (turnRef(entry) ? [] : [entry.itemId])),
    holdId
  )
}

/** A wait task was cancelled: give back everything it took. */
export async function releaseWaitTask(
  participantId: string,
  nonce: string
): Promise<void> {
  await releaseSessionTurns(participantId, { nonce })
  releasePendingHoldsByNonce(participantId, nonce)
}

// A session's turn that ends without an answer is offered to a wait again.
onSessionTurnsEnded((ended) => {
  releasePendingItems(
    ended.flatMap((turn) =>
      !turn.waitsAgain
        ? []
        : turn.requestId
          ? [`cmt:${turn.threadId}:${turn.requestId}`]
          : [`thr:${turn.threadId}:${turn.messageId}:${turn.identityId}`]
    )
  )
})
