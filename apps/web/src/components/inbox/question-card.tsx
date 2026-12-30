import { Link } from "@tanstack/react-router"
import { ChevronRight, ExternalLink, FileText } from "lucide-react"
import { lazy, Suspense, useContext, useEffect, useRef, useState } from "react"
import {
  filePolicy,
  questionFiles,
  type ThreadQuestionLink,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { cn } from "@worktable/ui/lib/utils"
import { ItemPlace } from "@/components/inbox/item-place"
import { justHeld } from "@/lib/held-send"
import { noteHint } from "@/lib/question-words"
import type { Questions } from "@/lib/questions"

// Most questions have none, so the viewers come with the first that does.
const QuestionFiles = lazy(() => import("@/components/inbox/question-files"))

const isPicture = (name: string) => filePolicy(name, "page") === "image"

/** How long a chosen answer shows as chosen before the card moves on. */
const CHOSEN_MS = 130

/**
 * One question with its choices, the same above a thread's message box and in
 * the Inbox. The box to write in belongs to the screen around it; `note` is
 * what it holds, which goes along with a tapped choice.
 */
export function QuestionCard({
  questions,
  compact = false,
  note,
  onChosen,
}: {
  questions: Questions
  compact?: boolean
  note: string
  /** Clears the box when its text went along, and says how to put it back. */
  onChosen?: () => (() => void) | undefined
}) {
  const { set, step, question, given } = questions
  const { over } = useContext(ItemPlace)
  const choices = question.choices ?? []
  const [chosen, setChosen] = useState<number>()
  const card = useRef<HTMLDivElement>(null)
  const chosenAt = useRef(0)
  const choose = (choice: number) => {
    // The second press of a double click isn't for the next question.
    if (!choices[choice] || justHeld() || Date.now() - chosenAt.current < 400)
      return
    chosenAt.current = Date.now()
    setChosen(choice)
    setTimeout(() => {
      setChosen(undefined)
      const text = note.trim()
      questions.answer(
        { choice, ...(text ? { text } : {}) },
        text ? onChosen?.() : undefined
      )
    }, CHOSEN_MS)
  }
  // 1 to 4 choose, unless the person is writing or something is open on top.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const at = event.target as HTMLElement | null
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        !/^[1-4]$/.test(event.key) ||
        at?.closest("input, textarea, select, [contenteditable=true]") ||
        [...document.querySelectorAll("[role=dialog]:not([inert]), [role=menu]")].some(
          (open) => !open.contains(card.current)
        )
      )
        return
      choose(Number(event.key) - 1)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })
  const { pictures, others } = questionFiles(question, isPicture)
  const shows = pictures.length + others.length > 0
  // A review that only asks for a look has one thing to press.
  const only = choices.length === 1 ? choices[0]! : undefined
  return (
    <div ref={card} className="flex flex-1 flex-col">
      {set.questions.length > 1 && (
        <div
          className={cn(
            "flex items-center gap-1.5",
            // Clear of the button that folds it.
            compact ? "pr-8" : "mt-5"
          )}
        >
          {set.questions.map((_, index) => (
            <button
              key={index}
              type="button"
              aria-label={`Question ${index + 1}`}
              aria-current={index === step ? "step" : undefined}
              onClick={() => questions.goTo(index)}
              className="group/step flex h-6 flex-1 cursor-pointer items-center rounded outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
            >
              <span
                className={cn(
                  "h-1 w-full rounded-full transition-colors",
                  index === step
                    ? "bg-primary"
                    : questions.answered(index)
                      ? "bg-primary/45"
                      : "bg-surface-selected"
                )}
              />
            </button>
          ))}
          <span className="ml-1 text-xs text-muted-foreground tabular-nums">
            {step + 1} of {set.questions.length}
          </span>
        </div>
      )}
      <h2
        className={cn(
          "break-words text-foreground",
          compact
            ? "text-base leading-[1.375rem] font-semibold"
            : cn(
                "font-sans text-[1.625rem] leading-[1.2] font-semibold tracking-tight text-balance",
                set.questions.length > 1 ? "mt-2.5" : "mt-5"
              )
        )}
      >
        {question.question}
      </h2>
      {question.context && (
        <p
          className={cn(
            "break-words whitespace-pre-line text-reading-foreground",
            compact
              ? "mt-1 text-sm leading-[1.4rem]"
              : "mt-2.5 text-[0.9375rem] leading-[1.45rem]"
          )}
        >
          {question.context}
        </p>
      )}
      {question.link && !samePage(question.link.href, over) && (
        <QuestionLink
          link={question.link}
          prominent={question.kind === "review"}
        />
      )}
      {shows && (
        <Suspense>
          <QuestionFiles
            questions={questions}
            choose={choose}
            compact={compact}
          />
        </Suspense>
      )}
      {/* On a phone the choices sit at the bottom, by the thumb. */}
      {!compact && <div className="min-h-5 flex-1 md:flex-none" />}
      {only ? (
        <Button
          size="lg"
          className={cn("w-full", compact && "mt-3")}
          onClick={() => choose(0)}
        >
          {only.label}
        </Button>
      ) : choices.length > 0 ? (
        <div
          className={cn("flex flex-col", compact ? "mt-3 gap-1.5" : "gap-2")}
        >
          {choices.map((choice, index) => (
            <Choice
              key={index}
              number={index + 1}
              label={choice.label}
              note={choice.note}
              compact={compact}
              on={
                chosen === undefined
                  ? given?.choice === index
                  : chosen === index
              }
              badge={
                question.recommended === index
                  ? `${questions.asker}’s pick`
                  : undefined
              }
              onChoose={() => choose(index)}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** One answer to tap. */
export function Choice({
  number,
  label,
  note,
  badge,
  on = false,
  compact = false,
  onChoose,
}: {
  /** The key that chooses it, shown where there is a keyboard. */
  number?: number
  label: string
  note?: string
  badge?: string
  on?: boolean
  compact?: boolean
  onChoose: () => void
}) {
  return (
    <button
      type="button"
      onClick={onChoose}
      className={cn(
        "flex w-full cursor-pointer items-center gap-3 border text-left transition-[border-color,background-color,scale] outline-none focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.985]",
        compact
          ? "min-h-11 rounded-xl px-3 py-2"
          : "min-h-14 rounded-2xl px-3.5 py-3",
        on
          ? "border-primary bg-primary/10"
          : "border-card-border bg-card hover:border-input-hover hover:bg-surface-hover"
      )}
    >
      {number !== undefined && (
        <span
          aria-hidden
          className="hidden size-[1.375rem] shrink-0 items-center justify-center rounded-[7px] bg-surface-hover text-xs font-semibold text-muted-foreground [@media(hover:hover)]:flex"
        >
          {number}
        </span>
      )}
      <span className="min-w-0 flex-1 break-words">
        <span className="block text-[0.9375rem] leading-5 font-semibold text-foreground">
          {label}
        </span>
        {note && (
          <span className="mt-px block text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
            {note}
          </span>
        )}
      </span>
      {badge && (
        <span className="shrink-0 rounded-full bg-surface-selected px-2 py-0.5 text-xs font-medium text-muted-foreground">
          {badge}
        </span>
      )}
    </button>
  )
}

/** Said once there is text, when it could go either way. */
export function NoteHint({ questions }: { questions: Questions }) {
  const hint = noteHint(questions.question)
  return hint ? (
    <p className="px-4 text-[0.8125rem] text-muted-foreground max-md:order-first max-md:pb-2 md:pt-2">
      {hint}
    </p>
  ) : null
}

const samePage = (href: string, path?: string) =>
  path !== undefined &&
  href.startsWith("/") &&
  decodeURI(href) === decodeURI(path)

const DOCUMENT = /^\/spaces\/([^/]+)\/documents\/(.+)$/

function QuestionLink({
  link,
  prominent,
}: {
  link: ThreadQuestionLink
  /** The thing to look at, rather than something to check. */
  prominent: boolean
}) {
  const [, space, path] = link.href.match(DOCUMENT) ?? []
  const Icon = space ? FileText : ExternalLink
  const className = prominent
    ? "mt-4 flex items-center gap-3 rounded-2xl card-surface card-surface-interactive p-3.5 text-[0.9375rem] font-semibold text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
    : "mt-1 inline-flex min-h-8 max-w-full items-center gap-1.5 self-start pointer-coarse:min-h-11 text-[0.8125rem] font-medium text-primary-text outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
  const children = (
    <>
      <Icon
        aria-hidden
        className={
          prominent
            ? "size-5 shrink-0 text-muted-foreground"
            : "size-3.5 shrink-0"
        }
      />
      <span className="min-w-0 flex-1 truncate">{link.title}</span>
      {prominent && (
        <ChevronRight
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground"
        />
      )}
    </>
  )
  return space && path ? (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{
        spaceId: decodeURIComponent(space),
        _splat: path.split("/").map(decodeURIComponent).join("/"),
      }}
      className={className}
    >
      {children}
    </Link>
  ) : (
    <a href={link.href} target="_blank" rel="noreferrer" className={className}>
      {children}
    </a>
  )
}
