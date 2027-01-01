// ============================================================
// Who a comment can be sent to
// ============================================================
//
// A comment goes to the same people and agents a Thread in its Space can
// address, named by participant ID or by name. Agents among them reply in the
// Doc; the request each one gets is recorded on the comment.

import type { AnnotationRecipient, Reactor } from "@worktable/types"
import { resolveParticipant } from "./participant-store.ts"
import {
  commentWriterParticipant,
  listThreadParticipants,
  othersOnSharedSpace,
} from "./thread-service.ts"
import { hasScope, type TokenIdentity } from "./token-store.ts"
import {
  commentReplyAnswers,
  commentSentTo,
  type CommentReplier,
} from "./annotation-requests.ts"
import { readAnnotation } from "./annotation-store.ts"

/** At most this many recipients on one comment or reply. */
export const MAX_COMMENT_RECIPIENTS = 10

export class CommentRecipientError extends Error {
  readonly code = "COMMENT_RECIPIENT"
}

export class CommentReplyRefusedError extends Error {
  readonly code = "NOT_SENT_TO_YOU"
  constructor() {
    super("This agent can reply only to comments sent to it.")
  }
}

/**
 * Refuse a reply the caller may not make. A caller who may change comments
 * replies to any; one who may only reply (Read and Reply), only to a comment
 * sent to them.
 */
export async function assertMayReply(
  identity: Pick<TokenIdentity, "scopes">,
  spaceId: string,
  annotationId: string,
  replier: CommentReplier
): Promise<void> {
  if (hasScope(identity.scopes, "annotations:write")) return
  const annotation = await readAnnotation(spaceId, annotationId)
  if (!commentSentTo(annotation, replier.participantId))
    throw new CommentReplyRefusedError()
}

/**
 * Whom a reply in a shared Space is for when it names nobody: the person it
 * answers, unless the writer is their own agent.
 */
export async function personAnswered(
  spaceId: string,
  annotationId: string,
  replier: CommentReplier,
  answering?: string
): Promise<AnnotationRecipient[]> {
  const others = await othersOnSharedSpace(spaceId, replier.participantId)
  if (!others) return []
  const answers = await commentReplyAnswers(
    await readAnnotation(spaceId, annotationId),
    replier.participantId,
    [],
    (message) => commentWriterParticipant(message, spaceId),
    answering
  )
  return answers && others.has(answers.to.id) ? [answers.to] : []
}

type CommenterIdentity = Pick<
  TokenIdentity,
  "agent" | "credentialClass" | "principal" | "scopes"
>

/** Each named recipient, checked against who this Space can address. */
export async function commentRecipients(
  identity: CommenterIdentity,
  spaceId: string,
  names: readonly string[] | undefined
): Promise<AnnotationRecipient[]> {
  if (!names?.length) return []
  if (names.length > MAX_COMMENT_RECIPIENTS) {
    throw new CommentRecipientError(
      `A comment can be sent to at most ${MAX_COMMENT_RECIPIENTS} people and agents`
    )
  }
  const offered = (
    await listThreadParticipants(identity, { kind: "space", spaceId }, false)
  ).filter((participant) => participant.kind !== "system")
  const recipients = new Map<string, AnnotationRecipient>()
  for (const name of names) {
    const needle = name.trim().toLocaleLowerCase()
    const byId = offered.find((participant) => participant.id === name)
    const byName = byId
      ? [byId]
      : offered.filter(
          (participant) => participant.name.toLocaleLowerCase() === needle
        )
    if (byName.length > 1) {
      throw new CommentRecipientError(
        `More than one person or agent here is named "${name}"; use their participant ID`
      )
    }
    const participant = byName[0]
    if (!participant) {
      throw new CommentRecipientError(
        `"${name}" can't be sent comments in this Space`
      )
    }
    recipients.set(participant.id, {
      id: participant.id,
      kind: participant.kind as "human" | "agent",
      name: participant.name,
    })
  }
  return [...recipients.values()]
}

/** Whoever is replying, so their own request on the comment closes. */
export async function commentReplier(
  identity: Pick<TokenIdentity, "agent" | "principal">
): Promise<CommentReplier> {
  const { participant } = await resolveParticipant(identity)
  return { participantId: participant.id, kind: participant.kind }
}

/** Whoever is reacting, as a Threads participant. */
export async function commentReactor(
  identity: Pick<TokenIdentity, "agent" | "principal">
): Promise<Reactor> {
  const { participant } = await resolveParticipant(identity)
  if (participant.kind === "system") {
    throw new CommentRecipientError("Only people and agents react")
  }
  return { id: participant.id, kind: participant.kind, name: participant.name }
}
