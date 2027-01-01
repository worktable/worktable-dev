import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { Plus, Users, ChevronRight, Search } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { Button } from "@worktable/ui/components/button"
import { ItemGroup } from "@worktable/ui/components/item"
import { TooltipProvider } from "@worktable/ui/components/tooltip"
import { sectionHeading } from "@/components/home/home-cards"
import { LatestSkeleton } from "@/components/home/home-latest"
import { SpaceIcon } from "@/components/spaces/space-icon"
import { SpaceNewMenu } from "@/components/spaces/space-new-menu"
import { SpaceOverview } from "@/components/spaces/space-overview"
import { ThreadListRow } from "@/components/threads/thread-list"
import { guestSpace } from "@/lib/guest-space"
import { useSpace } from "@/lib/queries"
import { useThreads } from "@/lib/threads-queries"
import { guestAgentsQuery, knowsGuestAgents } from "./guest-agent"
import { openOutside } from "./host"

import type { SearchState } from "@/components/search/search-palette"
const SearchPalette = lazy(() => import("@/components/search/search-palette"))
const People = lazy(() => import("./people"))
const { space } = guestSpace!
const spaceId = space.id

export function GuestHomeHeader() {
  const { data } = useSpace(spaceId)
  const [search, setSearch] = useState<SearchState>({
    query: "",
    kind: null,
    spaceId,
  })
  const [searching, setSearching] = useState(false)
  const [people, setPeople] = useState(false)
  return (
    <>
      <SpaceIcon space={data?.space ?? space} className="ml-2" />
      <h1 className="min-w-0 flex-1 truncate px-2 text-base font-semibold">
        {data?.space.name ?? space.name}
      </h1>
      <Button
        variant="ghost"
        size="icon"
        className="size-11"
        aria-label="Search"
        onClick={() => setSearching(true)}
      >
        <Search />
      </Button>
      {searching && (
        <Suspense fallback={null}>
          <SearchPalette
            open
            onOpenChange={setSearching}
            state={search}
            onStateChange={setSearch}
          />
        </Suspense>
      )}
      <Button
        variant="ghost"
        size="icon"
        className="size-11"
        aria-label="People"
        onClick={() => setPeople(true)}
      >
        <Users />
      </Button>
      <SpaceNewMenu
        spaceId={spaceId}
        trigger={
          <Button
            size="icon"
            variant="ghost"
            className="size-11 text-primary-text"
            aria-label="New"
          >
            <Plus />
          </Button>
        }
      />
      {people && (
        <Suspense fallback={null}>
          <People onClose={() => setPeople(false)} />
        </Suspense>
      )}
    </>
  )
}

function Threads() {
  const threads = useThreads({ kind: "space", spaceId })
  return (
    <section aria-label="Threads">
      <h2 className={sectionHeading}>
        <Link
          className="inline-flex items-center gap-1"
          to="/spaces/$spaceId/threads/$"
          params={{ spaceId, _splat: "" }}
          search={{}}
        >
          Threads <ChevronRight className="size-4 text-muted-foreground" />
        </Link>
      </h2>
      {threads.isPending ? (
        <LatestSkeleton />
      ) : !threads.data ? (
        <Button variant="outline" onClick={() => void threads.refetch()}>
          Try Again
        </Button>
      ) : threads.data.threads.length ? (
        <TooltipProvider delay={350}>
          <ItemGroup className="-mx-3 mt-2 w-auto gap-1">
            {threads.data.threads.slice(0, 4).map((thread) => (
              <ThreadListRow
                key={thread.id}
                thread={thread}
                active={false}
                location={null}
                threadLink={(_, id) => ({
                  to: "/spaces/$spaceId/threads/$",
                  params: { spaceId, _splat: id },
                  search: {},
                })}
              />
            ))}
          </ItemGroup>
        </TooltipProvider>
      ) : (
        <p className="mt-2 text-sm text-muted-foreground">No active threads</p>
      )}
    </section>
  )
}

/** For a guest who hasn't connected an agent yet: here, they can bring one. */
function BringAgent() {
  const { data } = useQuery({
    ...guestAgentsQuery,
    enabled: knowsGuestAgents(),
  })
  if (!data || data.agents.length) return null
  return (
    <section aria-label="Your Agent">
      <h2 className={sectionHeading}>Your Agent</h2>
      <p className="mt-1 mb-3 text-sm text-muted-foreground">
        It can work here too, and answer people.
      </p>
      <Button variant="outline" onClick={() => openOutside(data.connect)}>
        Connect an Agent
      </Button>
    </section>
  )
}

export default function GuestHome() {
  const { data, isError, refetch } = useSpace(spaceId)
  return (
    <SpaceOverview
      spaceId={spaceId}
      space={data?.space}
      spaceName={data?.space.name ?? space.name}
      pins={data ? (data.pins ?? []) : undefined}
      onRetryPins={isError ? () => void refetch() : undefined}
      canEdit
      guestThreads={<Threads />}
      guestEnd={<BringAgent />}
    />
  )
}
