import { useEffect, useMemo, useState, useSyncExternalStore } from "react"
import { ChevronDown, ChevronUp } from "lucide-react"
import {
  answerMessage,
  messageQuestion,
  questionMessage,
  type ThreadLocation,
  type ThreadMessage,
  type ThreadReadResult,
} from "@worktable/types"
import { NoteHint, QuestionCard } from "@/components/inbox/question-card"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { closedHere } from "@/lib/held-send"
import {
  answersOnTheirWay,
  useQuestions,
  type Questions,
} from "@/lib/questions"

const NONE: ThreadMessage[] = []

/**
 * The oldest question the thread still asks the reader, for above its message
 * box, and the messages with it taken out of them until it is answered.
 */
export function useDockedQuestion(
  location: ThreadLocation,
  data: ThreadReadResult | undefined
) {
  const closed = useSyncExternalStore(closedHere.subscribe, closedHere.get)
  const messages = data?.thread.messages ?? NONE
  const identities = data?.thread.identities
  const viewerIdentities = useMemo(
    () =>
      new Set(
        identities?.flatMap((identity) =>
          identity.memberId === data?.viewerMemberId ? [identity.id] : []
        )
      ),
    [identities, data?.viewerMemberId]
  )
  const open = messages.find(
    (message) =>
      messageQuestion(message) &&
      message.responseRequest?.status === "open" &&
      viewerIdentities.has(message.responseRequest.identityId) &&
      !closed.has(message.id)
  )
  const set = open && messageQuestion(open)
  const questions = useQuestions(
    open && set
      ? {
          location,
          threadId: data!.thread.id,
          messageId: open.id,
          asker:
            identities?.find(({ id }) => id === open.authorIdentityId)?.name ??
            "your agent",
          set,
        }
      : undefined
  )
  const openId = open?.id
  const shown = useMemo(() => {
    if (!messages.some(messageQuestion)) return messages
    const list = messages.flatMap((message): ThreadMessage[] => {
      const asked = messageQuestion(message)
      if (!asked) return [message]
      if (message.id === openId) return []
      return [{ ...message, body: questionMessage(asked, { choices: false }) }]
    })
    // An answer shows at once, while it can still be taken back.
    for (const message of messages) {
      const answers =
        message.responseRequest?.status === "open" && closed.has(message.id)
          ? answersOnTheirWay(message.id)
          : undefined
      if (!answers || !data) continue
      list.push({
        id: `sending_${message.id}`,
        sequence: messages.at(-1)!.sequence + 1,
        authorIdentityId: data.viewerIdentityId,
        authorMemberId: data.viewerMemberId,
        notifyIdentityIds: [],
        body: answerMessage(messageQuestion(message)!, answers),
        idempotencyKey: `sending_${message.id}`,
        createdAt: new Date().toISOString(),
      } as ThreadMessage)
    }
    return list
  }, [messages, openId, closed, data])
  return { questions, messages: shown }
}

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
  const [folded, setFolded] = useState(false)
  const fade = useScrollFade<HTMLDivElement>()
  const { step, question, messageId } = questions
  // The next one is shown whole.
  useEffect(() => setFolded(false), [messageId, step])
  return (
    <div className="mx-auto w-full max-w-3xl px-4 sm:px-6">
      <div className="relative animate-in overflow-hidden rounded-2xl card-surface duration-200 fade-in-0 slide-in-from-bottom-3 motion-reduce:animate-none">
        <button
          type="button"
          aria-expanded={!folded}
          aria-label={folded ? "Show question" : "Hide question"}
          onClick={() => setFolded(!folded)}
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
