import { Link } from "@tanstack/react-router"
import { ArrowRight } from "lucide-react"
import { useRef, useState } from "react"
import type {
  ActivityActor,
  HomePlace,
  HomeRun,
  HomeRunDoc,
} from "@worktable/types"
import { cn } from "@worktable/ui/lib/utils"
import { MoreButton, Reveal, Tracker } from "@/components/home/home-cards"
import { ActorAvatar, NewDot, When } from "@/components/home/home-latest"
import { SpaceIcon } from "@/components/spaces/space-icon"
import type { SpaceView } from "@/lib/api"
import { leadDoc } from "@/lib/home"
import { useIsNew } from "@/lib/home-visit"
import { showTopOf } from "@worktable/ui/lib/motion"
import { useActorName } from "@/lib/queries"

/** Docs under each Space before More, one from each of its newest sittings. */
const GROUP_DOCS = 3
/** Docs under the only Space there is. */
const ALONE_DOCS = 8
/** Docs More adds; the Space has the rest. */
const MORE_DOCS = 8

/** A doc, and whose change to it is the newest. */
interface GroupDoc {
  doc: HomeRunDoc
  actor: ActivityActor
}

/**
 * A Space's newest docs, each once: first what each sitting was mostly
 * about, then everything else those sittings touched, newest first.
 */
function groupDocs(
  runs: HomeRun[],
  limit: number
): { shown: GroupDoc[]; rest: GroupDoc[]; uncounted: number } {
  const shown: GroupDoc[] = []
  const rest: GroupDoc[] = []
  const seen = new Set<string>()
  let uncounted = 0
  for (const run of runs) {
    const docs = run.docs.filter((doc) => !seen.has(doc.path))
    uncounted += run.more
    const lead = shown.length < limit ? leadDoc({ docs }) : undefined
    for (const doc of docs) {
      seen.add(doc.path)
      ;(doc === lead ? shown : rest).push({ doc, actor: run.actor })
    }
  }
  const newest = (a: GroupDoc, b: GroupDoc) =>
    Date.parse(b.doc.at) - Date.parse(a.doc.at)
  rest.sort(newest)
  // One sitting alone still fills its place.
  while (shown.length < limit && rest.length > 0) shown.push(rest.shift()!)
  shown.sort(newest)
  return { shown, rest, uncounted }
}

function DocRow({
  spaceId,
  doc,
  actor,
  isNew,
}: GroupDoc & { spaceId: string; isNew: boolean }) {
  const nameOf = useActorName()
  return (
    <li>
      <Link
        to="/spaces/$spaceId/documents/$"
        params={{ spaceId, _splat: doc.path }}
        className="block rounded-lg press-row px-2.5 py-[0.4375rem] outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="flex items-start gap-3">
          <span
            className={cn(
              "line-clamp-2 min-w-0 flex-1 text-[0.9375rem] leading-[1.35rem]",
              isNew ? "font-medium text-foreground" : "text-foreground/75"
            )}
          >
            {doc.title}
          </span>
          {isNew && (
            <span className="flex h-[1.35rem] items-center">
              <NewDot />
            </span>
          )}
        </span>
        <span className="mt-1 flex min-w-0 items-center gap-1.5 text-[0.8125rem] leading-5 text-muted-foreground">
          <ActorAvatar
            actor={actor}
            className="size-5 shrink-0 text-[0.5625rem]"
          />
          <span className="min-w-0 truncate">
            {nameOf(actor)} {doc.created ? "created" : "edited"}
          </span>
          <span aria-hidden className="-mx-0.5 opacity-50">
            ·
          </span>
          <When at={doc.at} className="text-[0.8125rem]" />
        </span>
      </Link>
    </li>
  )
}

/** One Space's newest docs, under its name. */
function SpaceGroup({
  space,
  place,
  runs,
  limit,
  compact,
  isNew,
  order,
}: {
  space: SpaceView
  place: HomePlace
  runs: HomeRun[]
  limit: number
  /** On a phone: a larger icon to tap, and no two weeks. */
  compact: boolean
  isNew: ReturnType<typeof useIsNew>
  order: number
}) {
  const [open, setOpen] = useState(false)
  const section = useRef<HTMLElement>(null)
  const { shown, rest, uncounted } = groupDocs(runs, limit)
  const others = rest.length + uncounted
  const added = rest.slice(0, MORE_DOCS)
  const further = others - added.length
  const row = (item: GroupDoc) => (
    <DocRow
      key={item.doc.path}
      {...item}
      spaceId={space.id}
      isNew={isNew(space.id, item.doc, item.actor)}
    />
  )
  return (
    <section
      ref={section}
      aria-label={space.name}
      style={{ order }}
      className="min-w-0 scroll-mt-4"
    >
      <div
        className={cn("mb-1 flex items-center", compact ? "gap-3" : "gap-2")}
      >
        <Link
          to="/spaces/$spaceId"
          params={{ spaceId: space.id }}
          tabIndex={-1}
          aria-hidden
          className="shrink-0 press-tile"
        >
          <SpaceIcon
            space={space}
            size="lg"
            className={compact ? "size-10 rounded-[11px]" : "size-9"}
          />
        </Link>
        <div className="min-w-0 flex-1">
          <h3 className="flex">
            <Link
              to="/spaces/$spaceId"
              params={{ spaceId: space.id }}
              className={cn(
                "min-w-0 truncate rounded-md text-base leading-5 font-semibold text-foreground outline-none hover:text-primary-text focus-visible:ring-2 focus-visible:ring-ring",
                compact && "py-2.5"
              )}
            >
              {space.name}
            </Link>
          </h3>
          {!compact && (
            <Tracker
              days={place.days}
              who={place.who}
              className="mt-1.5 w-[9.25rem]"
            />
          )}
        </div>
      </div>
      {/* Docs line up under the Space's name. */}
      <div className={compact ? "pl-[3.25rem]" : "pl-11"}>
        <ul className="-mx-2.5">{shown.map(row)}</ul>
        {added.length > 0 && (
          <Reveal open={open} className="-mx-2.5">
            <ul>{added.map(row)}</ul>
          </Reveal>
        )}
        {others > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1.5">
            <MoreButton
              count={others}
              open={open}
              onToggle={() => {
                if (open) showTopOf(section.current)
                setOpen(!open)
              }}
            />
            {open && further > 0 && (
              <Link
                to="/spaces/$spaceId"
                params={{ spaceId: space.id }}
                className="inline-flex min-h-8 min-w-0 items-center gap-1 text-[0.8125rem] text-muted-foreground hover:text-foreground"
              >
                Open Space
                <ArrowRight className="size-3.5 shrink-0" />
              </Link>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/** The newest work in the Spaces that had some, a Space at a time. */
export function SpaceGroups({
  places,
  runs,
  byId,
  compact,
}: {
  places: HomePlace[]
  /** Across Spaces, newest first: what one busy Space alone fills up with. */
  runs: HomeRun[]
  byId: ReadonlyMap<string, SpaceView>
  compact: boolean
}) {
  const isNew = useIsNew()
  const alone = places.length === 1
  const group = (place: HomePlace, index: number) => (
    <SpaceGroup
      key={place.id}
      order={index}
      space={byId.get(place.id)!}
      place={place}
      runs={alone ? runs.filter((run) => run.spaceId === place.id) : place.runs}
      limit={alone ? ALONE_DOCS : GROUP_DOCS}
      compact={compact}
      isNew={isNew}
    />
  )
  if (compact || alone) {
    return <div className="space-y-8">{places.map(group)}</div>
  }
  // Two columns of their own, so opening one Space moves only what is under
  // it. Without the room, they fall into one, in order.
  return (
    <div className="@container/groups">
      <div className="flex flex-col gap-x-6 gap-y-8 @min-[34rem]/groups:flex-row">
        {[0, 1].map((column) => (
          <div
            key={column}
            className="contents min-w-0 flex-1 flex-col gap-8 @min-[34rem]/groups:flex"
          >
            {places.map((place, index) =>
              index % 2 === column ? group(place, index) : null
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

export function SpaceGroupsSkeleton({ compact }: { compact: boolean }) {
  return (
    <div
      className={cn("grid gap-8", !compact && "@min-[54rem]/page:grid-cols-2")}
    >
      {Array.from({ length: compact ? 2 : 4 }).map((_, index) => (
        <div key={index} className="flex gap-3">
          <div className="size-10 shrink-0 animate-pulse rounded-[11px] bg-muted" />
          <div className="flex-1 space-y-3">
            <div className="h-10 w-32 animate-pulse rounded-lg bg-muted" />
            <div className="h-11 animate-pulse rounded-lg bg-muted" />
            <div className="h-11 animate-pulse rounded-lg bg-muted" />
          </div>
        </div>
      ))}
    </div>
  )
}

/** Who worked somewhere, newest first, overlapping. */
export function Faces({
  actors,
  className,
}: {
  actors: ActivityActor[]
  className?: string
}) {
  if (actors.length === 0) return null
  return (
    <span className={cn("flex shrink-0 items-center -space-x-1.5", className)}>
      {actors.map((actor) => (
        <ActorAvatar
          key={actor.id}
          actor={actor}
          className="size-5 text-[0.5625rem] ring-2 ring-background"
        />
      ))}
    </span>
  )
}
