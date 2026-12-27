import { useState } from "react"
import { ChevronDown, ChevronUp } from "lucide-react"
import { NoteHint, QuestionCard } from "@/components/inbox/question-card"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import type { Questions } from "@/lib/questions"

/** The question above the message box, which writes its answer. */
export function DockedQuestion({
  questions,
  note,
  onChosen,
}: {
  questions: Questions
  note: string
  onChosen: () => (() => void) | undefined
}) {
  // The next one is shown whole.
  const [foldedAt, foldAt] = useState<string>()
  const fade = useScrollFade<HTMLDivElement>()
  const { step, question, messageId } = questions
  const place = `${messageId}:${step}`
  const folded = foldedAt === place
  return (
    <div
      // It stands in for its row, so having it in view counts as read.
      id={`thread-message-${messageId}`}
      className="mx-auto w-full max-w-3xl px-4 sm:px-6"
    >
      <div className="relative animate-in overflow-hidden rounded-2xl card-surface duration-200 fade-in-0 slide-in-from-bottom-3 motion-reduce:animate-none">
        <button
          type="button"
          aria-expanded={!folded}
          aria-label={folded ? "Show question" : "Hide question"}
          onClick={() => foldAt(folded ? undefined : place)}
          className={
            folded
              ? "flex min-h-11 w-full cursor-pointer items-center gap-3 px-4 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              : "absolute top-1.5 right-1.5 z-10 flex size-9 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
          }
        >
          {folded ? (
            <>
              <span className="min-w-0 flex-1 truncate text-[0.9375rem] font-semibold">
                {question.question}
              </span>
              <ChevronUp className="size-4 shrink-0 text-muted-foreground" />
            </>
          ) : (
            <ChevronDown className="size-4" />
          )}
        </button>
        {!folded && (
          <div
            ref={fade}
            key={step}
            className="scroll-fade max-h-[min(27.5rem,52vh)] overflow-y-auto p-4 pr-4 [&_h2]:pr-8"
          >
            <QuestionCard
              compact
              questions={questions}
              note={note}
              onChosen={onChosen}
            />
          </div>
        )}
      </div>
      {!folded && note.trim() && <NoteHint questions={questions} />}
    </div>
  )
}
