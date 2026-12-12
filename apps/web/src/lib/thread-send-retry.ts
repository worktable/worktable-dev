import {
  retainThreadSubmission,
  type ThreadSubmissionIdentity,
} from "./thread-submission"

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
