import { z } from "zod"
import {
  THREAD_FILE_LIMIT,
  threadFileFromHref,
  threadFileMarkdown,
  type ThreadFile,
} from "./thread-files"

/**
 * What an agent asked a person with choices beside its message. The message
 * itself asks in words, so a reader that knows none of this still can. Kept at
 * the thread's top level by message, like mention-asks, and shown on each
 * message as `question`.
 */
export const QUESTIONS_KEY = "questions"
export const MAX_QUESTIONS = 4
export const MAX_QUESTION_CHOICES = 4
const NOTE_LENGTH = 10_000

const text = (length: number) => z.string().trim().min(1).max(length)

/** What a question is about: a Doc in this Worktable, or a web page. */
export const ThreadQuestionLinkSchema = z.object({
  title: text(200),
  /** A path in this Worktable, or a web address. */
  href: text(4_096),
})

export const ThreadQuestionSchema = z.object({
  /** "review": the agent made something and wants it looked at. */
  kind: z.enum(["question", "review"]),
  question: text(300),
  context: text(2_000).optional(),
  choices: z
    .array(
      z.object({
        label: text(120),
        note: text(300).optional(),
        /** The one of `files` it stands for, by its address there. */
        file: text(4_096).optional(),
      })
    )
    .max(MAX_QUESTION_CHOICES)
    .optional(),
  /** The choice the agent would make, by its place in `choices`. */
  recommended: z.number().int().nonnegative().optional(),
  link: ThreadQuestionLinkSchema.optional(),
  /**
   * Shown with the question: files sent with the message, by their address in
   * the thread, and files in this Worktable.
   */
  files: z.array(ThreadQuestionLinkSchema).max(THREAD_FILE_LIMIT).optional(),
})

/** One answer: a choice, words, or a choice with words beside it. */
export const ThreadAnswerSchema = z
  .object({
    choice: z.number().int().nonnegative().optional(),
    text: text(NOTE_LENGTH).optional(),
  })
  .refine(
    (answer) => answer.choice !== undefined || answer.text !== undefined,
    "Answer each question"
  )

export const ThreadQuestionSetSchema = z.object({
  questions: z.array(ThreadQuestionSchema).min(1).max(MAX_QUESTIONS),
  /** One for each question, once answered here rather than in words. */
  answers: z.array(ThreadAnswerSchema).optional(),
})

export type ThreadQuestion = z.infer<typeof ThreadQuestionSchema>
export type ThreadQuestionLink = z.infer<typeof ThreadQuestionLinkSchema>
export type ThreadAnswer = z.infer<typeof ThreadAnswerSchema>
export type ThreadQuestionSet = z.infer<typeof ThreadQuestionSetSchema>

/** A thread's questions by message; none when it has no readable record. */
export function threadQuestions(
  thread: object
): Record<string, ThreadQuestionSet> {
  const stored = (thread as Record<string, unknown>)[QUESTIONS_KEY]
  if (!stored || typeof stored !== "object") return {}
  return Object.fromEntries(
    Object.entries(stored).flatMap(([id, value]) => {
      const parsed = ThreadQuestionSetSchema.safeParse(value)
      return parsed.success ? [[id, parsed.data]] : []
    })
  )
}

/** The questions a message carries to a reader. */
export function messageQuestion(
  message: object
): ThreadQuestionSet | undefined {
  return (message as { question?: ThreadQuestionSet }).question
}

/** An answer in words. */
export function answerText(
  question: ThreadQuestion,
  answer: ThreadAnswer | undefined
): string {
  const label =
    answer?.choice === undefined
      ? undefined
      : question.choices?.[answer.choice]?.label
  if (label && answer?.text) return `${label}: ${answer.text}`
  return label ?? answer?.text ?? ""
}

/** The questions as a message, for whoever reads the thread without choices. */
export function questionMessage(
  set: ThreadQuestionSet,
  { choices = true }: { choices?: boolean } = {}
): string {
  return set.questions
    .flatMap((question) => [
      `**${question.question}**`,
      ...(question.context ? [question.context] : []),
      ...(question.link ? [linkText(question.link)] : []),
      ...(question.files ?? []).map(linkText),
      ...(choices && question.choices?.length
        ? [
            question.choices
              .map(
                ({ label, note }, index) =>
                  `- ${label}${note ? `: ${note}` : ""}${index === question.recommended ? " (recommended)" : ""}`
              )
              .join("\n"),
          ]
        : []),
    ])
    .join("\n\n")
}

function linkText({ title, href }: ThreadQuestionLink): string {
  const file = threadFileFromHref(href)
  // Published with the message that carries it.
  if (file) return threadFileMarkdown(file)
  const address = href.replace(/[()]/g, (mark) =>
    mark === "(" ? "%28" : "%29"
  )
  return `[${title.replace(/[[\]\\]/g, "\\$&")}](${address})`
}

/** The answers as a message: each question quoted above what was said. */
export function answerMessage(
  set: ThreadQuestionSet,
  answers: readonly ThreadAnswer[]
): string {
  return set.questions
    .map(
      (question, index) =>
        `> ${question.question}\n\n${answerText(question, answers[index])}`
    )
    .join("\n\n")
}

/** Why these answers don't fit the questions, or nothing when they do. */
export function answersProblem(
  set: ThreadQuestionSet,
  answers: readonly ThreadAnswer[]
): string | undefined {
  if (answers.length !== set.questions.length) return "Answer each question"
  return answers.some(
    ({ choice }, index) =>
      choice !== undefined && !set.questions[index]!.choices?.[choice]
  )
    ? "Choose one of the answers offered"
    : undefined
}

/** The answer a file stands for, by its place in the choices. */
export const choiceOf = (
  { choices = [] }: ThreadQuestion,
  { href }: { href: string }
): number | undefined => {
  const at = choices.findIndex(({ file }) => file === href)
  return at < 0 ? undefined : at
}

/** Where a question's file is: sent with it, or in a Space. */
export type QuestionFile = { name: string; href: string } & (
  | { file: ThreadFile; space?: undefined }
  | { space: string; path: string; file?: undefined }
  | { file?: undefined; space?: undefined; path?: undefined }
)

export function questionFile({
  title,
  href,
}: ThreadQuestionLink): QuestionFile {
  const file = threadFileFromHref(href)
  if (file) return { name: file.name, href, file }
  const [, space, path] =
    /^\/spaces\/([^/]+)\/documents\/([^?#]+)/.exec(href) ?? []
  if (!space || !path) return { name: title, href }
  const at = path.split("/").map(decodeURIComponent).join("/")
  return {
    name: at.slice(at.lastIndexOf("/") + 1),
    href,
    space: decodeURIComponent(space),
    path: at,
  }
}

/** What to look at: the files, and the one linked when it is a picture. */
export function questionFiles(
  { link, files = [] }: ThreadQuestion,
  isPicture: (name: string) => boolean
) {
  const linked = link && questionFile(link)
  const all = files.map(questionFile)
  if (linked?.space && isPicture(linked.name)) all.unshift(linked)
  return {
    pictures: all.filter(
      (file) => (file.file || file.space) && isPicture(file.name)
    ),
    others: all.filter(
      (file) => !((file.file || file.space) && isPicture(file.name))
    ),
  }
}
