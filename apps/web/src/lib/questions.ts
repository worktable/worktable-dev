import { useSyncExternalStore } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type {
  ThreadAnswer,
  ThreadLocation,
  ThreadQuestionSet,
} from "@worktable/types"
import { dropPending } from "./activity"
import { createClientId } from "./client-id"
import { closedHere, holdSend } from "./held-send"
import { HttpError } from "./http"
import { useWorkspace } from "./queries"
import { threadDraftsStorageKey } from "./thread-draft-storage"
import { answerThreadQuestions } from "./threads-api"
import { useShowPosted } from "./use-thread-mutations"

/** What a person has answered of a message's questions so far. */
interface Draft {
  step: number
  answers: (ThreadAnswer | undefined)[]
  text: Record<number, string>
}

const EMPTY: Draft = { step: 0, answers: [], text: {} }
// One state for the Inbox and the thread. Kept as a thread's own draft is, so
// answers to some of the questions outlive a reload.
const drafts = new Map<string, Draft>()
let keptIn: string | undefined
function keepIn(workspaceId: string | undefined) {
  if (!workspaceId) return
  const key = `${threadDraftsStorageKey(workspaceId)}:answers`
  if (key === keptIn) return
  keptIn = key
  drafts.clear()
  try {
    const kept = JSON.parse(sessionStorage.getItem(key) ?? "[]") as [
      string,
      Draft,
    ][]
    for (const [messageId, draft] of kept) drafts.set(messageId, draft)
  } catch {
    // Unreadable, or storage is blocked: they start over.
  }
}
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
  try {
    if (keptIn) sessionStorage.setItem(keptIn, JSON.stringify([...drafts]))
  } catch {
    // They still last while the app is open.
  }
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
  keepIn(useWorkspace().data?.id)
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
          if (
            !(error instanceof HttpError) ||
            (error.body as { code?: string } | null)?.code !==
              "ALREADY_ANSWERED"
          )
            throw error
        }
        setDraft(messageId, undefined)
        await dropPending(
          queryClient,
          (item) =>
            item.kind === "threadRequest" && item.messageId === messageId
        )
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
    // One not answered yet comes back from storage as null.
    answered: (index: number) => !!draft.answers[index],
    text: draft.text[step] ?? "",
    setText: (text: string) =>
      setDraft(messageId, { ...draft, text: { ...draft.text, [step]: text } }),
    goTo: (index: number) => setDraft(messageId, { ...draft, step: index }),
    answer,
  }
}

export type Questions = NonNullable<ReturnType<typeof useQuestions>>
