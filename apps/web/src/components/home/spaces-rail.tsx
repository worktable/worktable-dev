import { Link } from "@tanstack/react-router"
import { LayoutGrid } from "lucide-react"
import type { HomePlace, HomeRun } from "@worktable/types"
import { SpaceIcon } from "@/components/spaces/space-icon"
import type { SpaceView } from "@/lib/api"

/** Spaces in the rail; the page behind its last tile has them all. */
const RAIL_SPACES = 8
/** The feed lists this many of a Space's sittings, so a count ends there. */
const COUNTED_RUNS = 6

const tileClass =
  "flex w-[4.25rem] shrink-0 snap-start flex-col items-center gap-1.5 rounded-xl py-1 text-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
const labelClass =
  "line-clamp-2 w-full text-xs leading-4 font-medium text-foreground [overflow-wrap:anywhere]"

/** On a phone: the Spaces, the ones with new work first. */
export function SpacesRail({
  spaces,
  places,
  isNew,
}: {
  spaces: SpaceView[]
  places: HomePlace[]
  isNew: (run: HomeRun) => boolean
}) {
  if (spaces.length < 2) return null
  const rank = new Map(places.map((place, index) => [place.id, index]))
  const ordered = [...spaces].sort(
    (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0
  )
  return (
    <nav
      aria-label="Spaces"
      className="-mx-4 -mt-2 no-scrollbar flex scroll-px-3 items-start gap-1.5 overflow-x-auto px-3 pt-2"
    >
      {ordered.slice(0, RAIL_SPACES).map((space) => {
        const count = (places[rank.get(space.id) ?? -1]?.runs ?? []).filter(
          isNew
        ).length
        return (
          <Link
            key={space.id}
            to="/spaces/$spaceId"
            params={{ spaceId: space.id }}
            aria-label={count > 0 ? `${space.name}, ${count} new` : space.name}
            className={tileClass}
          >
            <span className="relative">
              <SpaceIcon
                space={space}
                size="lg"
                className="size-14 rounded-[1.05rem] [&_svg]:size-6"
              />
              {count > 0 && (
                <span className="absolute -top-1 -right-1 flex h-[1.125rem] min-w-[1.125rem] items-center justify-center rounded-full bg-primary px-1 text-[0.625rem] font-semibold text-primary-foreground tabular-nums ring-2 ring-background">
                  {count >= COUNTED_RUNS ? `${COUNTED_RUNS}+` : count}
                </span>
              )}
            </span>
            <span className={labelClass}>{space.name}</span>
          </Link>
        )
      })}
      {spaces.length > 4 && (
        <Link to="/spaces" className={tileClass}>
          <span className="flex size-14 items-center justify-center rounded-[1.05rem] border border-border text-muted-foreground">
            <LayoutGrid className="size-5" />
          </span>
          <span className={labelClass}>All {spaces.length}</span>
        </Link>
      )}
    </nav>
  )
}
