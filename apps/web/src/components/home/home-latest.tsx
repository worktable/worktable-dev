import { Link } from "@tanstack/react-router"
import { useRef, useState, type ReactNode } from "react"
import type { ActivityActor, HomeRun } from "@worktable/types"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { ThreadParticipantAvatar } from "@/components/identity-icons"
import { shortWhen } from "@/lib/activity-format"
import { useActorName } from "@/lib/queries"

/** A person's or agent's picture, at the size its place needs. */
export function ActorAvatar({
  actor,
  className,
}: {
  actor: ActivityActor
  className?: string
}) {
  return (
    <ThreadParticipantAvatar
      participant={{
        kind: actor.kind === "person" ? "human" : "agent",
        id: actor.id,
        name: actor.name ?? (actor.kind === "person" ? "User" : "Agent"),
      }}
      className={className}
    />
  )
}

/** A short time that says the full one when pointed at. */
export function When({
  at,
  className,
  onClick,
}: {
  at: string
  className?: string
  onClick?: () => void
}) {
  return (
    <time
      dateTime={at}
      onClick={onClick}
      title={new Date(at).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })}
      className={cn(
        "shrink-0 text-xs text-muted-foreground tabular-nums",
        className
      )}
    >
      {shortWhen(at)}
    </time>
  )
}

/** The mark on work that is new to the reader. */
export function NewDot({ className }: { className?: string }) {
  return (
    <span
      role="img"
      aria-label="New"
      className={cn("size-2 shrink-0 rounded-full bg-primary", className)}
    />
  )
}

/**
 * One sitting, led by the doc it was mostly about. With room it is a single
 * line; without, who and where drop under the title.
 */
export function RunRow({
  run,
  place,
  isNew = false,
}: {
  run: HomeRun
  /** Where the run happened, unless the list already says. */
  place?: ReactNode
  /** Changed since the reader was last here. */
  isNew?: boolean
}) {
  const nameOf = useActorName()
  const [open, setOpen] = useState(false)
  const link = useRef<HTMLAnchorElement>(null)
  const [lead, ...rest] = run.docs
  if (!lead) return null
  const others = rest.length + run.more
  const who = `${nameOf(run.actor)} ${lead.created ? "created" : "edited"}`
  return (
    <li>
      <div className="group relative flex flex-wrap items-center gap-x-3 rounded-lg px-2.5 py-2 transition-colors has-[a:focus-visible]:bg-surface-hover has-[a:hover]:bg-surface-hover @min-[30rem]/rows:h-9 @min-[30rem]/rows:flex-nowrap @min-[30rem]/rows:py-0">
        <Link
          ref={link}
          to="/spaces/$spaceId/documents/$"
          params={{ spaceId: run.spaceId, _splat: lead.path }}
          className="absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          aria-label={lead.title}
        />
        {/* In the margin, so new work stands out and titles stay in line. */}
        {isNew && (
          <NewDot className="absolute top-[0.9375rem] -left-3.5 @min-[30rem]/rows:top-3.5" />
        )}
        <span className="min-w-0 flex-1 truncate text-[0.9375rem] leading-[1.375rem] text-foreground @min-[30rem]/rows:flex-initial">
          {lead.title}
        </span>
        <span className="order-last flex min-w-0 basis-full items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground @min-[30rem]/rows:order-none @min-[30rem]/rows:min-w-fit @min-[30rem]/rows:flex-1">
          <span className="min-w-0 truncate @min-[30rem]/rows:hidden">
            {who}
          </span>
          {place && (
            <span className="flex min-w-0 items-center gap-1.5 @min-[30rem]/rows:order-2 @min-[30rem]/rows:ml-auto @min-[30rem]/rows:max-w-40 @min-[30rem]/rows:pl-3">
              <span aria-hidden className="opacity-50 @min-[30rem]/rows:hidden">
                ·
              </span>
              {place}
            </span>
          )}
          {others > 0 && (
            <>
              <span aria-hidden className="opacity-50 @min-[30rem]/rows:hidden">
                ·
              </span>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpen((value) => !value)}
                className="relative shrink-0 cursor-pointer rounded-md tabular-nums transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:text-foreground @min-[30rem]/rows:order-1"
              >
                {others} More
              </button>
            </>
          )}
          <span
            title={who}
            className={cn(
              "relative order-3 hidden cursor-pointer pl-3 @min-[30rem]/rows:flex",
              !place && "ml-auto"
            )}
            onClick={() => link.current?.click()}
          >
            <ActorAvatar
              actor={run.actor}
              className="size-[1.125rem] text-[0.5625rem]"
            />
          </span>
        </span>
        {/* Over the link so it can say its full date; a click still opens. */}
        <When
          at={run.at}
          onClick={() => link.current?.click()}
          className="relative cursor-pointer text-right @min-[30rem]/rows:w-16"
        />
      </div>
      {open && others > 0 && (
        <ul className="pb-2 pl-2.5">
          {rest.map((doc) => (
            <li key={doc.path}>
              <Link
                to="/spaces/$spaceId/documents/$"
                params={{ spaceId: run.spaceId, _splat: doc.path }}
                className="group flex h-8 min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-[0.8125rem] text-reading-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
              >
                <DocumentFormatIcon
                  formatId={doc.formatId}
                  name={doc.path}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                <When at={doc.at} />
              </Link>
            </li>
          ))}
          {run.more > 0 && (
            <li className="flex h-8 items-center px-2.5 text-[0.8125rem] text-muted-foreground">
              And {run.more} more
            </li>
          )}
        </ul>
      )}
    </li>
  )
}

/** The newest work, one row per sitting: who created or edited what, where, and when. */
export function LatestRuns({
  runs,
  place,
  isNew,
}: {
  runs: HomeRun[]
  place: (run: HomeRun) => ReactNode
  isNew?: (run: HomeRun) => boolean
}) {
  return (
    <ul className="@container/rows -mx-2.5">
      {runs.map((run) => (
        <RunRow
          key={run.id}
          run={run}
          place={place(run)}
          isNew={isNew?.(run)}
        />
      ))}
    </ul>
  )
}

export function LatestSkeleton() {
  return (
    <div className="space-y-1.5">
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="h-9 animate-pulse rounded-lg bg-muted" />
      ))}
    </div>
  )
}
