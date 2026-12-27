import { Link } from "@tanstack/react-router"
import type { HomePlace } from "@worktable/types"
import { SpaceIcon } from "@/components/spaces/space-icon"
import type { SpaceView } from "@/lib/api"

/** Two rows of Spaces; the page behind All has the rest. */
const GRID_SPACES = 8

/** On a phone: the Spaces to go to, the ones with new work first. */
export function SpacesGrid({
  spaces,
  places,
}: {
  spaces: SpaceView[]
  places: HomePlace[]
}) {
  const rank = new Map(places.map((place, index) => [place.id, index]))
  const ordered = [...spaces].sort(
    (a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) || 0
  )
  return (
    <ul className="grid grid-cols-4 gap-x-2 gap-y-5 pt-1">
      {ordered.slice(0, GRID_SPACES).map((space) => (
        <li key={space.id} className="min-w-0">
          <Link
            to="/spaces/$spaceId"
            params={{ spaceId: space.id }}
            className="flex press-tile flex-col items-center gap-1.5 rounded-xl text-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <SpaceIcon
              space={space}
              size="lg"
              className="size-14 rounded-[1.05rem] [&_svg]:size-6"
            />
            <span className="line-clamp-2 w-full text-xs leading-4 font-medium [overflow-wrap:anywhere] text-foreground">
              {space.name}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}
