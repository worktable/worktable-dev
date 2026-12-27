import { memo, useCallback, useRef, useState } from "react"
import { Link } from "@tanstack/react-router"
import {
  defaultRangeExtractor,
  measureElement as measureRow,
  useVirtualizer,
} from "@tanstack/react-virtual"
import {
  ArchiveIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  MessageCircleIcon,
  PlusIcon,
  RotateCwIcon,
  UserRoundIcon,
  UsersRoundIcon,
} from "lucide-react"
import type { ThreadLocation, ThreadListItem } from "@worktable/types"
import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
} from "@worktable/ui/components/avatar"
import { Button } from "@worktable/ui/components/button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@worktable/ui/components/empty"
import {
  Item,
  ItemContent,
  ItemGroup,
  ItemMedia,
} from "@worktable/ui/components/item"
import { Skeleton } from "@worktable/ui/components/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@worktable/ui/components/tooltip"

import { useScrollFade } from "@/hooks/use-scroll-fade"
import type { ThreadListView } from "@/lib/thread-list-view"
import { RelativeTime } from "@/lib/time"
import { deliveryPresentation } from "@/lib/thread-presentation"
import { ThreadParticipantAvatar } from "./thread-participant-avatar"

/** Where a thread opens: the workspace list (keeping its filter) or a Space's. */
export type ThreadLinkTarget =
  | {
      to: "/threads/$"
      params: { _splat: string }
      search: {
        location: "all" | "worktable" | "space"
        spaceId?: string
        view?: "archived"
      }
    }
  | {
      to: "/spaces/$spaceId/threads/$"
      params: { spaceId: string; _splat: string }
      search: { view?: "archived" }
    }

export type ThreadLink = (
  location: ThreadLocation,
  threadId: string
) => ThreadLinkTarget

interface ThreadListProps {
  threads: ThreadListItem[]
  /** Which threads the list shows; an empty list says so in its own words. */
  view: ThreadListView
  /** Set when no thread here has a person in it but agents' threads exist. */
  onShowAgents?: () => void
  activeThreadId: string
  activeLocation: ThreadLocation
  loading: boolean
  error: boolean
  showLocations: boolean
  locationLabel: (location: ThreadLocation) => string
  threadLink: ThreadLink
  onNew: () => void
  onRetry: () => void
}

function sameLocation(left: ThreadLocation, right: ThreadLocation): boolean {
  return (
    left.kind === right.kind &&
    (left.kind === "worktable" ||
      (right.kind === "space" && left.spaceId === right.spaceId))
  )
}

export function ThreadList({
  threads,
  view,
  onShowAgents,
  activeThreadId,
  activeLocation,
  loading,
  error,
  showLocations,
  locationLabel,
  threadLink,
  onNew,
  onRetry,
}: ThreadListProps) {
  const fadeRef = useScrollFade<HTMLDivElement>()
  // The child's layout effect runs before this parent's ref is attached.
  // Pass the node through state so scroll tracking starts without a row resize.
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(
    null
  )
  const scrollRef = useCallback(
    (node: HTMLDivElement | null) => {
      setScrollElement(node)
      fadeRef(node)
      if (!node) return
      // On narrow screens an open thread hides the list, and a hidden
      // scroller loses its position. Return to it when the list shows again.
      let kept = 0
      let hidden = node.clientHeight === 0
      const keep = () => {
        if (node.clientHeight > 0) kept = node.scrollTop
      }
      const observer = new ResizeObserver(() => {
        const wasHidden = hidden
        hidden = node.clientHeight === 0
        if (wasHidden && !hidden && node.scrollTop === 0) node.scrollTop = kept
      })
      node.addEventListener("scroll", keep, { passive: true })
      observer.observe(node)
      return () => {
        node.removeEventListener("scroll", keep)
        observer.disconnect()
        setScrollElement(null)
        fadeRef(null)
      }
    },
    [fadeRef]
  )

  return (
    <div
      ref={scrollRef}
      className="scroll-fade min-h-0 flex-1 overflow-y-auto px-3 pb-5"
    >
      {loading ? (
        <ThreadListSkeleton />
      ) : error ? (
        <Empty className="min-h-72">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CircleAlertIcon />
            </EmptyMedia>
            <EmptyTitle>Could not load threads</EmptyTitle>
            <EmptyDescription>
              Check the connection and try again.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" size="sm" onClick={onRetry}>
              Retry
            </Button>
          </EmptyContent>
        </Empty>
      ) : threads.length > 0 ? (
        <TooltipProvider delay={350}>
          <ThreadRows
            scrollElement={scrollElement}
            threads={threads}
            activeThreadId={activeThreadId}
            activeLocation={activeLocation}
            showLocations={showLocations}
            locationLabel={locationLabel}
            threadLink={threadLink}
          />
        </TooltipProvider>
      ) : view === "archived" || view === "agents" ? (
        <Empty className="min-h-72">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              {view === "archived" ? <ArchiveIcon /> : <MessageCircleIcon />}
            </EmptyMedia>
            <EmptyTitle>
              {view === "archived"
                ? "No archived threads"
                : "No threads between agents"}
            </EmptyTitle>
          </EmptyHeader>
        </Empty>
      ) : (
        <Empty className="min-h-72">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MessageCircleIcon />
            </EmptyMedia>
            <EmptyTitle>No threads yet</EmptyTitle>
            {onShowAgents ? null : (
              <EmptyDescription>Start a conversation here.</EmptyDescription>
            )}
          </EmptyHeader>
          <EmptyContent className="flex-row justify-center">
            <Button
              variant="outline"
              size="sm"
              aria-label="New thread"
              title="New thread"
              onClick={onNew}
            >
              <PlusIcon />
              Thread
            </Button>
            {onShowAgents ? (
              <Button variant="ghost" size="sm" onClick={onShowAgents}>
                Show Agents
              </Button>
            ) : null}
          </EmptyContent>
        </Empty>
      )}
    </div>
  )
}

export function ThreadListSkeleton() {
  return (
    <div className="flex flex-col gap-2 px-2" aria-label="Loading threads">
      {Array.from({ length: 5 }).map((_, index) => (
        <div key={index} className="flex items-center gap-3 px-2 py-3">
          <Skeleton className="size-9 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton className="h-3.5 w-3/5" />
            <Skeleton className="h-3 w-4/5" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** A row's height before it is measured: the avatar and two lines, padded. */
const ROW_HEIGHT = 72
/** The space between rows. */
const ROW_GAP = 4

function threadKey(thread: ThreadListItem): string {
  return `${thread.location.kind === "space" ? thread.location.spaceId : "worktable"}:${thread.id}`
}

/**
 * Only the rows in and near view render, so a long list costs what a screen
 * of rows does.
 */
function ThreadRows({
  scrollElement,
  threads,
  activeThreadId,
  activeLocation,
  showLocations,
  locationLabel,
  threadLink,
}: {
  scrollElement: HTMLDivElement | null
  threads: ThreadListItem[]
  activeThreadId: string
  activeLocation: ThreadLocation
  showLocations: boolean
  locationLabel: (location: ThreadLocation) => string
  threadLink: ThreadLink
}) {
  const focusedKey = useRef<string | null>(null)
  const getItemKey = useCallback(
    (index: number) => threadKey(threads[index]!),
    [threads]
  )
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: threads.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => ROW_HEIGHT,
    gap: ROW_GAP,
    overscan: 6,
    getItemKey,
    // Render a screen of rows before the list has been measured.
    initialRect: {
      width: 0,
      height: typeof window === "undefined" ? 0 : window.innerHeight,
    },
    // A focused row and its neighbours stay rendered out of view, so Tab and
    // Shift+Tab still move to the next row and bring it into view.
    rangeExtractor: (range) => {
      const indexes = new Set(defaultRangeExtractor(range))
      // By key: threads can move while a row has focus.
      const focused = focusedKey.current
        ? threads.findIndex(
            (thread) => threadKey(thread) === focusedKey.current
          )
        : -1
      if (focused < 0) return [...indexes]
      for (const index of [focused - 1, focused, focused + 1]) {
        if (index >= 0 && index < range.count) indexes.add(index)
      }
      return [...indexes].sort((left, right) => left - right)
    },
    // A hidden list (an open thread on narrow screens) measures its rows as
    // empty; keep the sizes they had.
    measureElement: (element, entry, instance) => {
      const size = measureRow(element, entry, instance)
      if (size > 0) return size
      const key = instance.options.getItemKey(
        instance.indexFromElement(element)
      )
      return instance.itemSizeCache.get(key) ?? ROW_HEIGHT
    },
  })

  return (
    <nav
      aria-label="Threads"
      onFocus={(event) => {
        const row = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-index]"
        )
        const thread = row ? threads[Number(row.dataset.index)] : undefined
        focusedKey.current = thread ? threadKey(thread) : null
      }}
      onBlur={() => {
        focusedKey.current = null
      }}
    >
      <ItemGroup
        className="relative gap-0"
        style={{ height: virtualizer.getTotalSize() }}
      >
        {virtualizer.getVirtualItems().map((item) => {
          const thread = threads[item.index]!
          return (
            <div
              role="listitem"
              data-perf="thread-row"
              key={item.key}
              ref={virtualizer.measureElement}
              data-index={item.index}
              aria-setsize={threads.length}
              aria-posinset={item.index + 1}
              className="absolute inset-x-0 top-0"
              style={{ transform: `translateY(${item.start}px)` }}
            >
              <ThreadListRow
                thread={thread}
                active={
                  thread.id === activeThreadId &&
                  sameLocation(thread.location, activeLocation)
                }
                location={showLocations ? locationLabel(thread.location) : null}
                threadLink={threadLink}
              />
            </div>
          )
        })}
      </ItemGroup>
    </nav>
  )
}

/** A link to the thread, so hovering it preloads the thread. */
function threadLinkElement(target: ThreadLinkTarget, active: boolean) {
  const current = active ? ("page" as const) : undefined
  return target.to === "/threads/$" ? (
    <Link
      to={target.to}
      params={target.params}
      search={target.search}
      aria-current={current}
    />
  ) : (
    <Link
      to={target.to}
      params={target.params}
      search={target.search}
      aria-current={current}
    />
  )
}

// Memoized: the view re-renders on every keystroke in the composer.
export const ThreadListRow = memo(function ThreadListRow({
  thread,
  active,
  location,
  threadLink,
}: {
  thread: ThreadListItem
  active: boolean
  location: string | null
  threadLink: ThreadLink
}) {
  const showLocation = location !== null

  return (
    <Item
      variant={active ? "muted" : "default"}
      className="flex-nowrap gap-3 rounded-xl px-3 py-3 aria-[current=page]:bg-sidebar-accent aria-[current=page]:hover:bg-sidebar-accent"
      render={threadLinkElement(threadLink(thread.location, thread.id), active)}
    >
      <ItemMedia>
        <ThreadAvatar thread={thread} />
      </ItemMedia>
      <ItemContent className="min-w-0 gap-1.5">
        <div className="flex min-w-0 items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {thread.title}
          </span>
          <span className="w-14 shrink-0 text-end text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
            <RelativeTime iso={thread.updatedAt} />
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          {showLocation ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="max-w-24 shrink-0 truncate font-medium" />
                }
              >
                {location}
              </TooltipTrigger>
              <TooltipContent>{location}</TooltipContent>
            </Tooltip>
          ) : null}
          {showLocation ? <span aria-hidden="true">·</span> : null}
          <span className="min-w-0 flex-1 truncate text-muted-foreground/80">
            {thread.lastMessage.excerpt || "No readable text"}
          </span>
          {thread.guestReviews ? (
            <span className="text-primary-text">
              {thread.guestReviews} to review
            </span>
          ) : null}
          <ThreadListActivity thread={thread} />
        </div>
      </ItemContent>
    </Item>
  )
})

function ThreadAvatar({ thread }: { thread: ThreadListItem }) {
  const visibleMembers = thread.members.slice(0, 2)
  const remainingCount = thread.members.length - visibleMembers.length
  const label =
    thread.members.map((member) => member.name).join(", ") || "No participants"

  return (
    <Tooltip>
      <TooltipTrigger render={<div className="inline-flex" />}>
        {visibleMembers.length > 0 ? (
          <AvatarGroup
            className="h-9 w-14 items-center"
            role="img"
            aria-label={label}
          >
            {visibleMembers.map((member) => (
              <span
                key={member.id}
                data-slot="avatar"
                className="rounded-full"
                aria-hidden="true"
              >
                <ThreadParticipantAvatar
                  participant={member}
                  className={
                    thread.members.length === 1
                      ? "size-9"
                      : "size-6 text-[11px]"
                  }
                />
              </span>
            ))}
            {remainingCount > 0 ? (
              <AvatarGroupCount
                className="size-6 text-[11px] tabular-nums"
                aria-hidden="true"
              >
                +{remainingCount}
              </AvatarGroupCount>
            ) : null}
          </AvatarGroup>
        ) : (
          <Avatar className="size-9" aria-label={label}>
            <AvatarFallback>
              <UsersRoundIcon className="size-4" />
            </AvatarFallback>
          </Avatar>
        )}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function ThreadListActivity({ thread }: { thread: ThreadListItem }) {
  const activity = thread.activity
  if (!activity || activity.state === "replied") {
    return <span className="size-5 shrink-0" aria-hidden="true" />
  }
  const identity = thread.identities.find(
    (candidate) => candidate.id === activity.identityId
  )
  const member = thread.members.find(
    (candidate) => candidate.id === activity.participantId
  )
  if (member?.kind !== "agent") {
    return <span className="size-5 shrink-0" aria-hidden="true" />
  }
  const name = identity?.name ?? member.name
  const presentation = deliveryPresentation(activity, name)
  if (!presentation.visible) {
    return <span className="size-5 shrink-0" aria-hidden="true" />
  }

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className={
              presentation.failed
                ? "flex size-5 shrink-0 items-center justify-center text-destructive"
                : "flex size-5 shrink-0 items-center justify-center text-muted-foreground"
            }
            aria-label={presentation.label}
          />
        }
      >
        {presentation.failed ? (
          <CircleAlertIcon className="size-3.5" aria-hidden="true" />
        ) : activity.state === "queued" && activity.attempts > 0 ? (
          <RotateCwIcon className="size-3.5" aria-hidden="true" />
        ) : activity.state === "queued" ? (
          <UserRoundIcon className="size-3.5" aria-hidden="true" />
        ) : (
          <LoaderCircleIcon
            className="size-3.5 motion-safe:animate-spin"
            aria-hidden="true"
          />
        )}
      </TooltipTrigger>
      <TooltipContent>{presentation.label}</TooltipContent>
    </Tooltip>
  )
}
