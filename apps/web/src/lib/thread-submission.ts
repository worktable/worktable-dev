import type { DraftDoc, DraftUpload, DraftComment } from "./thread-content"
import {
  threadLocationKey,
  type ThreadLocation,
  type ThreadSubmissionIdentity,
} from "@worktable/types"

export {
  retainThreadSubmission,
  type ThreadSubmissionIdentity,
} from "@worktable/types"

export interface ThreadDraftState {
  key: string
  value: string
  comments?: DraftComment[]
  docs?: DraftDoc[]
  uploads?: DraftUpload[]
  recipientId?: string
  /** "private" keeps the message from guests, pinned to the agent it is for. */
  audience?: { id: string; agent?: string }
  notifyIdentityIds?: string[]
  responseIdentityId?: string | null
  replyTo?: string
  responseTo?: string | null
  submission?: ThreadSubmissionIdentity
  updatedAt: number
}

interface CompletedThreadSubmission {
  key: string
  body: string
  submission: ThreadSubmissionIdentity
}

/**
 * An async send may finish after the user edits the composer or navigates to
 * another thread. Only clear the exact draft that started the completed send.
 */
export function clearCompletedThreadDraft(
  current: ThreadDraftState,
  completed: CompletedThreadSubmission
): ThreadDraftState {
  if (
    current.key !== completed.key ||
    current.value.trim() !== completed.body ||
    current.submission?.idempotencyKey !==
      completed.submission.idempotencyKey ||
    current.submission.fingerprint !== completed.submission.fingerprint
  ) {
    return current
  }

  return { key: current.key, value: "", updatedAt: current.updatedAt }
}

export function threadDraftKey(
  location: ThreadLocation,
  threadId: string
): string {
  return `${threadLocationKey(location)}:${threadId || "@new"}`
}
