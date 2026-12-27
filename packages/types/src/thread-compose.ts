import type {
  ConversationIdentity,
  ThreadMember,
  ParticipantRef,
} from "./threads"
import { threadLinkLabel } from "./thread-files"
export type ConversationIdentityOption = Pick<
  ConversationIdentity,
  "id" | "memberId" | "name" | "default"
>

/**
 * The agent a person talks to one-to-one, whom their messages there address
 * without saying so, as the thread's first message did.
 */
export function directAgentIdentity(
  members: ThreadMember[],
  identities: ConversationIdentityOption[],
  participants: Array<Pick<ParticipantRef, "id">>,
  viewerMemberId?: string
): ConversationIdentityOption | undefined {
  if (!viewerMemberId || members.length !== 2) return undefined
  const viewer = members.find((member) => member.id === viewerMemberId)
  if (viewer?.kind !== "human") return undefined
  const agent = members.find(
    (member) => member.id !== viewerMemberId && member.kind === "agent"
  )
  if (
    !agent ||
    !participants.some((participant) => participant.id === agent.id)
  )
    return undefined
  return identities.find(
    (identity) => identity.memberId === agent.id && identity.default
  )
}

export interface DraftComment {
  key: string
  messageId: string
  author: string
  quote: string
  text: string
}

// A quote is evidence, never another request to an @name or another file link.
// Keep the source address and words readable by plain-text agents too.
export function commentMarkdown(comment: DraftComment) {
  const literal = (text: string) =>
    text
      .split(/\r?\n/)
      .map((line) => threadLinkLabel(line).replace(/^([#>+-])/, "\\$1"))
  const source = `> [${threadLinkLabel(comment.author)}](#${comment.messageId})`
  return [
    source,
    ...literal(comment.quote).map((line) => "> " + line),
    "",
    ...literal(comment.text.trim()),
  ].join("\n")
}

export interface ThreadSubmissionIdentity {
  fingerprint: string
  idempotencyKey: string
}

/**
 * Keep one request identity for an unchanged draft. A lost HTTP response can
 * then be retried without creating another durable message.
 */
export function retainThreadSubmission(
  current: ThreadSubmissionIdentity | undefined,
  fingerprint: string,
  createIdempotencyKey: () => string
): ThreadSubmissionIdentity {
  if (current?.fingerprint === fingerprint) return current
  return {
    fingerprint,
    idempotencyKey: createIdempotencyKey(),
  }
}

/**
 * The request a send makes. A draft sent before and left unchanged is the
 * same message: it keeps its key, and, if the responder it was sent with is
 * the only difference, that responder too, so a retry after a lost response
 * finds the message already posted instead of posting it twice. That happens
 * when the thread now names responders another way, as the chat look drops a
 * chosen one. Any other change sends a new message under a new key.
 *
 * A fingerprint is the attempt's intent as JSON; see `responseIdentityId`.
 */
export function retainThreadSend(
  current: ThreadSubmissionIdentity | undefined,
  fingerprint: string,
  createIdempotencyKey: () => string
): {
  submission: ThreadSubmissionIdentity
  /** The responder the earlier attempt was sent with, when it differs. */
  responseIdentityId?: string | null
} {
  if (current && current.fingerprint !== fingerprint) {
    const sent = intent(current.fingerprint)
    const now = intent(fingerprint)
    if (
      sent &&
      now &&
      sent.responseIdentityId !== now.responseIdentityId &&
      JSON.stringify({ ...sent, responseIdentityId: null }) ===
        JSON.stringify({ ...now, responseIdentityId: null })
    ) {
      return {
        submission: current,
        responseIdentityId: (sent.responseIdentityId as string | null) ?? null,
      }
    }
  }
  return {
    submission: retainThreadSubmission(
      current,
      fingerprint,
      createIdempotencyKey
    ),
  }
}

function intent(fingerprint: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(fingerprint)
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}
