// ============================================================
// Replies handed to agent runtimes
// ============================================================
//
// A runtime that claims with replies: true is given the replies to its
// agent's messages, one at a time, after anything that asks it for an
// answer. A reply asks nothing, so there is nothing to fail: the runtime
// runs a turn, and reports handled when the agent has seen it, whether or
// not it said anything. Replying in the thread or on the comment, or
// reacting to the reply, ends it on its own.
//
// The reply itself is the pending list's item; a claim only holds it for a
// while, so two runtimes of one agent don't both run a turn for it. Holds
// live in memory: after a restart the reply is simply handed out again, so a
// lost turn never loses the reply.

import { nanoid } from "nanoid"
import type { ThreadLocation } from "@worktable/types"
import {
  pendingFor,
  settlePendingReplies,
  type PendingCommentReplySource,
  type PendingEntry,
  type PendingThreadReplySource,
} from "./pending-list.ts"
import { ThreadDeliveryError } from "./thread-delivery-store.ts"

/** How long a claim holds a reply before another claim may take it. */
const HOLD_MS = 60_000

const LEASE_PREFIX = "lease_rpl_"

interface Hold {
  itemId: string
  participantId: string
  messageId: string
  leaseId: string
  expiresAt: number
}

const holdsByItem = new Map<string, Hold>()
const holdsByLease = new Map<string, Hold>()

/**
 * Agents whose runtime has claimed replies since this server started: only
 * these are rung for them. A runtime that hasn't claimed since a restart is
 * rung again once it next claims.
 */
const takers = new Set<string>()

const claimListeners = new Set<(participantId: string) => void>()

/** Hear a runtime claim a reply: its routine is working, for wake bookkeeping. */
export function onReplyClaimed(listener: (participantId: string) => void): () => void {
  claimListeners.add(listener)
  return () => claimListeners.delete(listener)
}

/**
 * When the soonest live hold on this agent's replies runs out, if any is
 * held. Holds already run out are let go here: nothing else may report them.
 */
export function nextReplyHoldExpiry(participantId: string): number | undefined {
  const now = Date.now()
  let soonest: number | undefined
  for (const hold of [...holdsByItem.values()]) {
    if (hold.participantId !== participantId) continue
    if (hold.expiresAt <= now) {
      release(hold)
      continue
    }
    if (soonest === undefined || hold.expiresAt < soonest) soonest = hold.expiresAt
  }
  return soonest
}

/** Whether this lease still holds this reply for this agent. */
export function holdsReply(
  participantId: string,
  messageId: string,
  leaseId: string | undefined
): boolean {
  if (!leaseId || !isReplyLease(leaseId)) return false
  const hold = holdsByLease.get(leaseId)
  return (
    hold !== undefined &&
    hold.participantId === participantId &&
    hold.messageId === messageId &&
    hold.expiresAt > Date.now()
  )
}

export function takesReplies(participantId: string): boolean {
  return takers.has(participantId)
}

/**
 * How many replies wait on an agent that no claim holds, among those
 * `reaches` lets it act on: what a wake would bring a runtime to claim.
 */
export async function waitingReplies(
  participantId: string,
  reaches: (location: ThreadLocation) => boolean,
  /** Whether its runtime claims comments, which comment replies come with. */
  comments: boolean
): Promise<number> {
  const now = Date.now()
  return (await pendingFor(participantId)).filter((entry) => {
    if (!isReply(entry)) return false
    if (entry.source.kind === "commentReply" && !comments) return false
    const held = holdsByItem.get(entry.itemId)
    if (held && held.expiresAt > now) return false
    const location: ThreadLocation =
      entry.source.kind === "threadReply"
        ? entry.source.location
        : { kind: "space", spaceId: entry.source.spaceId }
    return reaches(location)
  }).length
}

/** A reply handed to a runtime, with the lease its reports name. */
export interface ClaimedReply {
  kind: "reply"
  /** The reply. */
  messageId: string
  leaseId: string
  leaseExpiresAt: string
  /** Where it is: a thread message, or a reply on a comment. */
  on: "thread" | "comment"
  location?: ThreadLocation
  spaceId?: string | null
  threadId?: string
  threadTitle?: string
  annotationId?: string
  path?: string
  /** The agent's message it answers. */
  answers: string
  from: PendingEntry["source"]["from"]
  excerpt: string
  createdAt: string
}

/** A reply with what a runtime needs to run a turn for it. */
export type ClaimedReplyWithContext = ClaimedReply & {
  /** Who connected the agent, and the reply's author when an agent. */
  connectedBy: unknown
} & (
    | {
        /** The agent's identity that wrote the answered message. */
        identityId: string
        thread: unknown
        message: unknown
      }
    | {
        comment: {
          annotationId: string
          body: string
          from: { id: string; kind: "human" | "agent"; name: string; connectedBy?: unknown }
        }
      }
  )

export function isReplyLease(leaseId: string): boolean {
  return leaseId.startsWith(LEASE_PREFIX)
}

function isReply(
  entry: PendingEntry
): entry is PendingEntry & {
  source: PendingThreadReplySource | PendingCommentReplySource
} {
  return entry.source.kind === "threadReply" || entry.source.kind === "commentReply"
}

function release(hold: Hold): void {
  holdsByItem.delete(hold.itemId)
  holdsByLease.delete(hold.leaseId)
}

/**
 * The oldest reply waiting on this agent that no claim holds, held now for
 * this claim; null when none waits. `deliverable` keeps back replies the
 * agent can't act on now, as thread claims do.
 */
export async function claimReply(
  participantId: string,
  deliverable: (entry: PendingEntry) => boolean
): Promise<ClaimedReply | null> {
  takers.add(participantId)
  const now = Date.now()
  const waiting = (await pendingFor(participantId))
    .filter(isReply)
    .filter(deliverable)
    .sort((a, b) => a.revision - b.revision)
  for (const entry of waiting) {
    const held = holdsByItem.get(entry.itemId)
    if (held && held.expiresAt > now) continue
    if (held) release(held)
    const hold: Hold = {
      itemId: entry.itemId,
      participantId,
      messageId: entry.source.messageId,
      leaseId: `${LEASE_PREFIX}${nanoid(16)}`,
      expiresAt: now + HOLD_MS,
    }
    holdsByItem.set(hold.itemId, hold)
    holdsByLease.set(hold.leaseId, hold)
    for (const listener of claimListeners) {
      try {
        listener(participantId)
      } catch {
        // Bookkeeping never fails a claim.
      }
    }
    const source = entry.source
    return {
      kind: "reply",
      messageId: source.messageId,
      leaseId: hold.leaseId,
      leaseExpiresAt: new Date(hold.expiresAt).toISOString(),
      answers: source.answers,
      from: source.from,
      excerpt: source.excerpt,
      createdAt: source.createdAt,
      ...(source.kind === "threadReply"
        ? {
            on: "thread" as const,
            location: source.location,
            spaceId:
              source.location.kind === "space" ? source.location.spaceId : null,
            threadId: source.threadId,
            threadTitle: source.threadTitle,
          }
        : {
            on: "comment" as const,
            spaceId: source.spaceId,
            annotationId: source.annotationId,
            path: source.path,
          }),
    }
  }
  return null
}

function requireHold(participantId: string, messageId: string, leaseId: string): Hold {
  const hold = holdsByLease.get(leaseId)
  if (
    !hold ||
    hold.participantId !== participantId ||
    hold.messageId !== messageId ||
    hold.expiresAt <= Date.now()
  ) {
    throw new ThreadDeliveryError(
      "LEASE_LOST",
      "This reply is no longer held by this claim; claim again."
    )
  }
  return hold
}

/**
 * A runtime's report on a reply it holds. accepted and progress keep the
 * hold; handled ends the reply; failed lets it go to be claimed again, or,
 * when not retryable, ends it.
 */
export function reportReply(
  participantId: string,
  input: {
    messageId: string
    leaseId: string
    status: "accepted" | "progress" | "handled" | "failed"
    retryable?: boolean
  }
): { messageId: string; status: "held" | "handled" | "released" } {
  const hold = requireHold(participantId, input.messageId, input.leaseId)
  if (input.status === "accepted" || input.status === "progress") {
    hold.expiresAt = Date.now() + HOLD_MS
    return { messageId: hold.messageId, status: "held" }
  }
  release(hold)
  if (input.status === "failed" && input.retryable !== false) {
    return { messageId: hold.messageId, status: "released" }
  }
  settlePendingReplies([hold.itemId])
  return { messageId: hold.messageId, status: "handled" }
}
