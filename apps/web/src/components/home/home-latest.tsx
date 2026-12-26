import { Link } from "@tanstack/react-router"
import { ChevronDown } from "lucide-react"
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

export function RunRow({
  run,
  place,
  dense = false,
  isNew = false,
}: {
  run: HomeRun
  /** Where the run happened, unless the list already says. */
  place?: ReactNode
  /** Closer rows with one-line titles, for lists set side by side. */
  dense?: boolean
  /** Changed since the reader was last here. */
  isNew?: boolean
}) {
  const nameOf = useActorName()
  const [open, setOpen] = useState(false)
  const link = useRef<HTMLAnchorElement>(null)
  const [lead, ...rest] = run.docs
  if (!lead) return null
  const others = rest.length + run.more
  const more = others > 0 && (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen((value) => !value)}
      className="relative inline-flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-md text-[0.8125rem] text-muted-foreground tabular-nums transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-expanded:text-foreground"
    >
      {others} More
      <ChevronDown
        className={cn("size-3 transition-transform", open && "rotate-180")}
      />
    </button>
  )
  return (
    <li>
      {/* The title leads and the line under it stays quiet, with more room
          between rows than inside one, so each row reads as one thing. */}
      <div
        className={cn(
          "group relative grid items-center gap-y-px rounded-xl px-2.5 transition-colors has-[a:focus-visible]:bg-surface-hover has-[a:hover]:bg-surface-hover",
          dense
            ? "grid-cols-[1.75rem_minmax(0,1fr)_auto] gap-x-3 py-1.5"
            : "grid-cols-[2rem_minmax(0,1fr)_auto] gap-x-3.5 py-3"
        )}
      >
        <Link
          ref={link}
          to="/spaces/$spaceId/documents/$"
          params={{ spaceId: run.spaceId, _splat: lead.path }}
          className="absolute inset-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          aria-label={lead.title}
        />
        <ActorAvatar
          actor={run.actor}
          className={cn(
            "row-span-2",
            dense
              ? "size-7 text-[0.6875rem]"
              : "size-8 self-start text-xs @lg/page:self-center"
          )}
        />
        {dense ? (
          <span className="col-span-2 flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[0.9375rem] leading-5 font-medium text-foreground">
              {lead.title}
            </span>
            {isNew && <NewDot />}
          </span>
        ) : (
          <>
            <span className="line-clamp-2 min-w-0 text-[0.9375rem] leading-6 font-medium text-foreground @lg/page:line-clamp-none @lg/page:truncate">
              {lead.title}
            </span>
            {/* Over the link so it can say its full date; a click still opens. */}
            <span className="flex items-center gap-2 self-start pt-1 @lg/page:row-span-2">
              {isNew && <NewDot />}
              <When
                at={run.at}
                onClick={() => link.current?.click()}
                className="relative cursor-pointer"
              />
            </span>
          </>
        )}
        {/* On a phone the line runs under the time, so the place fits. */}
        <div
          className={cn(
            "col-span-2 col-start-2 flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground",
            !dense && "@lg/page:col-span-1"
          )}
        >
          <span className={place ? "shrink-0" : "min-w-0 truncate"}>
            {nameOf(run.actor)} {lead.created ? "created" : "edited"}
          </span>
          {dense && (
            // Where a group is narrow its heading says when instead.
            <span className="hidden shrink-0 items-center gap-1.5 @min-[19rem]/group:flex">
              <span aria-hidden className="opacity-50">
                ·
              </span>
              <When
                at={run.at}
                onClick={() => link.current?.click()}
                className="relative cursor-pointer text-[0.8125rem]"
              />
            </span>
          )}
          {place && (
            <span aria-hidden className="shrink-0 opacity-50">
              ·
            </span>
          )}
          {place}
          {more && (
            <>
              <span aria-hidden className="shrink-0 opacity-50">
                ·
              </span>
              {more}
            </>
          )}
        </div>
      </div>
      {open && others > 0 && (
        <ul className={cn("pb-2", dense ? "pl-[2.625rem]" : "pl-[3.25rem]")}>
          {rest.map((doc) => (
            <li key={doc.path}>
              <Link
                to="/spaces/$spaceId/documents/$"
                params={{ spaceId: run.spaceId, _splat: doc.path }}
                className="group flex h-8 min-w-0 items-center gap-2.5 rounded-lg px-2 text-[0.8125rem] text-reading-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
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
            <li className="flex h-8 items-center px-2 text-[0.8125rem] text-muted-foreground">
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
    <ul className="-mx-2.5">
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
        <div
          key={index}
          className="h-[3.875rem] animate-pulse rounded-xl bg-muted"
        />
      ))}
    </div>
  )
}
