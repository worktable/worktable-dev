import { useNavigate } from "@tanstack/react-router"
import { ChevronRight, ChevronUp } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { PendingItem } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  aboveKeyboard,
  Drawer,
  DrawerContent,
  DrawerTitle,
} from "@worktable/ui/components/drawer"
import { Popover, PopoverContent } from "@worktable/ui/components/popover"
import { cn } from "@worktable/ui/lib/utils"
import { ItemDetail } from "@/components/inbox/item-detail"
import { ItemPlace } from "@/components/inbox/item-place"
import {
  detailKey,
  pendingKey,
  skillChangeKey,
  usePending,
} from "@/lib/activity"
import { useIsMobile } from "@/hooks/use-mobile"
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
  const narrow = useIsMobile()
  const [open, setOpen] = useState(false)
  const bar = useRef<HTMLElement>(null)
  /** Where a finger came down, to pull the drawer up from here. */
  const from = useRef<number>(undefined)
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
  if (!item) return null
  const { who, title } = itemWords(item, nameOf)
  const choices = questions?.question.choices
  const only =
    set?.questions.length === 1 && choices?.length === 1
      ? choices[0]
      : undefined
  const next = items[at + 1] ?? items[at - 1]
  const choose = () => {
    const text = questions!.text.trim()
    questions!.answer({ choice: 0, ...(text ? { text } : {}) })
  }
  const answer = (
    <ItemPlace value={{ over: path }}>
      <ItemDetail key={detailKey(item)} item={item} onUndone={() => go(item)} />
    </ItemPlace>
  )
  return (
    <section
      ref={bar}
      aria-label="From your Inbox"
      onClickCapture={carry}
      className={cn(
        "relative z-20 shrink-0 border-t border-border bg-background px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-2 print:hidden",
        // The top of the drawer it opens.
        "rounded-t-2xl md:rounded-none",
        // Out of the way of someone writing in the Doc.
        "[body[data-keyboard-open]_&]:hidden"
      )}
      onTouchStart={(event) => {
        from.current = event.touches[0]?.clientY
      }}
      onTouchMove={(event) => {
        const y = event.touches[0]?.clientY
        if (from.current === undefined || y === undefined) return
        if (from.current - y < 16) return
        from.current = undefined
        setOpen(true)
      }}
    >
      <span
        aria-hidden
        className="mx-auto mb-1.5 block h-1 w-9 rounded-full bg-border md:hidden"
      />
      <div className="mx-auto flex max-w-2xl items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-ml-2 flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-left outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="min-w-0 flex-1">
            <span className="hidden truncate text-xs text-muted-foreground md:block">
              {who}
            </span>
            <span className="line-clamp-2 text-[0.9375rem] leading-5 font-medium break-words md:line-clamp-1 md:text-sm">
              {title}
            </span>
          </span>
          <ChevronUp
            aria-hidden
            className={cn(
              "hidden size-4 shrink-0 text-muted-foreground transition-transform md:block",
              open && "rotate-180"
            )}
          />
        </button>
        {(narrow || !open) && (
          <Button
            className="h-11"
            onClick={() => (only ? choose() : setOpen(true))}
          >
            {only ? only.label : itemVerb({ kind: item.kind, question: set })}
          </Button>
        )}
        {next && (
          <Button
            variant="ghost"
            size="icon"
            className="-mr-2 size-11 rounded-full press-row"
            aria-label="Next in Inbox"
            title="Next in Inbox"
            onClick={() => go(next)}
          >
            <ChevronRight className="size-6" />
          </Button>
        )}
      </div>
      {narrow ? (
        <Drawer
          open={open}
          onOpenChange={setOpen}
          repositionInputs={false}
          fixed
        >
          <DrawerContent aria-describedby={undefined} style={aboveKeyboard()}>
            <DrawerTitle className="sr-only">{title}</DrawerTitle>
            {answer}
          </DrawerContent>
        </Drawer>
      ) : (
        <Popover
          open={open}
          onOpenChange={(open, { event }) => {
            // What is in the bar closes it itself.
            if (!bar.current?.contains(event.target as Node)) setOpen(open)
          }}
        >
          <PopoverContent
            anchor={bar}
            side="top"
            sideOffset={10}
            aria-label={title}
            className="flex max-h-[70dvh] w-[42rem] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden rounded-2xl p-0"
          >
            {answer}
          </PopoverContent>
        </Popover>
      )}
    </section>
  )
}
