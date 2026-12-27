import type { ThreadQuestion } from "@worktable/types"

// What stands around a question, on every screen. The phone app says the
// same, from here.

/** What the box to write in says beside a question. */
export function answerPlaceholder(question: ThreadQuestion): string {
  if (question.kind === "review") return "Or say what to change"
  return question.choices?.length
    ? "Or write your own answer"
    : "Write your answer"
}

/** Said once there is text, when it could go either way. */
export function noteHint(question: ThreadQuestion): string | undefined {
  return question.choices?.length && question.kind !== "review"
    ? "Send this on its own, or tap a choice to add it as a note."
    : undefined
}
