import { useMemo, useSyncExternalStore } from "react"
import { randomUUID } from "expo-crypto"
import {
  answerMessage,
  type ThreadAnswer,
  type ThreadQuestionSet,
} from "../../../packages/types/src/thread-questions"
import { HOLD, useHeld } from "./held"
import { empty } from "./message"
import { notice } from "./Notice"
import { base } from "./routes"
import { held, useSending } from "./sending"

/** What someone has answered of a message's questions so far. */
type Progress = {
  step: number
  answers: (ThreadAnswer | undefined)[]
  text: Record<number, string>
}
const none: Progress = { step: 0, answers: [], text: {} }
// Kept while the app is open, so the Inbox and the thread show one state.
const kept = new Map<string, Progress>()
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function keep(message: string, progress: Progress) {
  kept.set(message, progress)
  listeners.forEach((listener) => listener())
}

/** What has been answered or let go here, before the server says so. */
export function useClosed(): ReadonlySet<string> {
  const { outbox } = useSending()
  const jobs = useSyncExternalStore(outbox.subscribe, outbox.snapshot)
  const letGo = useHeld()
  return useMemo(
    () =>
      new Set([
        ...letGo,
        ...jobs.flatMap((job) =>
          job.closes && job.state !== "failed" && !held(job) ? [job.closes] : []
        ),
      ]),
    [jobs, letGo]
  )
}

export type Asked = {
  space?: string
  thread: string
  title?: string
  message: string
  /** Who asked, as the notice says it. */
  asker: string
  set: ThreadQuestionSet
  /** Shows it again after Undo, where the screen has moved on. */
  undone?: () => void
}

/** Sends an answer, which can be taken back for a moment. */
export function useAnswer() {
  const { outbox } = useSending()
  return (
    { space, thread, title, message, asker, undone }: Omit<Asked, "set">,
    text: string,
    /** The choices behind the words, or who a plain reply asks. */
    how: { answers: ThreadAnswer[] } | { to?: string },
    back?: () => void
  ) => {
    // One that couldn't be sent gives way to the one after it.
    for (const job of outbox.snapshot())
      if (job.closes === message && job.state === "failed")
        outbox.remove(job.key)
    const key = randomUUID()
    const at = Date.now()
    outbox.add({
      key,
      at,
      until: at + HOLD,
      root: base(space),
      thread,
      title,
      closes: message,
      ...("answers" in how
        ? { answers: how.answers }
        : { to: how.to ? { id: how.to, name: asker } : undefined }),
      draft: { ...empty(), text },
    })
    notice(
      "Sent to " + asker,
      () => {
        if (!outbox.remove(key)) return notice("Already sent")
        back?.()
        undone?.()
      },
      true
    )
  }
}

/** One message's questions, one at a time, as every screen answers them. */
export function useQuestions(asked: Asked | undefined) {
  const send = useAnswer()
  const id = asked?.message ?? ""
  const progress = useSyncExternalStore(subscribe, () => kept.get(id) ?? none)
  if (!asked) return
  const { questions } = asked.set
  const step = Math.min(progress.step, questions.length - 1)
  return {
    ...asked,
    step,
    question: questions[step]!,
    /** What was chosen here before going on, when going back to it. */
    given: progress.answers[step],
    answered: (index: number) => progress.answers[index] !== undefined,
    text: progress.text[step] ?? "",
    setText: (text: string) =>
      keep(id, { ...progress, text: { ...progress.text, [step]: text } }),
    goTo: (index: number) => keep(id, { ...progress, step: index }),
    /** `back` puts back text written outside the card, after Undo. */
    answer: (value: ThreadAnswer, back?: () => void) => {
      const answers = questions.map((_, index) =>
        index === step ? value : progress.answers[index]
      )
      const left = answers.findIndex((given) => !given)
      if (left >= 0) {
        keep(id, {
          step: left,
          answers,
          text: { ...progress.text, [step]: "" },
        })
        return
      }
      const complete = answers as ThreadAnswer[]
      send(
        asked,
        answerMessage(asked.set, complete),
        { answers: complete },
        back
      )
    },
  }
}
export type Questions = NonNullable<ReturnType<typeof useQuestions>>
