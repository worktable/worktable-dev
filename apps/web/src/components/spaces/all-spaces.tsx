import { Link } from "@tanstack/react-router"
import { Tracker } from "@/components/home/home-cards"
import { When } from "@/components/home/home-latest"
import { Faces } from "@/components/home/space-groups"
import { SpaceIcon } from "@/components/spaces/space-icon"
import { useHomeFeed } from "@/lib/home"
import { SharedSpaceMark } from "./share-space-action"
import { useSpaces, useWorkspace } from "@/lib/queries"
import { getSpaceArchiveInfo } from "@/lib/spaces"

/** Every Space, the most recently active first. */
export function AllSpaces() {
  const shared = useWorkspace().data?.sharedSpaces
  const { data: spaces } = useSpaces()
  const { data: feed } = useHomeFeed()
  const places = new Map((feed?.places ?? []).map((place) => [place.id, place]))
  const shown = (spaces ?? [])
    .filter((space) => !getSpaceArchiveInfo(space))
    .sort((a, b) => {
      const at = (id: string) => places.get(id)?.lastAt ?? ""
      return at(b.id).localeCompare(at(a.id)) || a.name.localeCompare(b.name)
    })
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-8">
      <h1 className="mb-3 font-sans text-[1.65rem] leading-tight font-semibold tracking-tight text-foreground">
        Spaces
      </h1>
      <ul className="divide-y divide-border/60">
        {shown.map((space) => {
          const place = places.get(space.id)
          return (
            <li
              key={space.id}
              className="relative flex min-h-[3.875rem] min-w-0 items-center gap-3.5 py-2"
            >
              <Link
                to="/spaces/$spaceId"
                params={{ spaceId: space.id }}
                aria-label={space.name}
                className="absolute -inset-x-2 inset-y-0 rounded-lg press-row outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              />
              <SpaceIcon space={space} size="lg" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-[0.9375rem] leading-5 font-medium text-foreground">
                  <span className="truncate">{space.name}</span>
                  <SharedSpaceMark
                    waiting={shared?.spaces[space.id]?.waiting}
                  />
                </span>
                {place && (
                  <Tracker
                    days={place.days}
                    who={place.who}
                    className="mt-1.5 w-[9.1rem]"
                  />
                )}
              </span>
              {place && (
                <>
                  <Faces actors={place.actors} />
                  <span className="w-[3.75rem] shrink-0 text-right">
                    <When at={place.lastAt} />
                  </span>
                </>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
