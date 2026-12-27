import { Link } from "@tanstack/react-router"
import type { ActivityActor, HomePlace, HomeRun } from "@worktable/types"
import { cn } from "@worktable/ui/lib/utils"
import { ActorAvatar, RunRow } from "@/components/home/home-latest"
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

/** One Space's newest work, under its name. */
export function SpaceGroup({
  space,
  runs,
  isNew,
}: {
  space: SpaceView
  runs: HomeRun[]
  isNew: (run: HomeRun) => boolean
}) {
  return (
    <section aria-label={space.name} className="min-w-0">
      <h3 className="mb-0.5 flex">
        <Link
          to="/spaces/$spaceId"
          params={{ spaceId: space.id }}
          className="flex min-h-8 min-w-0 items-center gap-2.5 rounded-lg text-sm font-semibold text-foreground outline-none hover:text-primary-text focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SpaceIcon space={space} size="sm" />
          <span className="min-w-0 truncate">{space.name}</span>
        </Link>
      </h3>
      {/* Docs line up under the Space's name; its icon's column holds the
          marks for new ones. */}
      <ul className="@container/rows -mr-2.5 ml-5">
        {runs.map((run) => (
          <RunRow key={run.id} run={run} isNew={isNew(run)} />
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
}: {
  places: HomePlace[]
  /** Across Spaces, newest first: what one busy Space alone fills up with. */
  runs: HomeRun[]
  byId: ReadonlyMap<string, SpaceView>
  isNew: (run: HomeRun) => boolean
}) {
  const alone = places.length === 1
  return (
    <div className="space-y-6">
      {places.map((place) => (
        <SpaceGroup
          key={place.id}
          space={byId.get(place.id)!}
          runs={
            alone
              ? runs.filter((run) => run.spaceId === place.id)
              : place.runs.slice(0, GROUP_ROWS)
          }
          isNew={isNew}
        />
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
