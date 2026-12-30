import { getRouteApi } from "@tanstack/react-router"
import { Check, ChevronLeft, CornerUpLeft } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  answerText,
  type ActivityActor,
  type PendingItem,
  type PendingResult,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Skeleton } from "@worktable/ui/components/skeleton"
import { SwipeTabs } from "@worktable/ui/components/swipe-tabs"
import { useSwipe } from "@worktable/ui/hooks/use-swipe"
import { cn } from "@worktable/ui/lib/utils"
import {
  ItemAvatar,
  ItemLink,
  ItemSummary,
} from "@/components/inbox/inbox-item"
import { ItemDetail } from "@/components/inbox/item-detail"
import { Pane } from "@/components/inbox/item-frame"
import { ItemPlace } from "@/components/inbox/item-place"
import { detailKey, useInboxHistory, usePending } from "@/lib/activity"
import { shortWhen } from "@/lib/activity-format"
import { justHeld } from "@/lib/held-send"
import { useCarryItem } from "@/lib/inbox-carry"
import { itemWords, skillChanges } from "@/lib/inbox-words"
import { useFolderColumnFits } from "@/lib/list-beside"
import { useActorName } from "@/lib/queries"
import { decidedText } from "@/lib/skill-review"

const route = getRouteApi("/inbox")

const rowClass =
  "flex w-full cursor-pointer items-start gap-3 border-b border-border/70 px-4 py-3.5 text-left outline-none transition-colors hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"

/**
 * What waits on the reader. On a wide screen the list stays beside the one
 * that is open; on a phone or a small tablet they take turns.
 */
export function InboxPage() {
  const { view, item: itemId } = route.useSearch()
  const history = view === "history"
  const navigate = route.useNavigate()
  const narrow = !useFolderColumnFits()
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
  const step = (to: number) => {
    const item = items?.[to]
    return item && (() => open(item.id, true))
  }
  // Up and Down go through the list, unless the person is writing or
  // something is open on top.
  useEffect(() => {
    if (narrow || history) return
    const onKey = (event: KeyboardEvent) => {
      const go =
        event.key === "ArrowDown"
          ? step(at + 1)
          : event.key === "ArrowUp"
            ? step(at - 1)
            : undefined
      if (
        !go ||
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        (event.target as HTMLElement | null)?.closest(
          "input, textarea, select, [contenteditable=true], [role=tablist]"
        ) ||
        document.querySelector("[role=dialog]:not([inert]), [role=menu]")
      )
        return
      event.preventDefault()
      go()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  })
  const { track, moving, handlers } = useSwipe({
    at: current?.id ?? "",
    previous: step(at - 1),
    next: step(at + 1),
    can: letsSwipe,
  })
  const carry = useCarryItem(current?.id)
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
          "min-h-0 shrink-0 flex-col",
          narrow ? "w-full" : "w-80 border-r border-border/60",
          narrow && detail ? "hidden" : "flex"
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
                  narrow={narrow}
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
        onClickCapture={(event) => {
          if (justHeld()) {
            event.preventDefault()
            event.stopPropagation()
          } else carry(event)
        }}
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col",
          narrow && !detail ? "hidden" : "flex"
        )}
      >
        {current && items ? (
          <>
            {narrow && (
              <div className="flex h-12 shrink-0 items-center gap-1 px-2">
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-11"
                  aria-label="Back to Inbox"
                  onClick={() => open(undefined, true)}
                >
                  <ChevronLeft />
                </Button>
                <span className="mr-11 flex-1 text-center text-[0.8125rem] text-muted-foreground tabular-nums">
                  {items.length > 1 && `${at + 1} of ${items.length}`}
                </span>
              </div>
            )}
            <div
              {...handlers}
              className="flex min-h-0 flex-1 touch-pan-y touch-pinch-zoom overflow-hidden"
            >
              <div ref={track} className="relative flex min-w-0 flex-1">
                {(moving ? [at - 1, at, at + 1] : [at]).map((place) => {
                  const item = items[place]
                  return (
                    item && (
                      <div
                        key={detailKey(item)}
                        inert={place !== at}
                        className={cn(
                          "flex min-h-0 min-w-0 flex-col",
                          place === at ? "flex-1" : "absolute inset-y-0 w-full",
                          place < at && "right-full",
                          place > at && "left-full"
                        )}
                      >
                        <ItemPlace
                          value={{
                            steps:
                              narrow && items.length > 1
                                ? {
                                    previous: step(place - 1),
                                    next: step(place + 1),
                                  }
                                : undefined,
                          }}
                        >
                          <ItemDetail
                            item={item}
                            onUndone={() => open(item.id, true)}
                          />
                        </ItemPlace>
                      </div>
                    )
                  )
                })}
              </div>
            </div>
          </>
        ) : (
          items && <CaughtUp />
        )}
      </section>
    </main>
  )
}

/** A finger where someone is writing moves the cursor. */
const letsSwipe = (target: Element) =>
  !document.body.hasAttribute("data-keyboard-open") &&
  !target.closest("textarea:focus, input:focus")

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
  narrow,
  currentId,
  onOpen,
}: {
  query: ReturnType<typeof usePending>
  narrow: boolean
  currentId?: string
  onOpen: (id: string) => void
}) {
  const nameOf = useActorName()
  const at = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // Newer browsers answer with a promise, which is no way to clean up.
    void at.current?.scrollIntoView({ block: "nearest" })
    // The keys move through the list, so the ring goes along.
    if (at.current?.closest("ul")?.contains(document.activeElement))
      at.current.focus({ preventScroll: true })
  }, [currentId])
  return (
    <Rows
      query={query}
      // Beside the list on a wide screen; the open item's side says it.
      empty={
        narrow && (
          <div className="flex flex-1">
            <CaughtUp />
          </div>
        )
      }
      row={(item) => (
        <li key={item.id}>
          <button
            ref={item.id === currentId ? at : undefined}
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
  const { actor, who, place, title } = itemWords(item, nameOf)
  const set = item.kind === "threadRequest" ? item.question : undefined
  const outcome =
    "outcome" in item && item.outcome === "answered" ? "Answered" : "Closed"
  const skills = item.kind === "skillProposal" ? skillChanges(item) : undefined
  const approved = skills?.filter((change) => change.approved).length ?? 0
  const lines = set?.questions.map((question, index) => ({
    title: question.question,
    answer: answerText(question, set.answers?.[index]),
  })) ?? [
    skills
      ? { title, answer: decidedText(approved, skills.length - approved) }
      : { title: place ?? "", answer: "" },
  ]
  return (
    <>
      <ItemAvatar item={item} actor={actor} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-1.5 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
          <span className="max-w-[60%] shrink-0 truncate font-semibold text-foreground">
            {who}
          </span>
          <span className="min-w-0 flex-1 truncate">
            {(set || skills) && place}
          </span>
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
