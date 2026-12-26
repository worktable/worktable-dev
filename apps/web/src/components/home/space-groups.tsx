import { Link } from "@tanstack/react-router"
import type { ActivityActor, HomePlace, HomeRun } from "@worktable/types"
import { cn } from "@worktable/ui/lib/utils"
import { Tracker } from "@/components/home/home-cards"
import { ActorAvatar, RunRow, When } from "@/components/home/home-latest"
import { SpaceIcon } from "@/components/spaces/space-icon"
import type { SpaceView } from "@/lib/api"
import { useIsNew } from "@/lib/home-visit"

/** Sittings under each Space; more open the Space. */
const GROUP_ROWS = 3

/** Whether a sitting's row leads with something new to the reader. */
export function useNewRuns(): (run: HomeRun) => boolean {
  const isNew = useIsNew()
  return (run) =>
    run.docs[0] !== undefined && isNew(run.spaceId, run.docs[0], run.actor)
}

/** One Space's newest work, under its name and its last two weeks. */
export function SpaceGroup({
  space,
  place,
  runs,
  isNew,
  compact = false,
}: {
  space: SpaceView
  place: HomePlace
  runs: HomeRun[]
  isNew: (run: HomeRun) => boolean
  /** On a phone: a smaller heading without the two weeks. */
  compact?: boolean
}) {
  return (
    <section aria-label={space.name} className="@container/group min-w-0">
      <div className="relative mb-1.5 flex min-w-0 items-center gap-3">
        <SpaceIcon
          space={space}
          size="lg"
          className={cn(compact && "size-7 rounded-lg [&_svg]:size-4")}
        />
        <div className="min-w-0">
          <h3 className="truncate text-base leading-5 font-semibold text-foreground">
            <Link
              to="/spaces/$spaceId"
              params={{ spaceId: space.id }}
              className="outline-none after:absolute after:inset-0 after:rounded-lg hover:text-primary-text focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {space.name}
            </Link>
          </h3>
          {!compact && (
            // Over the heading's link, so each day can say what it holds.
            <Tracker
              days={place.days}
              who={place.who}
              className="z-10 mt-1.5 w-[8.1rem]"
            />
          )}
        </div>
        {runs[0] && (
          <span className="ml-auto self-start @min-[19rem]/group:hidden">
            <When at={runs[0].at} />
          </span>
        )}
      </div>
      <ul className="-mx-2.5">
        {runs.map((run) => (
          <RunRow key={run.id} run={run} dense isNew={isNew(run)} />
        ))}
      </ul>
    </section>
  )
}

/** The newest work in the Spaces that had some, a Space at a time. */
export function SpaceGroups({
  places,
  runs,
  byId,
  isNew,
  compact = false,
}: {
  places: HomePlace[]
  /** Across Spaces, newest first: what one busy Space alone fills up with. */
  runs: HomeRun[]
  byId: ReadonlyMap<string, SpaceView>
  isNew: (run: HomeRun) => boolean
  compact?: boolean
}) {
  const alone = places.length === 1
  return (
    <div className="@container/groups">
      <div
        className={cn(
          "grid grid-cols-1 gap-x-9 gap-y-8",
          !alone &&
            "@min-[31rem]/groups:grid-cols-2 @min-[52rem]/groups:grid-cols-3"
        )}
      >
        {places.map((place) => (
          <SpaceGroup
            key={place.id}
            space={byId.get(place.id)!}
            place={place}
            runs={
              alone
                ? runs.filter((run) => run.spaceId === place.id)
                : place.runs.slice(0, GROUP_ROWS)
            }
            isNew={isNew}
            compact={compact}
          />
        ))}
      </div>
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
