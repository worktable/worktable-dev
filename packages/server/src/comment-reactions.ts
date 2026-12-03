// ============================================================
// Reactions on a comment and its replies
// ============================================================
//
// One emoji per person or agent per message, on the comment itself or on one
// of its replies. A reaction never asks anyone, closes nothing and changes
// neither the comment's requests nor when it last changed.

import {
  withReaction,
  withReactions,
  type Annotation,
  type AnnotationMessage,
  type Reactor,
} from "@worktable/types"

export interface CommentReactionInput {
  /** The reply reacted to; the comment itself when absent or its own id. */
  messageId?: string
  reactor: Reactor
  emoji: string
  remove: boolean
}

export class CommentMessageNotFoundError extends Error {
  readonly code = "MESSAGE_NOT_FOUND"
  constructor(messageId: string) {
    super(`No reply ${messageId} on this comment`)
  }
}

/** The comment after the reaction, or the same object when nothing changed. */
export function commentWithReaction<
  T extends Pick<Annotation, "id" | "reactions"> & { thread: AnnotationMessage[] },
>(annotation: T, input: CommentReactionInput, now: string): T {
  const onComment =
    input.messageId === undefined || input.messageId === annotation.id
  if (onComment) {
    const reactions = withReaction(
      annotation.reactions,
      input.reactor,
      input.emoji,
      input.remove,
      now
    )
    if (reactions === annotation.reactions) return annotation
    return withReactions(annotation, reactions)
  }
  const index = annotation.thread.findIndex(
    (message) => message.id === input.messageId
  )
  if (index < 0) throw new CommentMessageNotFoundError(input.messageId!)
  const reply = annotation.thread[index]!
  const reactions = withReaction(
    reply.reactions,
    input.reactor,
    input.emoji,
    input.remove,
    now
  )
  if (reactions === reply.reactions) return annotation
  const thread = [...annotation.thread]
  thread[index] = withReactions(reply, reactions)
  return { ...annotation, thread }
}
