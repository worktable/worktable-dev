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

import type { ThreadLocation } from "@worktable/types"
import {
  acquirePendingHolds,
  isPendingHeldByOther,
  pendingFor,
  pendingMarks,
  pendingRevision,
  releasePendingHoldsByNonce,
  releasePendingHoldsForItems,
  announcePendingReleased,
  flushPendingMarks,
  markPendingItemsReleased,
  type PendingEntry,
} from "./pending-list.ts"
import {
  ensureSessionLapseTimer,
  onSessionTurnsEnded,
  reconcileCommentDeliveries,
  releaseSessionTurns,
  sessionItemsHeldElsewhere,
  takeSessionTurns,
  type SessionTurnRef,
} from "./thread-delivery-store.ts"

/**
 * Which items a wait holds as turns (preview): a thread request only for a
 * credential that may take part in threads, a comment only for one that may
 * answer comments. A credential that may only read holds nothing a runtime
 * would wait behind.
 */
export interface TurnKinds {
  threads: boolean
  comments: boolean
  /**
   * Whether the credential may answer where an item lives, as a runtime's
   * claim checks: one it can only read there holds no turn.
   */
  answerable?: (location: ThreadLocation) => boolean
}

/** The turn an item is held by for a wait of these kinds, when it is. */
function turnRefFor(
  entry: PendingEntry,
  kinds: TurnKinds | undefined
): SessionTurnRef | null {
  const ref = turnRef(entry)
  if (!ref || !kinds) return null
  if (!("requestId" in ref ? kinds.comments : kinds.threads)) return null
  const source = entry.source
  const location: ThreadLocation | undefined =
    source.kind === "threadRequest"
      ? source.location
      : source.kind === "comment"
        ? { kind: "space", spaceId: source.spaceId }
        : undefined
  return location && kinds.answerable && !kinds.answerable(location) ? null : ref
}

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
  turns: TurnKinds | undefined
): Promise<Set<string>> {
  // A conversation's turn, held by a runtime or another session, is skipped
  // by every wait: a released one too, which takes no turns itself.
  const refs = entries.flatMap((entry) => turnRef(entry) ?? [])
  const elsewhere = refs.length
    ? await sessionItemsHeldElsewhere(participantId, refs, holdId)
    : new Set<string>()
  // A wait with a hold of its own skips what another wait holds in the
  // pending list: replies, and on the released surface every item.
  if (holdId)
    for (const entry of entries)
      if (
        !turnRefFor(entry, turns) &&
        isPendingHeldByOther(entry.itemId, holdId)
      )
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
     * Which items take their conversation's turn (preview). Unset, every
     * item is held by the pending list alone, as before turns.
     */
    turns?: TurnKinds
  }
): Promise<{
  revisions: Map<string, number>
  newlyHeld: string[]
  remaining: number
  /** Items reached but waiting out a retry delay, to read again later. */
  later: string[]
}> {
  const ref = (entry: PendingEntry) => turnRefFor(entry, holder.turns)
  // A comment sent to a session has a turn once the store knows it. A thread
  // request's was queued when it was asked.
  if (ordered.some((entry) => ref(entry) && entry.source.kind === "comment"))
    await reconcileCommentTurns(participantId)
  // Oldest first, until `limit` are held: an item that can't be taken, such
  // as one already marked for a person, never stands in for one behind it.
  const heldIds = new Set<string>()
  const newlyHeld: string[] = []
  const later: string[] = []
  // What this wait took, so a failure part way gives it all back: holds
  // that were there before it are left as they were.
  const tookTurns: SessionTurnRef[] = []
  let next = 0
  try {
    while (heldIds.size < holder.limit && next < ordered.length) {
      const chosen = ordered.slice(next, next + holder.limit - heldIds.size)
      next += chosen.length
      const refs = chosen.flatMap((entry) => ref(entry) ?? [])
      const turns = await takeSessionTurns(participantId, refs, holder)
      later.push(...turns.later)
      tookTurns.push(...refs.filter((one) => turns.newlyHeld.includes(one.key)))
      // Whatever has no turn of its own is held by the pending list: replies,
      // and a request the store lost track of.
      const pendingHeld = (entry: PendingEntry) =>
        !ref(entry) || turns.untracked.has(entry.itemId)
      const replies = acquirePendingHolds(
        chosen.flatMap((entry) => (pendingHeld(entry) ? [entry.itemId] : [])),
        holder.holdId,
        {
          ...(holder.durationMs !== undefined ? { durationMs: holder.durationMs } : {}),
          ...(holder.nonce !== undefined ? { nonce: holder.nonce } : {}),
        }
      )
      for (const entry of chosen)
        if (
          pendingHeld(entry)
            ? replies.claimedRevisions.has(entry.itemId)
            : turns.held.has(entry.itemId)
        )
          heldIds.add(entry.itemId)
      newlyHeld.push(...turns.newlyHeld, ...replies.newlyAcquired)
    }
  } catch (error) {
    if (tookTurns.length)
      await releaseSessionTurns(participantId, {
        holdId: holder.holdId,
        refs: tookTurns,
      }).catch(() => undefined)
    releasePendingHoldsForItems(
      newlyHeld.filter((itemId) => !tookTurns.some((one) => one.key === itemId)),
      holder.holdId
    )
    throw error
  }
  const remaining = ordered.length - next
  // Revisions as they are now: settling a lapsed turn offers it again.
  const live = new Map(
    (await pendingFor(participantId)).map((entry) => [entry.itemId, entry.revision])
  )
  const revisions = new Map<string, number>()
  for (const entry of ordered)
    if (heldIds.has(entry.itemId))
      revisions.set(entry.itemId, live.get(entry.itemId) ?? entry.revision)
  return { revisions, newlyHeld, remaining, later }
}

/** Give back what one wait newly held, as when its request was aborted. */
export async function releaseForWait(
  participantId: string,
  itemIds: readonly string[],
  holdId: string
): Promise<void> {
  if (!itemIds.length) return
  // Each gives back only what this wait holds, so asking both is safe
  // whichever way an item was held. By item in the store, so a turn whose
  // thread has since left the pending list, as an archived one does, comes
  // back too.
  try {
    await releaseSessionTurns(participantId, { holdId, itemIds })
  } finally {
    // Reply holds come back even if the store couldn't be read.
    releasePendingHoldsForItems(itemIds, holdId)
  }
}

/**
 * The comments open for this agent, as turns the store can hold: new ones
 * are added, closed ones retired. From the pending list alone, with no scan
 * of the workspace's threads.
 */
export async function reconcileCommentTurns(participantId: string): Promise<void> {
  // The revision first: anything the list sees after it is newer.
  const seenRevision = await pendingRevision(participantId)
  await reconcileCommentDeliveries(
    participantId,
    (await pendingFor(participantId)).flatMap((entry) =>
      entry.source.kind === "comment"
        ? [
            {
              spaceId: entry.source.spaceId,
              annotationId: entry.source.annotationId,
              requestId: entry.source.requestId,
              page: entry.source.documentId ?? entry.source.path,
              authorId: entry.source.from.id,
              createdAt: entry.createdAt,
              pendingRevision: entry.revision,
            },
          ]
        : []
    ),
    seenRevision
  )
}

/** A wait polls: the server's timer for session leases is set. */
export function noteWaitPoll(): Promise<void> {
  return ensureSessionLapseTimer()
}

/** A wait task was cancelled: give back everything it took. */
export async function releaseWaitTask(
  participantId: string,
  nonce: string
): Promise<void> {
  await releaseSessionTurns(participantId, { nonce })
  releasePendingHoldsByNonce(participantId, nonce)
}

// A turn that ends without an answer is offered to a wait again, saved
// before the store's write that ends the turn holds.
onSessionTurnsEnded(async (ended) => {
  const itemIds = new Set(
    ended.flatMap((turn) => {
      if (!turn.waitsAgain) return []
      const itemId = turn.requestId
        ? `cmt:${turn.threadId}:${turn.requestId}`
        : `thr:${turn.threadId}:${turn.messageId}:${turn.identityId}`
      // What waited behind the turn comes back only if a wait skipped it;
      // one a session was shown and left is not told again.
      return turn.wasHeld || !pendingMarks(itemId)?.deliveredAt ? [itemId] : []
    })
  )
  const released = markPendingItemsReleased([...itemIds])
  if (!released.length) return
  await flushPendingMarks()
  return () => announcePendingReleased(released)
})
