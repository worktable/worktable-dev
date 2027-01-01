// ============================================================
// The pending read: an agent asks what waits on it
// ============================================================
//
// Counts never mark anything, so a hook can ask without the model seeing the
// answer. Notices mark what they return as delivered, since the agent asked
// to see them. Opening an item marks it read (see markOpened).

import { resolveParticipant } from "./participant-store.ts"
import {
  clearPendingReleased,
  flushPendingMarks,
  markPendingDelivered,
  markPendingOnTopic,
  markPendingRead,
  pendingFor,
  pendingMarks,
  pendingRevision,
  settlePendingReplies,
  type PendingEntry,
} from "./pending-list.ts"
import {
  heldElsewhere,
  holdForWait,
  releaseForWait,
  type TurnKinds,
} from "./session-turns.ts"
import {
  retireSeenLines,
  settleLapsedSessionTurns,
} from "./thread-delivery-store.ts"
import {
  noticesFor,
  quietNotice,
  type NoticeTarget,
  type PendingNotice,
} from "./pending-notices.ts"
import type { TokenIdentity } from "./token-store.ts"
import { wsManager } from "./ws.ts"
import { threadLocationKey, type ThreadLocation } from "@worktable/types"

/** At most this many items in one read. */
export const PENDING_READ_LIMIT = 20

export interface PendingReadInput {
  /**
   * A wait: agents' replies alone don't make it ready. They ask nothing and
   * wake nobody, and come with whatever else wakes it (preview).
   */
  quietAlone?: boolean
  /**
   * Internal, for a wait: items an earlier quiet read of it left for what
   * wakes it, read again even at or below `since`. A quiet read then says
   * which items it left.
   */
  carried?: readonly string[]
  /** Only items in this Space, Doc or thread. */
  scope?: NoticeTarget
  /** Only items the list saw after this revision. */
  since?: number
  /** Only items not yet shown to this agent. */
  undelivered?: boolean
  /** "count" marks nothing; "notices" returns the items and marks them delivered. */
  mode?: "count" | "notices"
  /** Wait identity holding items returned by this read. */
  holdId?: string
  /**
   * The hold is a turn for requests and comments, shared with the agent's
   * runtimes (preview). Off, the pending list holds every item for the wait.
   */
  holdTurns?: TurnKinds
  /** Acquiring task nonce, so tasks/cancel only releases its own holds. */
  holdNonce?: string
  /** Internal override for hold duration; defaults to the delivery execution deadline. */
  holdDurationMs?: number
  /** Include items whose prior hold was released/expired even when `undelivered` is true. */
  includeReleased?: boolean
  /**
   * A wait: skip what another holder of this agent's has, a runtime or a
   * session holding its conversation's turn, even without a hold of its own.
   */
  skipHeldTurns?: boolean
  /** Abort signal: avoid acquiring holds or marking delivered once aborted. */
  signal?: AbortSignal
  /** Internal hook reporting item IDs newly claimed by this call (for abort rollback). */
  onNewlyAcquired?: (itemIds: string[]) => void
}

export interface PendingReadResult {
  revision: number
  count: number
  items?: PendingNotice[]
  more?: number
  holdId?: string
}

/** A quiet read also says which items it left for what wakes the wait. */
export interface QuietPendingReadResult extends PendingReadResult {
  quiet?: string[]
}

type Reader = Pick<TokenIdentity, "agent" | "principal" | "scopes"> &
  Partial<TokenIdentity>

function inScope(notice: PendingNotice, scope: NoticeTarget): boolean {
  if (scope.spaceId && notice.spaceId !== scope.spaceId) return false
  if (scope.docPath && notice.docPath !== scope.docPath) return false
  if (scope.threadId && notice.threadId !== scope.threadId) return false
  return true
}

/** Tell a Doc's open pages that one of its comments was seen. */
export function announceSeen(entries: readonly PendingEntry[]): void {
  for (const entry of entries) {
    if (entry.source.kind !== "comment") continue
    wsManager.broadcast(entry.source.spaceId, {
      type: "annotation_update",
      spaceId: entry.source.spaceId,
      data: { annotationId: entry.source.annotationId, event: "seen" },
    })
  }
}

const checkInListeners = new Set<(participantId: string) => void>()

/**
 * Hear an agent check what waits on it: a pending read, or notices shown on
 * another call. For wakes that wait for the woken agent to look.
 */
export function onCheckIn(
  listener: (participantId: string) => void
): () => void {
  checkInListeners.add(listener)
  return () => checkInListeners.delete(listener)
}

/** Call after marking what the agent was shown, so what's left is unshown. */
export function noteCheckIn(participantId: string): void {
  for (const listener of checkInListeners) {
    try {
      listener(participantId)
    } catch {
      // A wake's bookkeeping never fails the agent's read.
    }
  }
}

export async function readPending(
  reader: Reader,
  input: PendingReadInput = {}
): Promise<QuietPendingReadResult> {
  const { participant } = await resolveParticipant(reader)
  // A turn a session held that ran out is handed back (or marked) first, so
  // this read offers it as it now stands.
  if (input.holdId && input.holdTurns) await settleLapsedSessionTurns(participant.id)
  const revision = await pendingRevision(participant.id)
  // A revision the list never gave (state lost, or from elsewhere) reads as
  // "everything not yet shown": a notice too many beats one missed.
  const unknownSince = input.since !== undefined && input.since > revision
  const since = unknownSince ? 0 : (input.since ?? 0)
  const undelivered = input.undelivered === true || unknownSince
  const skipOtherHolds = Boolean(input.holdId)
  const candidates = (await pendingFor(participant.id)).filter((entry) => {
    if (entry.revision <= since && !input.carried?.includes(entry.itemId))
      return false
    if (undelivered) {
      const marks = pendingMarks(entry.itemId)
      if (marks?.deliveredAt && !(input.includeReleased && marks.releasedAt)) {
        return false
      }
    }
    return true
  })
  // A wait skips what another holder of this agent's has: a runtime, or
  // another session, holding its conversation's turn.
  const elsewhere =
    skipOtherHolds || input.skipHeldTurns
    ? await heldElsewhere(
        participant.id,
        candidates,
        input.holdId,
        input.holdTurns
      )
    : new Set<string>()
  const entries = candidates.filter((entry) => !elsewhere.has(entry.itemId))
  const scope = input.scope ?? {}
  const notices = (await noticesFor(entries, reader, scope)).filter((notice) =>
    inScope(notice, scope)
  )
  if (input.mode !== "notices") {
    noteCheckIn(participant.id)
    return { revision, count: notices.length }
  }
  if (input.signal?.aborted) {
    return { revision, count: 0, items: [] }
  }
  // Nothing it can take wakes it: agents' replies are left, not shown, and
  // the cursor stays below them and anything else left to take later, so
  // they come with what wakes the wait next, as anything a read leaves does.
  const notReady = (left: readonly PendingNotice[]): QuietPendingReadResult => {
    noteCheckIn(participant.id)
    const oldest = Math.min(...left.map((notice) => notice.revision))
    const result: QuietPendingReadResult = {
      revision: left.length ? Math.min(revision, oldest - 1) : revision,
      count: 0,
      items: [],
    }
    // A wait that carries what it was left asks which items those are.
    if (input.carried)
      result.quiet = left.filter(quietNotice).map((notice) => notice.itemId)
    return result
  }
  if (input.quietAlone && notices.every(quietNotice)) return notReady(notices)
  // Oldest first, so passing the returned revision as since reads the rest.
  const ordered = notices.slice().sort((a, b) => a.revision - b.revision)
  let items: PendingNotice[]
  let more: number
  // Items this read reached but couldn't take yet, which nothing else will
  // offer again: the cursor stays below them too.
  let later = new Set<string>()
  if (skipOtherHolds && input.holdId) {
    const byId = new Map(entries.map((entry) => [entry.itemId, entry]))
    const hold = (some: readonly PendingNotice[], limit: number) =>
      holdForWait(
        participant.id,
        some.flatMap((item) => byId.get(item.itemId) ?? []),
        {
          holdId: input.holdId!,
          limit,
          ...(input.holdTurns ? { turns: input.holdTurns } : {}),
          ...(input.holdDurationMs !== undefined
            ? { durationMs: input.holdDurationMs }
            : {}),
          ...(input.holdNonce !== undefined ? { nonce: input.holdNonce } : {}),
        }
      )
    // A wait is ready only on something it can take that isn't an agent's
    // reply, such as a request not marked failed: those replies are held
    // only once it is, and come with it.
    const quiet = input.quietAlone ? ordered.filter(quietNotice) : []
    const claimed = await hold(
      input.quietAlone ? ordered.filter((item) => !quietNotice(item)) : ordered,
      PENDING_READ_LIMIT
    )
    if (quiet.length && !input.signal?.aborted) {
      if (claimed.revisions.size === 0) {
        const laterIds = new Set(claimed.later)
        return notReady([
          ...quiet,
          ...ordered.filter((item) => laterIds.has(item.itemId)),
        ])
      }
      const alongside = await hold(
        quiet,
        Math.max(0, PENDING_READ_LIMIT - claimed.revisions.size)
      )
      for (const [itemId, at] of alongside.revisions)
        claimed.revisions.set(itemId, at)
      claimed.newlyHeld.push(...alongside.newlyHeld)
      claimed.later.push(...alongside.later)
      claimed.remaining += alongside.remaining
    }
    if (input.signal?.aborted) {
      await releaseForWait(participant.id, claimed.newlyHeld, input.holdId)
      return { revision, count: 0, items: [] }
    }
    input.onNewlyAcquired?.(claimed.newlyHeld)
    later = new Set(claimed.later)
    items = ordered
      .flatMap((item) => {
        const liveRevision = claimed.revisions.get(item.itemId)
        return liveRevision === undefined
          ? []
          : [
              liveRevision === item.revision
                ? item
                : { ...item, revision: liveRevision },
            ]
      })
      .sort((a, b) => a.revision - b.revision)
    more = claimed.remaining
  } else {
    items = ordered.slice(0, PENDING_READ_LIMIT)
    more = ordered.length - items.length
  }
  if (items.length === 0) {
    noteCheckIn(participant.id)
    return { revision, count: 0, items: [] }
  }
  // Told in full here, so a call on their Doc reminds in a line.
  const itemIds = items.map((item) => item.itemId)
  markPendingOnTopic(itemIds)
  announceSeen(markPendingDelivered(itemIds))
  clearPendingReleased(itemIds)
  noteCheckIn(participant.id)
  const lastRevision = items.at(-1)!.revision
  // With items left for the next read, the cursor stays below the oldest of
  // them: one this read never reached, or one it reached but couldn't take
  // yet. Even if an item it returned got a newer revision while it was read,
  // reading on never skips one it left. An item it can't take at all, held
  // elsewhere or failed, doesn't hold the cursor back.
  const leftover = new Set(
    ordered.slice(ordered.length - more).map((item) => item.itemId)
  )
  const left = ordered.find(
    (item) => leftover.has(item.itemId) || later.has(item.itemId)
  )
  return {
    revision: left
      ? Math.min(lastRevision, left.revision - 1)
      : Math.max(revision, lastRevision),
    count: items.length + more,
    items,
    ...(more > 0 ? { more } : {}),
  }
}

/**
 * The agent opened a comment or a thread message: its items there are read.
 * Never throws; reading must not fail because of a mark.
 */
export async function markOpened(
  reader: Reader,
  opened:
    | { kind: "comment"; annotationId: string }
    | { kind: "thread"; threadId: string; messageIds: readonly string[] },
  /** Whether what was opened showed its messages, so replies there are seen. */
  { shownMessages = true }: { shownMessages?: boolean } = {}
): Promise<void> {
  try {
    const { participant } = await resolveParticipant(reader)
    const mine = await pendingFor(participant.id)
    // A reply only asked to be seen: reading it ends it, and no turn brings
    // it again. A request waits on.
    if (shownMessages) {
      const settled = settlePendingReplies(repliesOpened(mine, opened))
      if (settled.length) {
        // The mark is what a claim checks, so it is saved before the copies
        // go, and a restart between them can't bring a read reply back.
        await flushPendingMarks().catch(() => undefined)
        await retireLinesOf(participant.id, settled)
      }
    }
    const itemIds = mine.flatMap((entry) => {
      const source = entry.source
      if (opened.kind === "comment") {
        return source.kind === "comment" &&
          source.annotationId === opened.annotationId
          ? [entry.itemId]
          : []
      }
      return source.kind === "threadRequest" &&
        source.threadId === opened.threadId &&
        opened.messageIds.includes(source.messageId)
        ? [entry.itemId]
        : []
    })
    announceSeen(markPendingRead(itemIds))
  } catch {
    // Marks are telemetry for people; the read itself already succeeded.
  }
}

/**
 * Thread lines an agent has seen, by reading them or writing after them:
 * their copies no turn has taken yet are let go.
 */
export async function retireLinesOf(
  participantId: string,
  entries: readonly PendingEntry[]
): Promise<void> {
  const byThread = new Map<
    string,
    { location: ThreadLocation; threadId: string; messageIds: string[] }
  >()
  for (const { source } of entries) {
    if (source.kind !== "threadReply" && source.kind !== "threadRoom") continue
    const key = `${threadLocationKey(source.location)}\0${source.threadId}`
    const group = byThread.get(key) ?? {
      location: source.location,
      threadId: source.threadId,
      messageIds: [],
    }
    group.messageIds.push(source.messageId)
    byThread.set(key, group)
  }
  for (const group of byThread.values())
    await retireSeenLines({ participantId, ...group })
}

/** What among these items only tells its recipient, and an opened comment or page shows. */
export function repliesOpened(
  entries: readonly PendingEntry[],
  opened:
    | { kind: "comment"; annotationId: string }
    | { kind: "thread"; threadId: string; messageIds: readonly string[] }
): string[] {
  return entries.flatMap(({ itemId, forAgent, source }) => {
    if (!forAgent && (source.kind === "comment" || source.kind === "threadRequest"))
      return []
    const shown =
      "annotationId" in source
        ? opened.kind === "comment" &&
          source.annotationId === opened.annotationId
        : opened.kind === "thread" &&
          source.threadId === opened.threadId &&
          opened.messageIds.includes(source.messageId)
    return shown ? [itemId] : []
  })
}

/**
 * A person read a thread page or a comment in the app: the replies it showed
 * them are seen. Never throws.
 */
export async function settleRepliesSeen(
  reader: Reader,
  opened: Parameters<typeof repliesOpened>[1]
): Promise<void> {
  try {
    const { participant } = await resolveParticipant(reader)
    settlePendingReplies(repliesOpened(await pendingFor(participant.id), opened))
  } catch {
    // Seeing a reply must never fail the read that showed it.
  }
}
