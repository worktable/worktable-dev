import { describe, expect, it } from "bun:test"
import {
  clearCompletedThreadDraft,
  type ThreadDraftState,
  type ThreadSubmissionIdentity,
} from "./thread-submission"

describe("thread submission identity", () => {
  it("clears only the exact draft whose submission completed", () => {
    const completedSubmission: ThreadSubmissionIdentity = {
      fingerprint: "reply:hello",
      idempotencyKey: "thread-post_completed",
    }
    const completed = {
      key: "worktable:thr_original",
      body: "hello",
      submission: completedSubmission,
    }
    const exactDraft: ThreadDraftState = {
      key: completed.key,
      value: " hello ",
      submission: completedSubmission,
      updatedAt: 1,
    }
    const newerSubmission: ThreadSubmissionIdentity = {
      fingerprint: completedSubmission.fingerprint,
      idempotencyKey: "thread-post_newer",
    }
    const preserved: ThreadDraftState[] = [
      { ...exactDraft, key: "worktable:thr_other" },
      { ...exactDraft, value: "a newer draft" },
      { ...exactDraft, submission: newerSubmission },
      { key: exactDraft.key, value: exactDraft.value, updatedAt: 2 },
    ]

    expect(clearCompletedThreadDraft(exactDraft, completed)).toEqual({
      key: exactDraft.key,
      value: "",
      updatedAt: 1,
    })
    for (const draft of preserved) {
      expect(clearCompletedThreadDraft(draft, completed)).toBe(draft)
    }
  })
})
