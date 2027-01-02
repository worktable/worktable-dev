import { useContext, useMemo, useSyncExternalStore } from "react"
import { AppState } from "react-native"
import { randomUUID } from "expo-crypto"
import { File } from "expo-file-system"
import {
  answerMessage,
  type ThreadAnswer,
  type ThreadQuestionSet,
} from "../../../packages/types/src/thread-questions"
import { savedOrigin } from "./device"
import { answered, HOLD, useHeld } from "./held"
import { empty } from "./message"
import { notice } from "./Notice"
import { base } from "./routes"
import { Offline } from "./session"
import { held, threadsFolder, useSending } from "./sending"

/** What someone has answered of a message's questions so far. */
type Progress = {
  /** When it last changed, so old ones are let go. */
  at: number
  step: number
  answers: (ThreadAnswer | undefined)[]
  text: Record<number, string>
}
const none: Progress = { at: 0, step: 0, answers: [], text: {} }
// One state for the Inbox and the thread, saved on the phone: answers given
// to some of the questions aren't sent until the last one is.
const file = new File(threadsFolder, "answers.json")
let kept = new Map<string, Progress>()
try {
  if (file.exists)
    kept = new Map(
      (JSON.parse(file.textSync()) as [string, Progress][]).filter(
        ([, { at }]) => Date.now() - at < 30 * 86400000
      )
    )
} catch {}
let timer: ReturnType<typeof setTimeout> | undefined
function save() {
  clearTimeout(timer)
  if (!savedOrigin()) return
  try {
    if (!threadsFolder.exists)
      threadsFolder.create({ intermediates: true, idempotent: true })
    file.writeSync(JSON.stringify([...kept]))
  } catch {}
}
AppState.addEventListener("change", (state) => {
  if (state !== "active" && kept.size) save()
})
/** Signed out: nothing of it stays. */
export function dropAnswers() {
  clearTimeout(timer)
  kept.clear()
}
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function keep(message: string, progress: Omit<Progress, "at">) {
  kept.set(message, { ...progress, at: Date.now() })
  listeners.forEach((listener) => listener())
  clearTimeout(timer)
  timer = setTimeout(save, 350)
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
  const offline = useContext(Offline)
  return (
    { space, thread, title, message, asker, undone }: Omit<Asked, "set">,
    text: string,
    /** The choices behind the words, or what a plain reply answers and asks. */
    how: { answers: ThreadAnswer[] } | { to?: string; read?: string },
    back?: () => void
  ) => {
    // One that couldn't be sent gives way to the one after it.
    for (const job of outbox.snapshot())
      if (job.closes === message && job.state === "failed")
        outbox.remove(job.key)
    answered()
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
        : {
            to: how.to ? { id: how.to, name: asker } : undefined,
            inReplyTo: how.read,
          }),
      draft: { ...empty(), text },
    })
    notice(
      offline ? "Sends once you’re connected" : "Sent to " + asker,
      () => {
        if (!outbox.remove(key)) return notice("Already sent", undefined, true)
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
    // One not answered yet comes back from storage as null.
    answered: (index: number) => !!progress.answers[index],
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
        save()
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
