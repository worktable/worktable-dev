import { useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronDown } from "lucide-react"
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import type { PendingItem, PendingSkillChange } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Checkbox } from "@worktable/ui/components/checkbox"
import { Skeleton } from "@worktable/ui/components/skeleton"
import { cn } from "@worktable/ui/lib/utils"
import { Asks, Context, ItemFrame } from "@/components/inbox/item-frame"
import { SkillText } from "@/components/library/skill-text"
import { activityQueryKeys, dropPending, skillChangeKey } from "@/lib/activity"
import { holdSend } from "@/lib/held-send"
import { HttpError, fetchJSON } from "@/lib/http"
import { itemWords, skillChanges, skillTally } from "@/lib/inbox-words"
import { libraryQueryKey } from "@/lib/library"
import {
  decidedText,
  decisionLabel,
  decisionOf,
  groupsOf,
  saysMore,
  sharedReason,
  textOf,
  type SkillChangeText,
} from "@/lib/skill-review"

type Item = Extract<PendingItem, { kind: "skillProposal" }>

/** What is unticked, kept while the app is open: Undo and Back find it. */
const unticked = new Set<string>()

/**
 * Everything one agent proposes for the Library, decided together: each
 * change can be unticked, and one button does the rest.
 */
export function SkillJob({
  item,
  onUndone,
}: {
  item: Item
  onUndone: () => void
}) {
  const queryClient = useQueryClient()
  // What joins while this is open waits its turn: nobody has read it here.
  const all = skillChanges(item)
  const [opened, open] = useState(() => new Set(all.map(skillChangeKey)))
  const read = all.filter((change) => opened.has(skillChangeKey(change)))
  // Those are decided, so it is the turn of the rest.
  if (!read.length) open(new Set(all.map(skillChangeKey)))
  const changes = read.length ? read : all
  const job = { ...item, changes }
  const only = changes.length === 1 ? changes[0]! : undefined
  const [, redraw] = useState(0)
  const tick = (change: PendingSkillChange, on: boolean) => {
    if (on) unticked.delete(change.entryId)
    else unticked.add(change.entryId)
    redraw((count) => count + 1)
  }
  const approved = changes.filter(({ entryId }) => !unticked.has(entryId))
  const discarded = changes.filter((change) => !approved.includes(change))
  const texts = useQuery({
    queryKey: [
      ...libraryQueryKey,
      "proposals",
      item.agentId,
      changes.map(skillChangeKey).join(),
    ],
    queryFn: async () => {
      const { texts } = await fetchJSON<{ texts: SkillChangeText[] }>(
        `/api/library/proposals/${encodeURIComponent(item.agentId ?? "")}`
      )
      return new Map(texts.map((text) => [skillChangeKey(text), text]))
    },
    staleTime: Infinity,
    // What was read stays while one more change joins the others.
    placeholderData: (previous) => previous,
  })
  const decide = (yes: PendingSkillChange[], no: PendingSkillChange[]) => {
    const closes = changes.map(skillChangeKey)
    holdSend({
      closes,
      undone: () => {
        open(opened)
        onUndone()
      },
      said: decidedText(yes.length, no.length),
      send: async () => {
        try {
          await fetchJSON("/api/library/proposals", {
            method: "POST",
            body: JSON.stringify(decisionOf(yes, no)),
            keepalive: true,
          })
        } catch (error) {
          // Something changed since: show it as it is now.
          if (error instanceof HttpError && error.status === 409)
            void queryClient.invalidateQueries({
              queryKey: activityQueryKeys.pending,
            })
          throw error
        }
        await dropPending(queryClient, closes)
        void queryClient.invalidateQueries({
          queryKey: libraryQueryKey,
          exact: true,
        })
      },
    })
  }
  const { title } = itemWords(job, (actor) => actor.name ?? "")
  const tally = skillTally(job)
  const shared = sharedReason(changes)
  const details = (change: PendingSkillChange) => (
    <Details
      change={change}
      text={texts.data?.get(skillChangeKey(change))}
      failed={texts.isError}
      whole={Boolean(only)}
    />
  )
  return (
    <ItemFrame
      item={item}
      aside={{
        label: only ? "Discard" : "Discard All",
        run: () => decide([], changes),
      }}
      pinned
      footer={
        <Button
          size="lg"
          className="w-full"
          onClick={() => decide(approved, discarded)}
        >
          {decisionLabel(approved.length, discarded.length)}
        </Button>
      }
    >
      <Asks>{title}</Asks>
      {tally && <Context>{tally}</Context>}
      {shared && <Context>{shared}</Context>}
      {only ? (
        <div className="mt-5">{details(only)}</div>
      ) : (
        groupsOf(changes).map((group) => (
          <section key={group.title} className="mt-6">
            <h3 className="text-[0.9375rem] font-semibold text-foreground">
              {group.title}
            </h3>
            {!shared && group.reason && (
              <p className="mt-0.5 text-[0.8125rem] leading-[1.125rem] text-muted-foreground">
                {group.reason}
              </p>
            )}
            <ul className="mt-2 divide-y divide-border/70 overflow-hidden rounded-2xl card-surface">
              {group.changes.map((change) => (
                <Row
                  key={change.entryId}
                  change={change}
                  on={approved.includes(change)}
                  onTick={(on) => tick(change, on)}
                  reason={shared || group.reason ? undefined : change.reason}
                >
                  {details(change)}
                </Row>
              ))}
            </ul>
          </section>
        ))
      )}
    </ItemFrame>
  )
}

function Row({
  change,
  on,
  onTick,
  reason,
  children,
}: {
  change: PendingSkillChange
  on: boolean
  onTick: (on: boolean) => void
  reason?: string
  children: React.ReactNode
}) {
  // What agents would newly read is in view without asking for it.
  const [open, setOpen] = useState(saysMore(change))
  const title = change.skillTitle ?? change.skillName
  return (
    <li>
      <div className="flex items-start">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 py-3 pl-3.5">
          <Checkbox
            checked={on}
            onCheckedChange={(next) => onTick(next === true)}
            className="mt-px"
          />
          <span className="min-w-0 flex-1">
            <span
              className={cn(
                "block text-[0.9375rem] leading-5 font-medium break-words text-foreground",
                !on && "text-muted-foreground line-through"
              )}
            >
              {title}
            </span>
            {(change.change === "add" || change.change === "update") && (
              <span className="mt-0.5 block text-[0.8125rem] leading-[1.125rem] break-words text-muted-foreground">
                {change.libraryLabel}
              </span>
            )}
            {reason && (
              <span className="mt-1 block text-[0.8125rem] leading-[1.125rem] break-words text-reading-foreground">
                {reason}
              </span>
            )}
          </span>
        </label>
        <Button
          variant="ghost"
          size="icon"
          className="m-1 text-muted-foreground aria-expanded:bg-transparent"
          aria-expanded={open}
          aria-label={`Show ${title}`}
          onClick={() => setOpen(!open)}
        >
          <ChevronDown
            className={cn("transition-transform", open && "rotate-180")}
          />
        </Button>
      </div>
      {open && <div className="px-3.5 pb-3.5">{children}</div>}
    </li>
  )
}

/** When agents would use it, and what they would read. */
function Details({
  change,
  text,
  failed,
  whole,
}: {
  change: PendingSkillChange
  text?: SkillChangeText
  failed: boolean
  whole: boolean
}) {
  const parts = useMemo(() => text && textOf(change, text), [change, text])
  const before =
    text?.description && text.description !== change.description
      ? text.description
      : undefined
  return (
    <>
      <p className="mb-2.5 text-[0.8125rem] leading-[1.25rem] break-words text-muted-foreground">
        {before && change.change !== "remove" ? (
          <>
            <span className="line-through decoration-destructive/40">
              {before}
            </span>{" "}
            <span className="text-foreground">{change.description}</span>
          </>
        ) : (
          change.description
        )}
      </p>
      {parts ? (
        <Clip whole={whole}>
          <SkillText parts={parts} />
        </Clip>
      ) : parts === null || failed ? (
        <p className="text-sm text-muted-foreground">
          Couldn’t read this skill.
        </p>
      ) : (
        <Skeleton className="h-24 w-full rounded-xl" />
      )}
    </>
  )
}

/** A long text shows how it begins until it is asked for. */
function Clip({
  whole,
  children,
}: {
  whole: boolean
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [state, set] = useState<"fits" | "cut" | "all">(whole ? "all" : "cut")
  useLayoutEffect(() => {
    const box = ref.current
    if (box && state === "cut" && box.scrollHeight <= box.clientHeight + 8)
      set("fits")
  }, [state])
  return (
    <div className="rounded-xl bg-surface-inset px-3.5 py-3">
      <div
        ref={ref}
        className={cn(
          "overflow-hidden",
          state === "cut" &&
            "max-h-48 [mask-image:linear-gradient(to_bottom,black_70%,transparent)]"
        )}
      >
        {children}
      </div>
      {state === "cut" && (
        <Button
          variant="link"
          size="sm"
          className="mt-1 h-auto px-0"
          onClick={() => set("all")}
        >
          Show All
        </Button>
      )}
    </div>
  )
}
