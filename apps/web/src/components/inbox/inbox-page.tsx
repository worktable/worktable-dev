import { getRouteApi } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronLeft,
  CornerUpLeft,
} from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  answerText,
  markdownPlainText,
  type ActivityActor,
  type PendingItem,
  type PendingResult,
  type ThreadLocation,
} from "@worktable/types"
import { Button, buttonVariants } from "@worktable/ui/components/button"
import { Skeleton } from "@worktable/ui/components/skeleton"
import { SwipeTabs } from "@worktable/ui/components/swipe-tabs"
import { cn } from "@worktable/ui/lib/utils"
import { Composer } from "@/components/composer"
import {
  ItemAvatar,
  ItemLink,
  ItemSummary,
} from "@/components/inbox/inbox-item"
import { NoteHint, QuestionCard } from "@/components/inbox/question-card"
import { useIsMobile } from "@/hooks/use-mobile"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import {
  dropPending,
  finishPending,
  pendingKey,
  useInboxHistory,
  usePending,
} from "@/lib/activity"
import { shortWhen } from "@/lib/activity-format"
import { HttpError } from "@/lib/http"
import { prepareReply } from "@/lib/annotations-api"
import { createClientId } from "@/lib/client-id"
import { holdSend } from "@/lib/held-send"
import { answeredHere, itemWords } from "@/lib/inbox-words"
import { answerPlaceholder } from "@/lib/question-words"
import { useActorName } from "@/lib/queries"
import { useQuestions } from "@/lib/questions"
import { postThreadReply, readThreadMessage } from "@/lib/threads-api"
import { useShowPosted } from "@/lib/use-thread-mutations"

const route = getRouteApi("/inbox")

type Asked = Extract<PendingItem, { kind: "threadRequest" | "commentRequest" }>

const rowClass =
  "flex w-full cursor-pointer items-start gap-3 border-b border-border/70 px-4 py-3.5 text-left outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"

/**
 * What waits on the reader. On a wide screen the list stays beside the one
 * that is open; on a phone they take turns, one after another.
 */
export function InboxPage() {
  const { view, item: itemId } = route.useSearch()
  const history = view === "history"
  const navigate = route.useNavigate()
  const narrow = useIsMobile()
  const pending = usePending()
  const items = pending.data?.items
  // Where the open one sits, so that once it is closed the next takes over.
  const [place, setPlace] = useState(0)
  const found = items?.findIndex((item) => item.id === itemId) ?? -1
  if (found >= 0 && found !== place) setPlace(found)
  const at =
    found >= 0
      ? found
      : narrow && !itemId
        ? -1
        : Math.min(place, (items?.length ?? 0) - 1)
  // Beside History too, what is open stays open.
  const current = history && narrow ? undefined : items?.[at]

  const open = (id: string | undefined, replace = false) =>
    void navigate({
      to: "/inbox",
      search: id ? { item: id } : {},
      replace,
    })
  // The address follows the item that took over, or the list when none is
  // left, so Back and a reload show what is on screen.
  const gone = Boolean(items && itemId && found < 0)
  const nextId = current?.id
  useEffect(() => {
    if (!gone || history) return
    void navigate({
      to: "/inbox",
      search: nextId ? { item: nextId } : {},
      replace: true,
    })
  }, [gone, history, navigate, nextId])

  const detail = Boolean(current && itemId)
  return (
    <main className="flex h-full min-h-0 bg-background">
      <aside
        aria-label="Inbox"
        className={cn(
          "min-h-0 w-full shrink-0 flex-col md:flex md:w-80 md:border-r md:border-border/60",
          detail ? "hidden" : "flex"
        )}
      >
        <SwipeTabs
          panes
          label="Inbox"
          value={history ? "history" : "needs"}
          onValueChange={(value) =>
            void navigate({
              to: "/inbox",
              search: value === "history" ? { view: "history" } : {},
              replace: true,
            })
          }
          tabs={[
            {
              value: "needs",
              label: "Needs You",
              content: (
                <Waiting
                  query={pending}
                  currentId={narrow ? undefined : current?.id}
                  onOpen={(id) => open(id, !narrow)}
                />
              ),
            },
            { value: "history", label: "History", content: <History /> },
          ]}
        />
      </aside>
      <section
        aria-label="Open item"
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col md:flex",
          detail ? "flex" : "hidden"
        )}
      >
        {current && items ? (
          <>
            <div className="flex h-12 shrink-0 items-center gap-1 px-2 md:hidden">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Back to Inbox"
                onClick={() => open(undefined, true)}
              >
                <ChevronLeft />
              </Button>
              <span className="flex-1 text-center text-[0.8125rem] text-muted-foreground tabular-nums">
                {items.length > 1 && `${at + 1} of ${items.length}`}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Previous"
                disabled={at < 1}
                onClick={() => open(items[at - 1]!.id, true)}
              >
                <ArrowUp />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                aria-label="Next"
                disabled={at >= items.length - 1}
                onClick={() => open(items[at + 1]!.id, true)}
              >
                <ArrowDown />
              </Button>
            </div>
            <Detail
              key={detailKey(current)}
              item={current}
              onUndone={() => open(current.id, true)}
            />
          </>
        ) : (
          items && <CaughtUp />
        )}
      </section>
    </main>
  )
}

/** The next question in a thread opens fresh, not with the last one's text. */
const detailKey = (item: PendingItem) =>
  item.kind === "threadRequest" ? item.messageId : pendingKey(item)

function Pane({ children }: { children: ReactNode }) {
  const fade = useScrollFade<HTMLDivElement>()
  return (
    <div
      ref={fade}
      className="scroll-fade min-h-0 flex-1 overflow-y-auto overscroll-contain"
    >
      {children}
    </div>
  )
}

function CaughtUp() {
  return (
    <div
      role="status"
      className="flex h-full flex-1 flex-col items-center justify-center gap-3.5 px-6 py-16 text-center"
    >
      <span className="flex size-14 items-center justify-center rounded-full bg-success/13 text-success">
        <Check className="size-6" />
      </span>
      <span className="text-lg font-semibold text-foreground">
        You’re all caught up
      </span>
    </div>
  )
}

function Rows({
  query,
  empty,
  row,
}: {
  query: Pick<
    ReturnType<typeof usePending>,
    "data" | "isPending" | "isError" | "refetch"
  >
  empty: ReactNode
  row: (item: PendingItem) => ReactNode
}) {
  if (query.isPending)
    return (
      <div className="space-y-5 p-4" aria-busy="true">
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex gap-3">
            <Skeleton className="size-9 rounded-full" />
            <Skeleton className="h-14 flex-1" />
          </div>
        ))}
      </div>
    )
  if (query.isError && !query.data)
    return (
      <p className="p-4 text-sm text-muted-foreground">
        Couldn’t load your Inbox.{" "}
        <button
          type="button"
          className="cursor-pointer text-primary-text hover:underline"
          onClick={() => void query.refetch()}
        >
          Try again
        </button>
      </p>
    )
  const items = (query.data as PendingResult).items
  if (items.length === 0) return empty
  return <Pane>{<ul>{items.map(row)}</ul>}</Pane>
}

function Waiting({
  query,
  currentId,
  onOpen,
}: {
  query: ReturnType<typeof usePending>
  currentId?: string
  onOpen: (id: string) => void
}) {
  const nameOf = useActorName()
  return (
    <Rows
      query={query}
      // Beside the list on a wide screen; the open item's side says it.
      empty={
        <div className="flex flex-1 md:hidden">
          <CaughtUp />
        </div>
      }
      row={(item) => (
        <li key={item.id}>
          <button
            type="button"
            aria-current={item.id === currentId}
            onClick={() => onOpen(item.id)}
            className={cn(
              rowClass,
              item.id === currentId &&
                "bg-surface-selected hover:bg-surface-selected"
            )}
          >
            <ItemSummary item={item} nameOf={nameOf} />
          </button>
        </li>
      )}
    />
  )
}

function History() {
  const nameOf = useActorName()
  return (
    <Rows
      query={useInboxHistory()}
      empty={
        <p className="px-6 py-16 text-center text-sm text-muted-foreground">
          What you answer stays here for 30 days.
        </p>
      }
      row={(item) => (
        <li key={item.id}>
          <ItemLink item={item} className={rowClass}>
            <HistoryRow item={item} nameOf={nameOf} />
          </ItemLink>
        </li>
      )}
    />
  )
}

function HistoryRow({
  item,
  nameOf,
}: {
  item: PendingItem
  nameOf: (actor: ActivityActor) => string
}) {
  const { actor, who, place } = itemWords(item, nameOf)
  const set = item.kind === "threadRequest" ? item.question : undefined
  const outcome =
    "outcome" in item && item.outcome === "answered" ? "Answered" : "Closed"
  const lines = set?.questions.map((question, index) => ({
    title: question.question,
    answer: answerText(question, set.answers?.[index]),
  })) ?? [{ title: place ?? "", answer: "" }]
  return (
    <>
      <ItemAvatar item={item} actor={actor} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
          <span className="max-w-[60%] shrink-0 truncate font-semibold text-foreground">
            {who}
          </span>
          <span className="min-w-0 flex-1 truncate">{set && place}</span>
          <span className="shrink-0">{shortWhen(item.at)}</span>
        </span>
        {lines.map(({ title, answer }, index) => (
          <span key={index} className="mt-0.5 block">
            <span className="line-clamp-2 text-[0.9375rem] leading-[1.3125rem] font-medium break-words text-foreground">
              {title}
            </span>
            <span className="mt-0.5 flex items-start gap-1.5 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
              {answer && (
                <CornerUpLeft aria-hidden className="mt-0.5 size-3 shrink-0" />
              )}
              <span className="line-clamp-2 break-words">
                {answer || outcome}
              </span>
            </span>
          </span>
        ))}
      </span>
    </>
  )
}

function Detail({
  item,
  onUndone,
}: {
  item: PendingItem
  /** Shows it again when what closed it is undone. */
  onUndone: () => void
}) {
  return (
    <Pane>
      <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col px-5 pt-2 pb-6 md:min-h-0 md:px-7 md:pt-8 md:pb-10">
        {answeredHere(item) ? (
          <Asked item={item} onUndone={onUndone} />
        ) : (
          <Notice item={item} />
        )}
      </div>
    </Pane>
  )
}

function From({ item, children }: { item: PendingItem; children?: ReactNode }) {
  const nameOf = useActorName()
  const { actor, who, place } = itemWords(item, nameOf)
  return (
    <div className="flex items-center gap-2.5">
      <ItemAvatar item={item} actor={actor} />
      <div className="min-w-0 flex-1 text-sm leading-[1.125rem]">
        <p className="truncate font-semibold text-foreground">{who}</p>
        {place && (
          <ItemLink
            item={item}
            className="block max-w-full truncate text-[0.8125rem] text-muted-foreground outline-none hover:text-primary-text focus-visible:ring-2 focus-visible:ring-ring"
          >
            {place}
          </ItemLink>
        )}
      </div>
      {children}
    </div>
  )
}

/** Something that ends where it is acted on, such as an agent to approve. */
function Notice({ item }: { item: PendingItem }) {
  const nameOf = useActorName()
  const { title, opens } = itemWords(item, nameOf)
  return (
    <>
      <From item={item} />
      <h2 className="mt-5 font-display text-[1.625rem] leading-[1.2] font-semibold tracking-tight text-balance">
        {title}
      </h2>
      <div className="mt-5">
        <ItemLink item={item} className={buttonVariants()}>
          {opens}
        </ItemLink>
      </div>
    </>
  )
}

const locationOf = (item: { spaceId: string | null }): ThreadLocation =>
  item.spaceId
    ? { kind: "space", spaceId: item.spaceId }
    : { kind: "worktable" }

/** Unsent replies, kept while the app is open: Undo and Back find them. */
const replies = new Map<string, string>()

/** Someone's question or message, answered or let go in place. */
function Asked({ item, onUndone }: { item: Asked; onUndone: () => void }) {
  const nameOf = useActorName()
  const queryClient = useQueryClient()
  const showPosted = useShowPosted()
  const box = useRef<HTMLTextAreaElement>(null)
  const key = pendingKey(item)
  const draftKey = detailKey(item)
  const [reply, writeReply] = useState(() => replies.get(draftKey) ?? "")
  const setReply = (text: string) => {
    replies.set(draftKey, text)
    writeReply(text)
  }
  const who = nameOf(item.from)
  const questions = useQuestions(
    item.kind === "threadRequest" && item.question
      ? {
          location: locationOf(item),
          threadId: item.threadId,
          messageId: item.messageId,
          asker: who,
          set: item.question,
          onUndone,
        }
      : undefined
  )
  const drop = () =>
    dropPending(queryClient, (other) => pendingKey(other) === key)

  const letGo = () =>
    holdSend({
      closes: [key],
      undone: onUndone,
      said: questions ? "Dismissed" : "Done",
      send: async () => {
        try {
          await finishPending(item.id, undefined, item.at)
        } catch (error) {
          // Answered or taken back since: it is closed all the same.
          if (!(error instanceof HttpError && error.status === 404)) throw error
        }
        await drop()
      },
    })

  const sendReply = () => {
    const body = reply.trim()
    if (!body) return
    const idempotencyKey = createClientId("inbox-reply")
    const sendComment =
      item.kind === "commentRequest" &&
      prepareReply(item.spaceId, item.annotationId, body, idempotencyKey)
    holdSend({
      closes: [key],
      undone: onUndone,
      said: `Sent to ${who}`,
      send: async () => {
        if (item.kind === "threadRequest") {
          await showPosted(
            await postThreadReply(locationOf(item), item.threadId, {
              body,
              idempotencyKey,
              // What they read, whatever has come since.
              inReplyTo: item.excerptMessageId ?? item.messageId,
              // A reply asks an agent to go on, and asks a person nothing.
              ...(item.from.kind === "agent"
                ? { to: item.from.id }
                : { responseIdentityId: null }),
            })
          )
        } else if (sendComment) await sendComment()
        replies.delete(draftKey)
        await drop()
      },
    })
  }

  return (
    <div className="flex flex-1 flex-col">
      <From item={item}>
        <Button variant="ghost" size="sm" onClick={letGo}>
          {questions ? "Dismiss" : "Done"}
        </Button>
      </From>
      {questions ? (
        <div
          key={questions.step}
          className="flex flex-1 animate-in flex-col duration-200 fade-in-0 slide-in-from-right-6 motion-reduce:animate-none md:flex-none"
        >
          <QuestionCard questions={questions} note={questions.text} />
          <div className="mt-2.5">
            <Composer
              ref={box}
              layout="chat"
              placement="inline"
              value={questions.text}
              onChange={questions.setText}
              onSubmit={() => questions.answer({ text: questions.text.trim() })}
              pending={false}
              maxLength={10_000}
              placeholder={answerPlaceholder(questions.question)}
              label="Write your answer"
              sendLabel="Send answer"
            />
            {questions.text.trim() && <NoteHint questions={questions} />}
          </div>
        </div>
      ) : (
        <>
          <Words item={item} />
          <div className="min-h-5 flex-1 md:flex-none" />
          <Composer
            ref={box}
            layout="chat"
            placement="inline"
            value={reply}
            onChange={setReply}
            onSubmit={sendReply}
            pending={false}
            placeholder={`Reply to ${who}`}
            label="Write a reply"
            sendLabel="Send reply"
          />
        </>
      )}
    </div>
  )
}

/** What they wrote. A long message is read whole once it is open. */
function Words({ item }: { item: Asked }) {
  const cut = item.kind === "threadRequest" && item.excerpt.endsWith("…")
  const messageId =
    item.kind === "threadRequest"
      ? (item.excerptMessageId ?? item.messageId)
      : undefined
  const { data } = useQuery({
    queryKey: ["thread-message", messageId],
    queryFn: () =>
      item.kind === "threadRequest" && messageId
        ? readThreadMessage(locationOf(item), item.threadId, messageId)
        : null,
    enabled: cut,
    staleTime: Infinity,
  })
  return (
    <p className="mt-5 text-[1.0625rem] leading-[1.65rem] break-words whitespace-pre-line text-foreground">
      {data ? markdownPlainText(data.message.body) : item.excerpt}
    </p>
  )
}
