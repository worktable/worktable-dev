import { useNavigate } from "@tanstack/react-router"
import { ChevronRight, ChevronUp } from "lucide-react"
import { useEffect, useState, useSyncExternalStore } from "react"
import type { PendingItem } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { cn } from "@worktable/ui/lib/utils"
import { ItemDetail } from "@/components/inbox/item-detail"
import { ItemPlace } from "@/components/inbox/item-place"
import {
  detailKey,
  pendingKey,
  skillChangeKey,
  usePending,
} from "@/lib/activity"
import { closedHere } from "@/lib/held-send"
import { useCarryItem } from "@/lib/inbox-carry"
import { itemVerb, itemWords, skillChanges } from "@/lib/inbox-words"
import { useActorName } from "@/lib/queries"
import { useQuestions } from "@/lib/questions"

/** Whether an item that is gone was finished here, not on another screen. */
function closedBy(item: PendingItem, closed: ReadonlySet<string>) {
  return (
    closed.has(pendingKey(item)) ||
    (item.kind === "threadRequest" && closed.has(item.messageId)) ||
    (item.kind === "skillProposal" &&
      skillChanges(item).every((change) => closed.has(skillChangeKey(change))))
  )
}

/**
 * Under a Doc that was opened from the Inbox: what is asked about it, the
 * answer in one press where there is only one, and the way to the next thing.
 */
export default function InboxBar({ id, path }: { id: string; path: string }) {
  const navigate = useNavigate()
  const nameOf = useActorName()
  const closed = useSyncExternalStore(closedHere.subscribe, closedHere.get)
  const items = usePending().data?.items ?? []
  const [open, setOpen] = useState(false)
  const carry = useCarryItem(id)
  const at = items.findIndex((item) => item.id === id)
  const item = items[at]
  const [was, keep] = useState<{ item: PendingItem; at: number }>()
  if (item && (was?.item !== item || was.at !== at)) keep({ item, at })
  const go = (to?: PendingItem) =>
    void navigate({ to: "/inbox", search: to ? { item: to.id } : {} })
  // Finished from here, so on to the next. Finished somewhere else, the Doc
  // someone is reading stays.
  const done = !item && was !== undefined && closedBy(was.item, closed)
  useEffect(() => {
    if (done) go(items[was!.at] ?? items[was!.at - 1])
  }, [done])
  const set = item?.kind === "threadRequest" ? item.question : undefined
  const questions = useQuestions(
    item?.kind === "threadRequest" && set
      ? {
          location: item.spaceId
            ? { kind: "space", spaceId: item.spaceId }
            : { kind: "worktable" },
          threadId: item.threadId,
          messageId: item.messageId,
          asker: nameOf(item.from),
          set,
          onUndone: () => go(item),
        }
      : undefined
  )
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) setOpen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])
  if (!item) return null
  const { who, title } = itemWords(item, nameOf)
  const choices = questions?.question.choices
  const only =
    set?.questions.length === 1 && choices?.length === 1
      ? choices[0]
      : undefined
  const next = items[at + 1] ?? items[at - 1]
  return (
    <section
      aria-label="From your Inbox"
      onClickCapture={carry}
      className={cn(
        "relative z-20 shrink-0 border-t border-border/60 bg-background pb-[env(safe-area-inset-bottom)] print:hidden",
        // Out of the way of someone writing in the Doc.
        !open && "[body[data-keyboard-open]_&]:hidden"
      )}
    >
      {open && (
        <ItemPlace value={{ over: path }}>
          <div className="absolute right-0 bottom-full left-0 mx-auto flex max-h-[min(36rem,70dvh)] w-full max-w-2xl animate-in flex-col overflow-hidden rounded-t-2xl border border-b-0 border-border bg-background shadow-2xl duration-200 fade-in-0 slide-in-from-bottom-4 motion-reduce:animate-none">
            <ItemDetail
              key={detailKey(item)}
              item={item}
              onUndone={() => go(item)}
            />
          </div>
        </ItemPlace>
      )}
      <div className="mx-auto flex max-w-2xl items-center gap-2 px-4 py-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0">
            <span className="block truncate text-xs text-muted-foreground">
              {who}
            </span>
            <span className="line-clamp-2 text-sm leading-[1.125rem] font-medium break-words">
              {title}
            </span>
          </span>
          <ChevronUp
            aria-hidden
            className={cn(
              "size-4 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-180"
            )}
          />
        </button>
        {!open && (
          <Button
            className="h-11"
            onClick={() =>
              only ? questions!.answer({ choice: 0 }) : setOpen(true)
            }
          >
            {only ? only.label : itemVerb({ kind: item.kind, question: set })}
          </Button>
        )}
        {next && (
          <Button
            variant="ghost"
            size="icon"
            className="size-11"
            aria-label="Next in Inbox"
            title="Next in Inbox"
            onClick={() => go(next)}
          >
            <ChevronRight />
          </Button>
        )}
      </div>
    </section>
  )
}
