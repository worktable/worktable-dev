// ============================================================
// Who a comment is waiting on
// ============================================================
//
// A comment can be sent to people and agents. Each recipient has a request:
// open until they reply, then replied. When someone else replies after that,
// the recipient is asked again with a new request, so the conversation on the
// comment keeps reaching them. Agents never ask again by replying, which keeps
// two agents from answering each other without end.

import { createHash } from "node:crypto"
import { nanoid } from "nanoid"
import {
  annotationSentTo,
  type Annotation,
  type AnnotationMessage,
  type AnnotationRecipient,
  type AnnotationRequest,
} from "@worktable/types"

/** Whoever is replying, as a Threads participant. */
export interface CommentReplier {
  participantId: string
  kind: "human" | "agent" | "system"
}

/**
 * Whether a comment was sent to a participant: addressed to them, or sent to
 * them in a batch.
 */
export function commentSentTo(
  annotation: Pick<Annotation, "requests" | "metadata">,
  participantId: string
): boolean {
  return (
    (annotation.requests ?? []).some(
      (request) => request.to.id === participantId
    ) || annotationSentTo(annotation)?.to.id === participantId
  )
}

/** A short hash of the words that asked, to tell later edits apart. */
export function askingTextHash(text: string): string {
  return createHash("sha256").update(text).digest("base64url").slice(0, 16)
}

/** What asked: one of the comment's replies, and whether a person wrote it in the app. */
export interface AskedBy {
  /** The reply that asked; absent when the comment itself did. */
  requestedIn?: string
  /** The asking text, when a person wrote it in the app. */
  personText?: string
}

/**
 * Requests for each recipient that has no open one yet.
 */
export function addRequests(
  requests: readonly AnnotationRequest[],
  to: readonly AnnotationRecipient[],
  now: string,
  asked: AskedBy = {}
): AnnotationRequest[] {
  const next = [...requests]
  for (const recipient of to) {
    const waiting = next.some(
      (existing) => existing.to.id === recipient.id && existing.status === "open"
    )
    if (!waiting) {
      next.push({
        id: `req_${nanoid(12)}`,
        to: recipient,
        status: "open",
        createdAt: now,
        ...(asked.requestedIn ? { requestedIn: asked.requestedIn } : {}),
        ...(asked.personText !== undefined
          ? { textHash: askingTextHash(asked.personText) }
          : {}),
      })
    }
  }
  return next
}

/**
 * Requests after a reply. The replier's own open requests are replied. A
 * person's reply asks again everyone who has replied before; an agent's reply
 * asks nobody again by itself. Recipients a reply names are asked either way.
 */
export function requestsAfterReply(
  requests: readonly AnnotationRequest[],
  replier: CommentReplier | undefined,
  replyId: string,
  now: string,
  to: readonly AnnotationRecipient[] = [],
  /** The reply's text, when a person wrote it in the app. */
  personText?: string
): AnnotationRequest[] {
  const closed = requests.map((existing) =>
    replier &&
    existing.status === "open" &&
    existing.to.id === replier.participantId
      ? { ...existing, status: "replied" as const, closedAt: now, replyId }
      : existing
  )
  const named = to.filter((recipient) => recipient.id !== replier?.participantId)
  if (replier?.kind !== "human")
    return addRequests(closed, named, now, { requestedIn: replyId, personText })
  const latest = new Map<string, AnnotationRequest>()
  for (const existing of closed) latest.set(existing.to.id, existing)
  const again = [...latest.values()]
    .filter(
      (existing) =>
        existing.status === "replied" &&
        existing.to.id !== replier.participantId
    )
    .map((existing) => existing.to)
  return addRequests(closed, [...again, ...named], now, {
    requestedIn: replyId,
    personText,
  })
}

/**
 * Requests after a recipient lets theirs go without replying: they stop
 * waiting on that recipient and wait on everyone else as before.
 */
export function requestsAfterDone(
  requests: readonly AnnotationRequest[],
  participantId: string,
  now: string
): AnnotationRequest[] {
  return requests.map((existing) =>
    existing.status === "open" && existing.to.id === participantId
      ? { ...existing, status: "withdrawn" as const, closedAt: now }
      : existing
  )
}

/**
 * Whether the pending list indexes a comment: an open one that asks someone,
 * or any with a reply that tells the author of what it answers.
 */
export function commentWaitsOnSomeone(
  annotation: Pick<Annotation, "status" | "requests" | "thread">
): boolean {
  return (
    (annotation.status !== "resolved" &&
      (annotation.requests ?? []).some((request) => request.status === "open")) ||
    annotation.thread.some((message) => message.answers !== undefined)
  )
}

/**
 * Whom a new reply on a comment answers, so they are told of it: the message
 * the writer saw, else the newest earlier message from someone else, the
 * comment itself counting as the first. Nobody is told of their own message,
 * and a reply that asks that author already tells them nothing more.
 * `participantOf` names each earlier message's writer as a participant.
 */
export async function commentReplyAnswers(
  annotation: Pick<Annotation, "id" | "author" | "thread">,
  replierId: string,
  asked: readonly AnnotationRequest[],
  participantOf: (message: {
    author: Annotation["author"]
    by?: string
  }) => Promise<AnnotationRecipient | null>,
  answering?: string
): Promise<AnnotationMessage["answers"]> {
  const messages = [
    { id: annotation.id, author: annotation.author, by: undefined as string | undefined },
    ...annotation.thread.map((message) => ({
      id: message.id,
      author: message.author,
      by: message.by,
    })),
  ]
  const seen = answering
    ? messages.find((message) => message.id === answering)
    : undefined
  for (const message of seen ? [seen] : [...messages].reverse()) {
    if (message.author.type === "system") continue
    const writer = await participantOf(message)
    if (!writer) continue
    if (writer.id === replierId) {
      if (seen) return undefined
      continue
    }
    const asks = asked.some(
      (request) => request.status === "open" && request.to.id === writer.id
    )
    return asks ? undefined : { messageId: message.id, to: writer }
  }
  return undefined
}
