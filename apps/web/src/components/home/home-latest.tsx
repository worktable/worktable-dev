import { Link } from "@tanstack/react-router"
import { useRef, useState, type ReactNode } from "react"
import type { ActivityActor, HomeRun, HomeRunDoc } from "@worktable/types"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { MoreButton, Reveal } from "@/components/home/home-cards"
import { ThreadParticipantAvatar } from "@/components/identity-icons"
import { shortWhen } from "@/lib/activity-format"
import { showTopOf } from "@/lib/motion"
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
export function When({ at, className }: { at: string; className?: string }) {
  return (
    <time
      dateTime={at}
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
 * What a sitting is known by: its newest doc, before any picture it
 * uploaded along the way.
 */
export function leadDoc(run: Pick<HomeRun, "docs">): HomeRunDoc | undefined {
  return (
    run.docs.find((doc) => doc.formatId !== "worktable.file") ?? run.docs[0]
  )
}

/** One sitting: whose it was, the doc it was mostly about, and the rest. */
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
  const row = useRef<HTMLLIElement>(null)
  const lead = leadDoc(run)
  if (!lead) return null
  const rest = run.docs.filter((doc) => doc !== lead)
  const others = rest.length + run.more
  return (
    <li ref={row} className="scroll-mt-14">
      <Link
        to="/spaces/$spaceId/documents/$"
        params={{ spaceId: run.spaceId, _splat: lead.path }}
        className="flex items-start gap-3.5 rounded-xl press-row px-2.5 py-2.5 outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <ActorAvatar actor={run.actor} className="mt-0.5 size-9 text-xs" />
        <span className="min-w-0 flex-1">
          <span className="line-clamp-2 text-[0.9375rem] leading-[1.35rem] font-medium text-foreground">
            {lead.title}
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
            <span className="max-w-[70%] shrink-0 truncate">
              {nameOf(run.actor)} {lead.created ? "created" : "edited"}
            </span>
            {place && (
              <>
                <span aria-hidden className="opacity-50">
                  ·
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                  {place}
                </span>
              </>
            )}
          </span>
        </span>
        <span className="flex h-[1.35rem] shrink-0 items-center gap-2">
          <When at={run.at} />
          {isNew && <NewDot />}
        </span>
      </Link>
      {others > 0 && (
        <div className="pr-2.5 pb-2 pl-[3.75rem]">
          <Reveal open={open} className="-mx-2.5">
            <ul className="pb-2">
              {rest.map((doc) => (
                <li key={doc.path}>
                  <Link
                    to="/spaces/$spaceId/documents/$"
                    params={{ spaceId: run.spaceId, _splat: doc.path }}
                    className="flex min-h-10 min-w-0 items-center gap-2.5 rounded-lg press-row px-2.5 text-sm text-foreground outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <DocumentFormatIcon
                      formatId={doc.formatId}
                      name={doc.path}
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate">{doc.title}</span>
                  </Link>
                </li>
              ))}
              {run.more > 0 && (
                <li className="px-2.5 py-1.5 text-[0.8125rem] text-muted-foreground">
                  And {run.more} more
                </li>
              )}
            </ul>
          </Reveal>
          <MoreButton
            count={others}
            open={open}
            onToggle={() => {
              if (open) showTopOf(row.current)
              setOpen(!open)
            }}
          />
        </div>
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
    <div className="space-y-5">
      {Array.from({ length: 4 }).map((_, index) => (
        <div key={index} className="flex items-center gap-3.5">
          <div className="size-9 shrink-0 animate-pulse rounded-full bg-muted" />
          <div className="h-10 flex-1 animate-pulse rounded-lg bg-muted" />
        </div>
      ))}
    </div>
  )
}
