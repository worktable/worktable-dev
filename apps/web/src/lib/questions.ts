import { useSyncExternalStore } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type {
  ThreadAnswer,
  ThreadLocation,
  ThreadQuestionSet,
} from "@worktable/types"
import { activityQueryKeys } from "./activity"
import { createClientId } from "./client-id"
import { closedHere, holdSend } from "./held-send"
import { HttpError } from "./http"
import { THREAD_STREAM, isSpaceLive } from "./space-observation"
import { answerThreadQuestions } from "./threads-api"
import { useShowPosted } from "./use-thread-mutations"

/** What a person has answered of a message's questions so far. */
interface Draft {
  step: number
  answers: (ThreadAnswer | undefined)[]
  text: Record<number, string>
}

const EMPTY: Draft = { step: 0, answers: [], text: {} }
// Kept while the app is open, so the Inbox and the thread show one state.
const drafts = new Map<string, Draft>()
/** Answers on their way, by the message they answer. */
const sending = new Map<string, ThreadAnswer[]>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function setDraft(messageId: string, draft: Draft | undefined) {
  if (draft) drafts.set(messageId, draft)
  else drafts.delete(messageId)
  for (const listener of listeners) listener()
}

/** The answers sent to a message that the thread doesn't show yet. */
export function answersOnTheirWay(
  messageId: string
): ThreadAnswer[] | undefined {
  return closedHere.get().has(messageId) ? sending.get(messageId) : undefined
}

export interface AskedQuestions {
  location: ThreadLocation
  threadId: string
  messageId: string
  /** Who asked, as the toast says it. */
  asker: string
  set: ThreadQuestionSet
  /** Shows it again after Undo, where the screen has moved on. */
  onUndone?: () => void
}

/** One message's questions, one at a time, as every screen answers them. */
export function useQuestions(asked: AskedQuestions | undefined) {
  const queryClient = useQueryClient()
  const showPosted = useShowPosted()
  const id = asked?.messageId ?? ""
  const draft = useSyncExternalStore(subscribe, () => drafts.get(id) ?? EMPTY)
  if (!asked) return undefined
  const { set, location, threadId, messageId } = asked
  const step = Math.min(draft.step, set.questions.length - 1)

  /** `back` puts text typed outside the card back if the answer is undone. */
  const answer = (value: ThreadAnswer, back?: () => void) => {
    const answers = set.questions.map((_, index) =>
      index === step ? value : draft.answers[index]
    )
    const left = answers.findIndex((given) => !given)
    if (left >= 0) {
      setDraft(messageId, {
        step: left,
        answers,
        text: { ...draft.text, [step]: "" },
      })
      return
    }
    const complete = answers as ThreadAnswer[]
    const idempotencyKey = createClientId("answer")
    sending.set(messageId, complete)
    holdSend({
      closes: [messageId],
      said: `Sent to ${asked.asker}`,
      send: async () => {
        try {
          const posted = await answerThreadQuestions(
            location,
            threadId,
            messageId,
            { answers: complete, idempotencyKey }
          )
          await showPosted(posted)
        } catch (error) {
          // Answered on another device: it is closed here too.
          if (!(error instanceof HttpError && error.status === 409)) throw error
        }
        setDraft(messageId, undefined)
        if (!isSpaceLive(THREAD_STREAM))
          void queryClient.invalidateQueries({
            queryKey: activityQueryKeys.pending,
          })
      },
      ...(back ? { back } : {}),
      ...(asked.onUndone ? { undone: asked.onUndone } : {}),
    })
  }

  return {
    ...asked,
    step,
    question: set.questions[step]!,
    /** What was chosen for this one before going on, when going back to it. */
    given: draft.answers[step],
    answered: (index: number) => draft.answers[index] !== undefined,
    text: draft.text[step] ?? "",
    setText: (text: string) =>
      setDraft(messageId, { ...draft, text: { ...draft.text, [step]: text } }),
    goTo: (index: number) => setDraft(messageId, { ...draft, step: index }),
    answer,
  }
}

export type Questions = NonNullable<ReturnType<typeof useQuestions>>

/** What the box to write in says beside a question. */
export function answerPlaceholder({ question }: Questions): string {
  if (question.kind === "review") return "Or say what to change"
  return question.choices?.length
    ? "Or write your own answer"
    : "Write your answer"
}
