import { Link } from "@tanstack/react-router"
import {
  Check,
  CircleAlert,
  Library as LibraryIcon,
  MessageSquareText,
} from "lucide-react"
import { useState } from "react"
import { HelpIcon, TipCard } from "@/components/help/help"
import type { PendingItem } from "@worktable/types"
import { COMMENT_HASH_PREFIX } from "@worktable/types/constants"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import { ThreadLink } from "@/components/home/activity-feed"
import { sectionHeading, Tip } from "@/components/home/home-cards"
import { ActorAvatar } from "@/components/home/home-latest"
import { useMarkPendingDone, usePending } from "@/lib/activity"
import { shortWhen } from "@/lib/activity-format"
import { useActorName, useSpaces, useWorkspace } from "@/lib/queries"
import { ProgressRing } from "@/components/getting-started/progress-ring"
import { useGettingStartedShortcut } from "@/lib/setup"
import { openSettings } from "@/lib/settings-open"

const rowClass =
  "group flex h-10 min-w-0 items-center gap-3 rounded-lg px-2.5 text-sm transition-colors hover:bg-accent"

// ── Pending ────────────────────────────────────────────────

const PROPOSED: Record<
  Extract<PendingItem, { kind: "skillProposal" }>["change"],
  string
> = {
  add: "proposed adding",
  update: "proposed updating",
  remove: "proposed removing",
}

/** Pending items shown before the rest fold behind More. */
const PENDING_ROWS = 3

/**
 * One thing waiting on the reader, in the rhythm of Latest's rows: what was
 * asked, then who asked and where.
 */
function PendingRow({
  item,
  spaceName,
  onDone,
}: {
  item: PendingItem
  spaceName?: string
  /** Lets the item go without answering it. */
  onDone: (id: string) => void
}) {
  const nameOf = useActorName()
  const { data: workspace } = useWorkspace()
  // Requests, comments and agents asking to join say who.
  const from = "from" in item ? item.from : null
  // The thread or doc names the row; a message's own words can be long, and
  // carry their formatting marks.
  const title =
    item.kind === "agentJoinRequest"
      ? item.agentName
      : item.kind === "threadRequest" || item.kind === "deliveryFailed"
        ? item.threadTitle
        : item.kind === "visitorCommentsPaused"
          ? item.linkLabel || "Untitled link"
          : item.kind === "skillProposal"
            ? (item.skillTitle ?? item.skillName)
            : (item.docTitle ?? item.docPath)
  const detail =
    item.kind === "visitorComments"
      ? item.linkLabel || "Untitled link"
      : item.kind === "skillProposal"
        ? (spaceName ??
          // The Worktable's library goes by the Worktable's name, as the
          // Library names it, so it never reads as a Space called Worktable.
          (item.library === "worktable" && workspace?.name
            ? workspace.name
            : item.libraryLabel))
        : spaceName
  const what =
    item.kind === "agentJoinRequest"
      ? "asked to add this agent"
      : item.kind === "threadRequest"
        ? item.guestReviews
          ? "needs review"
          : "asked you"
        : item.kind === "commentRequest"
          ? "commented"
          : item.kind === "deliveryFailed"
            ? item.unconfirmed
              ? `No reply from ${item.agentName}`
              : `Not delivered to ${item.agentName}`
            : item.kind === "visitorCommentsPaused"
              ? "Comments paused"
              : item.kind === "skillProposal"
                ? `${item.agentName} ${PROPOSED[item.change]}`
                : `${item.count} visitor comment${item.count === 1 ? "" : "s"}`
  const Icon =
    item.kind === "deliveryFailed"
      ? CircleAlert
      : item.kind === "skillProposal"
        ? LibraryIcon
        : MessageSquareText
  // A request can be let go without an answer; the other kinds end where
  // they are acted on.
  const canMarkDone =
    (item.kind === "threadRequest" && !item.guestReviews) ||
    item.kind === "commentRequest"
  const className = cn(
    "group grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3.5 gap-y-px rounded-xl px-2.5 py-3 transition-colors hover:bg-surface-hover",
    // Where nothing hovers, Done always shows, so the row keeps room for it.
    canMarkDone && "[@media(hover:none)]:pr-12"
  )
  const children = (
    <>
      {from ? (
        <ActorAvatar
          actor={from}
          className="row-span-2 size-8 self-start text-xs @lg/page:self-center"
        />
      ) : (
        <span
          className={cn(
            "row-span-2 flex size-8 items-center justify-center self-start rounded-full bg-surface-tint @lg/page:self-center",
            item.kind === "deliveryFailed"
              ? "text-destructive"
              : "text-muted-foreground"
          )}
        >
          <Icon className="size-3.5" />
        </span>
      )}
      <span className="line-clamp-2 min-w-0 text-[0.9375rem] leading-6 font-medium text-foreground @lg/page:line-clamp-none @lg/page:truncate">
        {title}
      </span>
      <span className="shrink-0 self-start pt-1 text-xs text-muted-foreground tabular-nums transition-opacity group-hover/row:opacity-0 group-has-[:focus-visible]/row:opacity-0 @lg/page:row-span-2">
        {shortWhen(item.at)}
      </span>
      <span className="col-span-2 col-start-2 flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground @lg/page:col-span-1">
        <span className="shrink-0">
          {from ? `${nameOf(from)} ${what}` : what}
        </span>
        {detail && (
          <>
            <span aria-hidden className="shrink-0 opacity-50">
              ·
            </span>
            <span className="min-w-0 truncate">{detail}</span>
          </>
        )}
      </span>
    </>
  )
  // Approved or declined where agents are managed.
  if (item.kind === "agentJoinRequest") {
    return (
      <button
        type="button"
        onClick={() => openSettings("agents", item.agentId)}
        className={cn(className, "w-full text-left")}
      >
        {children}
      </button>
    )
  }
  if (item.kind === "skillProposal") {
    return (
      <Link
        to="/library/$"
        params={{ _splat: item.entryId }}
        className={className}
      >
        {children}
      </Link>
    )
  }
  const link =
    item.kind === "threadRequest" || item.kind === "deliveryFailed" ? (
      <ThreadLink
        spaceId={item.spaceId}
        threadId={item.threadId}
        messageId={item.kind === "threadRequest" ? item.messageId : undefined}
        className={className}
      >
        {children}
      </ThreadLink>
    ) : (
      <Link
        to="/spaces/$spaceId/documents/$"
        params={{ spaceId: item.spaceId, _splat: item.docPath }}
        hash={
          item.kind === "commentRequest"
            ? `${COMMENT_HASH_PREFIX}${item.annotationId}`
            : "visitors"
        }
        className={className}
      >
        {children}
      </Link>
    )
  if (!canMarkDone) return link
  return (
    <div className="group/row relative rounded-xl transition-colors hover:bg-surface-hover">
      {link}
      {/* Shown on hover where a pointer can hover, and always elsewhere. */}
      <span className="absolute top-1/2 right-2.5 flex -translate-y-1/2 transition-opacity group-hover/row:opacity-100 has-[:focus-visible]:opacity-100 [@media(hover:hover)]:opacity-0">
        <Tip label="Done">
          <button
            type="button"
            aria-label="Done"
            onClick={() => onDone(item.id)}
            // The pad around it makes a finger's target of 44px, so a near
            // miss does not open the row.
            className="relative flex size-7 cursor-pointer items-center justify-center rounded-md border border-card-border bg-card text-muted-foreground outline-none before:absolute before:-inset-[9px] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Check className="size-3.5" />
          </button>
        </Tip>
      </span>
    </div>
  )
}

const lowerFirst = (text: string) =>
  text.charAt(0).toLowerCase() + text.slice(1)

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
  const done = (id: string) =>
    markDone.mutate(id, {
      onError: () => toast.error("Couldn’t save. Try again."),
    })
  const { data: spaces } = useSpaces()
  const [showAll, setShowAll] = useState(false)
  const names = new Map((spaces ?? []).map((space) => [space.id, space.name]))
  const items = pending.data?.items ?? []
  const failed = pending.isError && !pending.data
  // Home points to Getting Started until the person is done or unpins it.
  const shortcut = useGettingStartedShortcut(spaces)
  const gettingStarted = !spaceId && shortcut?.progress.next ? shortcut : null
  if (items.length === 0 && !failed && !gettingStarted) return null
  const shown = showAll ? items : items.slice(0, PENDING_ROWS)
  return (
    <section
      aria-labelledby="pending-heading"
      className={cn("min-w-0", className)}
    >
      <div className="mb-2.5 flex items-center gap-1.5">
        <h2 id="pending-heading" className={sectionHeading}>
          Pending
        </h2>
        <HelpIcon entry="pending" label="About Pending" />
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
          Couldn’t load what’s pending.{" "}
          <button
            type="button"
            className="text-primary-text hover:underline"
            onClick={() => void pending.refetch()}
          >
            Try again
          </button>
        </p>
      ) : (
        <div className="-mx-2.5">
          {shown.map((item) => (
            <PendingRow
              key={item.id}
              item={item}
              onDone={done}
              spaceName={
                spaceId || !item.spaceId ? undefined : names.get(item.spaceId)
              }
            />
          ))}
          {items.length > shown.length && (
            <button
              type="button"
              onClick={() => setShowAll(true)}
              className="ml-[3.5rem] flex h-8 items-center text-[0.8125rem] text-muted-foreground hover:text-foreground"
            >
              {items.length - shown.length} More
            </button>
          )}
          {gettingStarted && (
            <Link
              to="/spaces/$spaceId"
              params={{ spaceId: gettingStarted.space.id }}
              className={rowClass}
            >
              <ProgressRing
                done={gettingStarted.progress.done}
                total={gettingStarted.progress.total}
              />
              <span className="shrink-0 font-medium text-foreground">
                {gettingStarted.space.name}
              </span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {gettingStarted.progress.done} of{" "}
                {gettingStarted.progress.total} · Next:{" "}
                {lowerFirst(gettingStarted.progress.next?.title ?? "")}
              </span>
            </Link>
          )}
        </div>
      )}
    </section>
  )
}
