import { Link } from "@tanstack/react-router"
import { lazy, Suspense, useId, useState, type ReactNode } from "react"
import { ChevronDown, ChevronsRight, Clock3 } from "lucide-react"
import { EmptyPlace } from "@/components/empty-place"
import type {
  ActivityActor,
  ActivityEntry,
  ThreadListItem,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { cn } from "@worktable/ui/lib/utils"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { useActivity } from "@/lib/activity"
import { clockTime, groupByDay } from "@/lib/activity-format"
import { humanizeSegment } from "@/lib/tree"
import { useActorName, useSpaces } from "@/lib/queries"
import { useQuery } from "@tanstack/react-query"
import { threadsQueryOptions } from "@/lib/threads-queries"
import { ThreadParticipantAvatar } from "@/components/threads/thread-participant-avatar"
import { Quote } from "@/components/quote"

// ── Actor badge ────────────────────────────────────────────

/** Compact identities shared by activity, its filters, and document bylines. */
export function ActorBadge({
  actor,
  live = false,
}: {
  actor: ActivityActor
  live?: boolean
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative flex size-6 shrink-0 items-center justify-center text-[11px] font-semibold",
        actor.kind !== "system"
          ? "rounded-full"
          : "rounded-full bg-surface-tint text-muted-foreground",
        live &&
          "after:absolute after:-inset-[3px] after:rounded-full after:border-[1.5px] after:border-transparent after:border-t-primary after:border-r-primary motion-safe:after:animate-spin"
      )}
    >
      {actor.kind !== "system" ? (
        <ThreadParticipantAvatar
          participant={{
            kind: actor.kind === "person" ? "human" : "agent",
            id: actor.id,
            name: actor.name ?? (actor.kind === "person" ? "User" : "Agent"),
          }}
          className="size-6 text-[11px]"
        />
      ) : (
        (actor.name ?? "?").trim().charAt(0).toUpperCase()
      )}
    </span>
  )
}

// ── Sentences ──────────────────────────────────────────────

// Stretch the existing destination link across its ActivityRow, keeping native
// link behavior and a single keyboard stop for each entry.
const activityLinkClass =
  "font-medium text-foreground outline-none after:absolute after:inset-0 after:z-10 after:rounded-lg hover:text-primary-text focus-visible:text-primary-text focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"

/** The destination link on a line whose row opens it instead. */
const activityInlineLinkClass =
  "relative z-20 font-medium text-foreground outline-none hover:text-primary-text focus-visible:text-primary-text"

function TargetLink({ entry, stretched = true }: { entry: ActivityEntry; stretched?: boolean }) {
  const target = entry.target
  const className = stretched ? activityLinkClass : activityInlineLinkClass
  if (target.kind === "doc" && (target.folder || target.missing)) {
    // A folder, or a Doc that is gone: its name, with nothing to open.
    return (
      <span className="font-medium text-foreground">
        {target.title ?? lastSegment(target.path)}
      </span>
    )
  }
  if (target.kind === "doc" && entry.spaceId) {
    return (
      <Link
        to="/spaces/$spaceId/documents/$"
        params={{ spaceId: entry.spaceId, _splat: target.path }}
        className={className}
      >
        {target.title ?? target.path.split("/").at(-1)}
      </Link>
    )
  }
  if (target.kind === "collection" && entry.spaceId) {
    return (
      <Link
        to="/spaces/$spaceId/records/$"
        params={{ spaceId: entry.spaceId, _splat: target.collectionId }}
        className={className}
      >
        {target.name ?? target.collectionId}
      </Link>
    )
  }
  if (target.kind === "thread") {
    return (
      <ThreadLink
        spaceId={entry.spaceId}
        threadId={target.threadId}
        className={className}
      >
        {target.title ?? "a thread"}
      </ThreadLink>
    )
  }
  return null
}

export function ThreadLink({
  spaceId,
  threadId,
  messageId,
  className,
  children,
}: {
  spaceId: string | null
  threadId: string
  /** Open the thread at this message. */
  messageId?: string
  className?: string
  children: ReactNode
}) {
  const message = messageId ? { message: messageId } : {}
  return spaceId ? (
    <Link
      to="/spaces/$spaceId/threads/$"
      params={{ spaceId, _splat: threadId }}
      search={message}
      className={className}
    >
      {children}
    </Link>
  ) : (
    <Link
      to="/threads/$"
      params={{ _splat: `worktable/${threadId}` }}
      search={{ location: "all", ...message }}
      className={className}
    >
      {children}
    </Link>
  )
}

/** A folder, or a Doc with no title to go by, named as the sidebar names it. */
function lastSegment(path: string): string {
  return humanizeSegment(path.split("/").at(-1) ?? path)
}

/** The folder a path sits in; empty at the top of a Space. */
function folderOf(path: string): string {
  return path.split("/").slice(0, -1).join("/")
}

function docs(count: number): string {
  return count === 1 ? "a doc" : `${count} docs`
}

/** "moved X to Plans", "renamed X", or "moved X out of Notes" at the top. */
function Moved({
  entry,
  who,
  what,
}: {
  entry: ActivityEntry
  who: ReactNode
  what: ReactNode
}) {
  const target = entry.target
  if (target.kind !== "doc") return null
  const from = entry.from ?? target.path
  const [was, now] = [folderOf(from), folderOf(entry.to ?? target.path)]
  const subject = target.folder ? <>the folder {what}</> : what
  const under =
    !target.folder && (entry.count ?? 1) > 1
      ? ` and ${docs((entry.count ?? 1) - 1)} under it`
      : ""
  if (was === now) {
    return target.folder ? (
      <>
        {who} renamed the folder {lastSegment(from)} to {what}
      </>
    ) : (
      <>
        {who} renamed {what}
      </>
    )
  }
  return now ? (
    <>
      {who} moved {subject}
      {under} to {lastSegment(now)}
    </>
  ) : (
    <>
      {who} moved {subject}
      {under} out of {lastSegment(was)}
    </>
  )
}

function records(count: number | undefined): string {
  const n = count ?? 1
  return n === 1 ? "a record" : `${n} records`
}

function changes(count: number | undefined): string {
  const n = count ?? 1
  return n === 1 ? "a change" : `${n} changes`
}

/** One plain sentence: who did what to which thing. */
function Sentence({ entry, stretched = true }: { entry: ActivityEntry; stretched?: boolean }) {
  const nameOf = useActorName()
  const who = (
    <span className="font-medium text-foreground">{nameOf(entry.actor)}</span>
  )
  const what = <TargetLink entry={entry} stretched={stretched} />
  const times = entry.repeats > 1 ? ` ${entry.repeats} times` : ""
  if (entry.actor.kind === "system") {
    const passive: Partial<Record<ActivityEntry["action"], string>> = {
      "doc.archived": "was archived",
      "doc.edited": "changed outside Worktable",
      "doc.created": "was added",
    }
    return (
      <>
        {what} {passive[entry.action] ?? "changed"}
      </>
    )
  }
  switch (entry.action) {
    case "doc.created":
      return (
        <>
          {who} created {what}
        </>
      )
    case "doc.edited":
      return (
        <>
          {who} edited {what}
          {times}
        </>
      )
    case "doc.archived":
      return (
        <>
          {who} archived {what}
        </>
      )
    case "doc.restored":
      return (
        <>
          {who} restored {what}
        </>
      )
    case "doc.moved":
      return <Moved entry={entry} who={who} what={what} />
    case "doc.deleted": {
      const count = entry.count ?? 1
      if (entry.target.kind === "doc" && entry.target.folder) {
        return (
          <>
            {who} deleted {docs(count)} in the folder {what}
          </>
        )
      }
      return (
        <>
          {who} deleted {what}
          {count > 1 ? ` and ${docs(count - 1)} under it` : ""}
        </>
      )
    }
    case "doc.kept":
      return (
        <>
          {who} kept {what}
        </>
      )
    case "doc.madeTemporary":
      return (
        <>
          {who} made {what} temporary
        </>
      )
    case "doc.pinned":
      return (
        <>
          {who} pinned {what}
        </>
      )
    case "doc.unpinned":
      return (
        <>
          {who} unpinned {what}
        </>
      )
    case "comment.created":
      return entry.category === "instruction" ? (
        <>
          {who} left an instruction on {what}
        </>
      ) : (
        <>
          {who} commented on {what}
        </>
      )
    case "comment.replied":
      return (
        <>
          {who} replied to a comment on {what}
        </>
      )
    case "comment.resolved":
      return entry.category === "instruction" ? (
        <>
          {who} resolved an instruction on {what}
        </>
      ) : (
        <>
          {who} resolved a comment on {what}
        </>
      )
    case "thread.started":
      return (
        <>
          {who} started {what}
        </>
      )
    case "thread.replied":
      return (
        <>
          {who} replied in {what}
          {times}
        </>
      )
    case "records.added":
      return (
        <>
          {who} added {records(entry.count)} to {what}
        </>
      )
    case "records.updated":
      return entry.reverted ? (
        <>
          {who} reverted {changes(entry.count)}
          {entry.reverted.of && <> by {nameOf(entry.reverted.of)}</>} in {what}
        </>
      ) : (
        <>
          {who} updated {records(entry.count)} in {what}
        </>
      )
    case "records.removed":
      return (
        <>
          {who} removed {records(entry.count)} from {what}
        </>
      )
    case "records.archived":
      return (
        <>
          {who} archived {records(entry.count)} in {what}
        </>
      )
    case "records.restored":
      return (
        <>
          {who} restored {records(entry.count)} in {what}
        </>
      )
    case "collection.added":
      return (
        <>
          {who} added the collection {what}
        </>
      )
    case "collection.changed":
      return (
        <>
          {who} changed the fields of {what}
        </>
      )
  }
}

// ── Entry ──────────────────────────────────────────────────

/** Row padding sits outside the headings' and timestamps' shared left edge. */
export function ActivityList({ children }: { children: ReactNode }) {
  return <ul className="-mx-2">{children}</ul>
}

function ActivityRow({ children }: { children: ReactNode }) {
  return (
    <li className="relative isolate flex min-h-11 items-baseline gap-3 rounded-lg px-2 py-2.5 transition-colors has-[a:focus-visible]:bg-surface-hover has-[a:hover]:bg-surface-hover has-[[data-row-toggle]:hover]:bg-surface-hover">
      {children}
    </li>
  )
}

/** The badge on the timeline, joined to the next entry by a line. */
function Rail({ children, last }: { children: ReactNode; last: boolean }) {
  return (
    <div className="relative flex shrink-0 flex-col items-center self-stretch">
      {children}
      {!last && (
        <span
          aria-hidden="true"
          className="absolute top-7.5 -bottom-3.5 w-px bg-border"
        />
      )}
    </div>
  )
}

function ActivityTime({ at }: { at?: string }) {
  return (
    <span className="w-15 shrink-0 text-left text-xs leading-5 text-muted-foreground/70 tabular-nums">
      {at ? <time dateTime={at}>{clockTime(at)}</time> : "Now"}
    </span>
  )
}

/**
 * One entry on Activity's timeline: its time, who made it on the line that
 * joins the entries, and what it says. Record history reads the same way.
 */
export function ActivityTimelineEntry({
  at,
  actor,
  last = false,
  leading,
  children,
}: {
  at?: string
  actor: ActivityActor
  last?: boolean
  /** Shown in place of the time, such as a tick box while selecting. */
  leading?: ReactNode
  children: ReactNode
}) {
  return (
    <ActivityRow>
      {leading ?? <ActivityTime at={at} />}
      <Rail last={last}>
        <ActorBadge actor={actor} />
      </Rail>
      <div className="min-w-0 flex-1 pt-0.5 text-sm leading-5 text-muted-foreground">
        {children}
      </div>
    </ActivityRow>
  )
}

// What a Records line covers loads only when one is opened.
const ActivityRecordChanges = lazy(
  () => import("@/components/records/activity-record-changes")
)

/** Picking records in an opened line, while Activity is selecting. */
export interface ActivityPick {
  picked: ReadonlySet<string>
  onPick: (recordId: string) => void
}

export function ActivityItem({
  entry,
  spaceName,
  last = false,
  leading,
  muted = false,
  pick,
}: {
  entry: ActivityEntry
  spaceName?: string
  /** The final entry in a run; its badge ends the line. */
  last?: boolean
  /** Shown in place of the time, such as a tick box while selecting. */
  leading?: ReactNode
  /** Dimmed: there is nothing on it to select. */
  muted?: boolean
  pick?: ActivityPick
}) {
  const [open, setOpen] = useState(false)
  // A Records line opens to the records it covers and what changed in them;
  // removed records keep nothing to show.
  const opens =
    entry.target.kind === "collection" &&
    entry.spaceId !== null &&
    entry.action !== "records.removed" &&
    Boolean(entry.records?.length) &&
    Boolean(entry.calls?.length)
  return (
    <ActivityTimelineEntry at={entry.at} actor={entry.actor} last={last} leading={leading}>
      <div className={cn(muted && "opacity-50")}>
      <p className="break-words">
        <Sentence entry={entry} stretched={!opens} />
        {opens && (
          <button
            type="button"
            data-row-toggle=""
            aria-expanded={open}
            aria-label={open ? "Hide Changes" : "Show Changes"}
            onClick={() => setOpen(!open)}
            // The whole row opens the line, an easy target on a phone; the
            // collection's name above it still goes to the collection. No
            // transform here: it would hold the row-wide target to the button.
            className="ml-1 inline-flex size-5 align-middle items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground after:absolute after:inset-0 after:z-10 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
          >
            <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />
          </button>
        )}
      </p>
      {entry.quote && entry.action.startsWith("comment.") && (
        <Quote className="mt-1.5 line-clamp-2">
          {entry.quote}
        </Quote>
      )}
      {spaceName && (
        <p
          className={cn(
            "text-xs leading-4 text-muted-foreground/70",
            entry.quote && entry.action.startsWith("comment.")
              ? "mt-1.5"
              : "mt-0.5"
          )}
        >
          {spaceName}
        </p>
      )}
      {opens && open && entry.target.kind === "collection" && (
        <Suspense fallback={null}>
          {/* Its links and buttons sit above the line's link too. */}
          <div className="relative z-20">
            <ActivityRecordChanges
              spaceId={entry.spaceId!}
              collectionId={entry.target.collectionId}
              records={entry.records!}
              calls={entry.calls!}
              pick={pick}
            />
          </div>
        </Suspense>
      )}
      </div>
    </ActivityTimelineEntry>
  )
}

// ── Live work ──────────────────────────────────────────────

/**
 * Agents replying right now, from the threads' delivery state. Only the
 * placement on screen reads the thread list.
 */
function useLiveReplies(
  spaceId: string | undefined,
  enabled: boolean
): ThreadListItem[] {
  const { data } = useQuery({
    ...threadsQueryOptions(
      spaceId ? { kind: "space", spaceId } : { kind: "all" }
    ),
    enabled,
  })
  return (data?.threads ?? []).filter(
    (thread) =>
      thread.activity?.state === "working" ||
      thread.activity?.state === "receiving"
  )
}

function LiveReply({
  thread,
  last,
}: {
  thread: ThreadListItem
  last: boolean
}) {
  const activity = thread.activity!
  const name =
    thread.identities.find((identity) => identity.id === activity.identityId)
      ?.name ??
    thread.members.find((member) => member.id === activity.participantId)
      ?.name ??
    "An agent"
  const spaceId =
    thread.location.kind === "space" ? thread.location.spaceId : null
  return (
    <ActivityRow>
      <ActivityTime />
      <Rail last={last}>
        <ActorBadge
          actor={{ kind: "agent", id: activity.participantId, name }}
          live
        />
      </Rail>
      <p className="min-w-0 flex-1 pt-0.5 text-sm leading-5 text-muted-foreground">
        <span className="font-medium text-foreground">{name}</span> is replying
        in{" "}
        <ThreadLink
          spaceId={spaceId}
          threadId={thread.id}
          className={activityLinkClass}
        >
          {thread.title}
        </ThreadLink>
      </p>
    </ActivityRow>
  )
}

// ── Panel ──────────────────────────────────────────────────

/**
 * Activity beside Home and Space Home: a full-height panel on wide screens,
 * a short section under the page on narrow ones.
 */
export function ActivityPanel({
  spaceId,
  limit,
  enabled = true,
  onCollapse,
  className,
}: {
  spaceId?: string
  limit: number
  /** Whether this placement is on screen and should load. */
  enabled?: boolean
  /** Shows a collapse button for a placement that can fold to a rail. */
  onCollapse?: () => void
  className?: string
}) {
  const { data, isPending, isError, refetch } = useActivity(
    { spaceId, limit },
    enabled
  )
  const { data: spaces } = useSpaces()
  const live = useLiveReplies(spaceId, enabled)
  const scrollRef = useScrollFade<HTMLDivElement>()
  const headingId = useId()
  const names = new Map((spaces ?? []).map((space) => [space.id, space.name]))
  const entries = data?.entries ?? []
  const groups = groupByDay(entries)

  return (
    <section
      aria-labelledby={headingId}
      className={cn("flex min-h-0 min-w-0 flex-col", className)}
    >
      <div className="flex items-center justify-between gap-3 pb-4">
        <h2 id={headingId} className="text-sm font-semibold text-foreground">
          Activity
        </h2>
        <div className="flex items-center gap-2">
          {entries.length > 0 && (
            <Link
              to="/activity"
              search={spaceId ? { spaceId } : {}}
              className="text-xs text-muted-foreground hover:text-foreground"
            >
              Show all
            </Link>
          )}
          {onCollapse && (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label="Collapse activity"
              className="-my-2"
              onClick={onCollapse}
            >
              <ChevronsRight className="size-4" />
            </Button>
          )}
        </div>
      </div>
      <div
        ref={scrollRef}
        className="scroll-fade -mx-2 min-h-0 flex-1 overflow-y-auto px-2"
      >
        {isPending ? (
          <div className="space-y-4 pt-1">
            {Array.from({ length: 5 }).map((_, index) => (
              <div key={index} className="flex gap-3">
                <div className="h-3 w-15 shrink-0 animate-pulse rounded bg-muted" />
                <div className="size-6 shrink-0 animate-pulse rounded-full bg-muted" />
                <div className="h-9 flex-1 animate-pulse rounded-md bg-muted" />
              </div>
            ))}
          </div>
        ) : isError && !data ? (
          <p className="text-sm text-muted-foreground">
            Couldn’t load activity.{" "}
            <button
              type="button"
              className="text-primary-text hover:underline"
              onClick={() => void refetch()}
            >
              Try again
            </button>
          </p>
        ) : entries.length === 0 && live.length === 0 ? (
          <EmptyPlace icon={Clock3} title="Nothing here yet" />
        ) : (
          <>
            {live.length > 0 && (
              <ActivityList>
                {live.map((thread, index) => (
                  <LiveReply
                    key={thread.id}
                    thread={thread}
                    last={index === live.length - 1}
                  />
                ))}
              </ActivityList>
            )}
            {groups.map((group, index) => (
              <div key={group.label}>
                <h3
                  className={cn(
                    "mb-1 text-xs leading-4 font-medium text-muted-foreground/70",
                    index > 0 && "mt-5"
                  )}
                >
                  {group.label}
                </h3>
                <ActivityList>
                  {group.items.map((entry, itemIndex) => (
                    <ActivityItem
                      key={entry.id}
                      entry={entry}
                      last={itemIndex === group.items.length - 1}
                      spaceName={
                        spaceId || !entry.spaceId
                          ? undefined
                          : names.get(entry.spaceId)
                      }
                    />
                  ))}
                </ActivityList>
              </div>
            ))}
          </>
        )}
      </div>
    </section>
  )
}
