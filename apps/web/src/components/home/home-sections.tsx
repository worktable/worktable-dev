import { Link } from "@tanstack/react-router"
import {
  Check,
} from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { HelpIcon, TipCard } from "@/components/help/help"
import type { PendingItem } from "@worktable/types"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import {
  MoreButton,
  Reveal,
  sectionHeading,
  Tip,
} from "@/components/home/home-cards"
import { ItemLink, ItemSummary } from "@/components/inbox/inbox-item"
import { useMarkPendingDone, usePending } from "@/lib/activity"
import { answeredHere } from "@/lib/inbox-words"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import { leave, showTopOf } from "@worktable/ui/lib/motion"
import { useActorName, useSpaces } from "@/lib/queries"
import { ProgressRing } from "@/components/getting-started/progress-ring"
import { useGettingStartedShortcut } from "@/lib/setup"

const itemClass =
  "group/row relative flex items-center transition-colors hover:bg-surface-hover"

// ── Pending ────────────────────────────────────────────────

/** Pending items shown before the rest fold behind More. */
const PENDING_ROWS = 3

/**
 * One thing waiting on the reader: what is asked, by whom and where. What can
 * be answered opens in the Inbox; the rest opens where it is acted on.
 */
function PendingRow({
  item,
  inPlace,
  onDone,
}: {
  item: PendingItem
  /** Opens where it lives: the Inbox leaves out what archived Spaces hold. */
  inPlace: boolean
  /** Lets the item go without answering it. */
  onDone: (id: string, row: HTMLElement | null) => Promise<void>
}) {
  const nameOf = useActorName()
  const [leaving, setLeaving] = useState(false)
  const className =
    "flex min-w-0 flex-1 press-row items-start gap-3 rounded-[inherit] p-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
  const children = <ItemSummary item={item} nameOf={nameOf} />
  const place = (
    <ItemLink item={item} className={className}>
      {children}
    </ItemLink>
  )
  if (!answeredHere(item)) return place
  return (
    <>
      {inPlace ? (
        place
      ) : (
        <Link to="/inbox" search={{ item: item.id }} className={className}>
          {children}
        </Link>
      )}
      {/* Beside the row where nothing hovers; over its end, on hover, where
          a pointer can. */}
      <span className="mr-3.5 flex shrink-0 transition-opacity [@media(hover:hover)]:absolute [@media(hover:hover)]:right-3 [@media(hover:hover)]:bottom-3 [@media(hover:hover)]:mr-0 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:has-[:focus-visible]:opacity-100">
        <Tip label="Done">
          <button
            type="button"
            aria-label="Done"
            aria-disabled={leaving}
            onClick={(event) => {
              if (leaving) return
              setLeaving(true)
              void onDone(item.id, event.currentTarget.closest("li")).finally(
                () => setLeaving(false)
              )
            }}
            // The pad around it makes a finger's target of 44px, so a near
            // miss does not open the row.
            className={cn(
              "relative flex size-9 press-tile cursor-pointer items-center justify-center rounded-[10px] border outline-none before:absolute before:-inset-1 focus-visible:ring-2 focus-visible:ring-ring [@media(hover:hover)]:size-8",
              leaving
                ? "border-primary bg-primary text-primary-foreground"
                : "border-card-border bg-card text-muted-foreground hover:text-foreground"
            )}
          >
            <Check className="size-4" />
          </button>
        </Tip>
      </span>
    </>
  )
}

const lowerFirst = (text: string) =>
  text.charAt(0).toLowerCase() + text.slice(1)

const noChange = () => () => {}

/**
 * How tall Pending stood last time, here or in one Space. It loads on its
 * own and leads the page, so a cold load holds its place instead of moving
 * everything under it when it arrives.
 */
function usePendingHeight(spaceId?: string) {
  const key = `worktable-pending-height${spaceId ? `-${spaceId}` : ""}`
  const read = () => {
    try {
      return Number(localStorage.getItem(key)) || 0
    } catch {
      return 0
    }
  }
  const height = useSyncExternalStore(noChange, read, () => 0)
  const remember = (next: number) => {
    try {
      if (next > 0) localStorage.setItem(key, String(next))
      else localStorage.removeItem(key)
    } catch {
      // The page still loads; it only moves once when Pending arrives.
    }
  }
  return [height, remember] as const
}

/** Shown when something is waiting on the reader, or when that is unknown. */
export function PendingSection({
  spaceId,
  className,
}: {
  spaceId?: string
  className?: string
}) {
  const pending = usePending(spaceId)
  const markDone = useMarkPendingDone(spaceId)
  const done = async (id: string, row: HTMLElement | null) => {
    // The last one takes the section with it.
    const last = items.length === 1 && !gettingStarted
    const back = await leave(last ? section.current : row)
    try {
      await markDone.mutateAsync(id)
    } catch {
      toast.error("Couldn’t save. Try again.")
    } finally {
      back()
    }
  }
  const { data: spaces } = useSpaces()
  const space = spaces?.find(({ id }) => id === spaceId)
  const archived = space !== undefined && Boolean(getSpaceArchiveInfo(space))
  const [showAll, setShowAll] = useState(false)
  const items = pending.data?.items ?? []
  const failed = pending.isError && !pending.data
  // Home points to Getting Started until the person is done or unpins it.
  const shortcut = useGettingStartedShortcut(spaces)
  const gettingStarted = !spaceId && shortcut?.progress.next ? shortcut : null
  const section = useRef<HTMLElement>(null)
  const [expectedHeight, rememberHeight] = usePendingHeight(spaceId)
  const loaded = pending.data !== undefined
  useEffect(() => {
    if (loaded && !showAll) rememberHeight(section.current?.offsetHeight ?? 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- its key only
  }, [loaded, showAll, items.length, Boolean(gettingStarted), spaceId])
  if (pending.isPending && expectedHeight > 0) {
    return (
      <section
        aria-hidden
        className={cn("flex min-w-0 flex-col", className)}
        style={{ height: expectedHeight }}
      >
        <h2 className={cn(sectionHeading, "mb-2.5")}>Inbox</h2>
        <div className="flex-1 animate-pulse rounded-2xl bg-muted" />
      </section>
    )
  }
  if (items.length === 0 && !failed && !gettingStarted) return null
  // Home shows the first few and leads to the Inbox for the rest.
  const extra = spaceId ? items.length - PENDING_ROWS : 0
  const lastRow = Math.min(items.length, PENDING_ROWS) - 1
  const lastShown = gettingStarted
    ? -1
    : showAll || extra <= 0
      ? spaceId
        ? items.length - 1
        : lastRow
      : PENDING_ROWS - 1
  const row = (item: PendingItem, index: number) => (
    <li
      key={item.id}
      className={cn(
        itemClass,
        index === 0 && "rounded-t-2xl",
        index === lastShown && "rounded-b-2xl"
      )}
    >
      <PendingRow
        item={item}
        inPlace={archived}
        onDone={done}
      />
    </li>
  )
  return (
    <section
      ref={section}
      aria-labelledby="pending-heading"
      className={cn("min-w-0 scroll-mt-14", className)}
    >
      <div className="mb-2.5 flex items-center gap-1.5">
        <h2 id="pending-heading" className={sectionHeading}>
          Inbox
        </h2>
        <HelpIcon entry="pending" label="About Inbox" />
        {!spaceId && items.length > PENDING_ROWS && (
          <Link
            to="/inbox"
            className="ml-auto text-sm font-medium text-primary-text hover:underline"
          >
            See All {items.length}
          </Link>
        )}
      </div>
      {/* The first time something lands on Home. */}
      {!spaceId && (
        <TipCard
          tip="pendingMeet"
          active={items.length > 0}
          className="mb-3 max-w-xl"
        />
      )}
      {failed && !gettingStarted ? (
        <p className="text-sm text-muted-foreground">
          Couldn’t load your Inbox.{" "}
          <button
            type="button"
            className="text-primary-text hover:underline"
            onClick={() => void pending.refetch()}
          >
            Try again
          </button>
        </p>
      ) : (
        <>
          <div className="divide-y divide-border/70 rounded-2xl card-surface">
            {items.length > 0 && (
              <ul className="divide-y divide-border/70">
                {items.slice(0, PENDING_ROWS).map(row)}
              </ul>
            )}
            {extra > 0 && (
              <Reveal open={showAll}>
                <ul className="divide-y divide-border/70">
                  {items
                    .slice(PENDING_ROWS)
                    .map((item, index) => row(item, index + PENDING_ROWS))}
                </ul>
              </Reveal>
            )}
            {gettingStarted && (
              <div
                className={cn(
                  itemClass,
                  "rounded-b-2xl",
                  items.length === 0 && "rounded-t-2xl"
                )}
              >
                <Link
                  to="/spaces/$spaceId"
                  params={{ spaceId: gettingStarted.space.id }}
                  className="flex min-w-0 flex-1 items-center gap-3.5 rounded-[inherit] press-row p-3.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                >
                  <span className="flex size-9 shrink-0 items-center justify-center">
                    <ProgressRing
                      done={gettingStarted.progress.done}
                      total={gettingStarted.progress.total}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[0.9375rem] leading-[1.35rem] font-medium text-foreground">
                      {gettingStarted.space.name}
                    </span>
                    <span className="mt-0.5 line-clamp-2 text-[0.8125rem] leading-5 text-muted-foreground">
                      {gettingStarted.progress.done} of{" "}
                      {gettingStarted.progress.total} · Next:{" "}
                      {lowerFirst(gettingStarted.progress.next?.title ?? "")}
                    </span>
                  </span>
                </Link>
              </div>
            )}
          </div>
          {extra > 0 && (
            <MoreButton
              count={extra}
              open={showAll}
              onToggle={() => {
                if (showAll) showTopOf(section.current)
                setShowAll(!showAll)
              }}
              className="mt-2.5"
            />
          )}
        </>
      )}
    </section>
  )
}
