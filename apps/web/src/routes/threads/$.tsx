import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { useMessageOpenings } from "@/lib/message-openings"
import { useCallback, useMemo, useState } from "react"
import type { ThreadLocation } from "@worktable/types"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import { ThreadViewSelect } from "@/components/threads/thread-view-select"
import { ThreadsView } from "@/components/threads/threads-view"
import { useShownThreadView, useThreadListFilter } from "@/lib/thread-lifetime"
import {
  threadMessageSearch,
  threadViewSearch,
  withoutMessage,
  type ThreadListView,
  type ThreadMessageSearch,
  type ThreadViewSearch,
} from "@/lib/thread-list-view"
import { useSpaces } from "@/lib/queries"
import { threadScopeContains, type ThreadListScope } from "@/lib/threads-api"
import {
  preloadThread,
  preloadThreadParticipants,
  threadsQueryOptions,
} from "@/lib/threads-queries"
import { useWorktableThreadSubscription } from "@/lib/ws"

interface ThreadsSearch extends ThreadViewSearch, ThreadMessageSearch {
  location: "all" | "worktable" | "space"
  spaceId?: string
}

export const Route = createFileRoute("/threads/$")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): ThreadsSearch => {
    const location =
      search.location === "worktable" || search.location === "space"
        ? search.location
        : "all"
    const spaceId =
      location === "space" && typeof search.spaceId === "string"
        ? search.spaceId
        : undefined
    return {
      location: spaceId ? location : location === "space" ? "all" : location,
      spaceId,
      ...threadViewSearch(search.view),
      ...threadMessageSearch(search.message),
    }
  },
  beforeLoad: ({ context, search, params, preload }) => {
    const scope = searchToScope(search)
    void context.queryClient.prefetchQuery(
      threadsQueryOptions(scope, search.view === "archived")
    )
    const selected = parseSelectedThread(params._splat)
    // As the view asks: the open thread's location, else where a new thread
    // would start.
    preloadThreadParticipants(
      context.queryClient,
      selected.threadId
        ? selected.location
        : scope.kind === "space"
          ? scope
          : { kind: "worktable" }
    )
    if (preload && selected.threadId) {
      preloadThread(context.queryClient, selected.location, selected.threadId)
    }
  },
  component: GlobalThreadsPage,
})

function searchToScope(search: ThreadsSearch): ThreadListScope {
  if (search.location === "worktable") return { kind: "worktable" }
  if (search.location === "space" && search.spaceId) {
    return { kind: "space", spaceId: search.spaceId }
  }
  return { kind: "all" }
}

function parseSelectedThread(splat: string | undefined): {
  location: ThreadLocation
  threadId: string
} {
  const parts = (splat ?? "").split("/").filter(Boolean)
  if (parts[0] === "worktable" && parts.length === 2) {
    return { location: { kind: "worktable" }, threadId: parts[1]! }
  }
  if (parts[0] === "spaces" && parts.length === 3) {
    return {
      location: { kind: "space", spaceId: parts[1]! },
      threadId: parts[2]!,
    }
  }
  return { location: { kind: "worktable" }, threadId: "" }
}

function threadSplat(location: ThreadLocation, threadId: string): string {
  return location.kind === "worktable"
    ? `worktable/${threadId}`
    : `spaces/${location.spaceId}/${threadId}`
}

function GlobalThreadsPage() {
  const { _splat } = Route.useParams()
  // The message a search opened the thread at belongs to that thread alone.
  const routeSearch = Route.useSearch()
  const message = routeSearch.message
  // Choosing the same result again leaves the address alone; the count moves.
  const openKey = String(useMessageOpenings())
  const search = useMemo(() => withoutMessage(routeSearch), [routeSearch])
  const navigate = useNavigate()
  const spacesQuery = useSpaces()
  const spaces = spacesQuery.data ?? []
  const activeSpaces = spaces.filter((space) => {
    const archive = space.settings["archive"]
    return (
      !archive ||
      typeof archive !== "object" ||
      typeof (archive as Record<string, unknown>)["archivedAt"] !== "string"
    )
  })
  const scope = searchToScope(search)
  const selected = parseSelectedThread(_splat)
  const scopeKey =
    scope.kind === "space" ? `space:${scope.spaceId}` : scope.kind
  const defaultCreateLocation: ThreadLocation =
    scope.kind === "space" ? scope : { kind: "worktable" }
  const [createLocationOverride, setCreateLocationOverride] = useState<{
    scopeKey: string
    location: ThreadLocation
  } | null>(null)
  const createLocation =
    createLocationOverride?.scopeKey === scopeKey
      ? createLocationOverride.location
      : defaultCreateLocation
  const setCreateLocation = (location: ThreadLocation) =>
    setCreateLocationOverride({ scopeKey, location })
  useWorktableThreadSubscription()
  const threadLink = useCallback(
    (location: ThreadLocation, threadId: string) => ({
      to: "/threads/$" as const,
      params: { _splat: threadSplat(location, threadId) },
      search,
    }),
    [search]
  )

  const spaceNames = new Map(spaces.map((space) => [space.id, space.name]))
  const locationLabel = (location: ThreadLocation) =>
    location.kind === "worktable"
      ? "Worktable"
      : (spaceNames.get(location.spaceId) ?? "Space")

  const setFilter = (value: string) => {
    const next: ThreadsSearch = {
      ...(value === "worktable"
        ? { location: "worktable" }
        : value.startsWith("space:")
          ? { location: "space", spaceId: value.slice("space:".length) }
          : { location: "all" }),
      ...(search.view ? { view: search.view } : {}),
    }
    const nextScope = searchToScope(next)
    const keepSelection =
      Boolean(selected.threadId) &&
      threadScopeContains(nextScope, selected.location)
    void navigate({
      to: "/threads/$",
      params: { _splat: keepSelection ? _splat : "" },
      search: next,
    })
  }

  const [filter, rememberFilter] = useThreadListFilter()
  // The list shows the open thread even when the remembered filter doesn't.
  const [view, pickView] = useShownThreadView(
    selected.location,
    selected.threadId,
    search.view ?? filter
  )
  const setView = (next: ThreadListView) => {
    pickView()
    if (next !== "archived") rememberFilter(next)
    if ((next === "archived") === (search.view === "archived")) return
    void navigate({
      to: "/threads/$",
      params: { _splat },
      search: {
        location: search.location,
        ...(search.spaceId ? { spaceId: search.spaceId } : {}),
        ...threadViewSearch(next),
      },
    })
  }

  const filterValue =
    scope.kind === "all"
      ? "all"
      : scope.kind === "worktable"
        ? "worktable"
        : `space:${scope.spaceId}`

  return (
    <ThreadsView
      listScope={scope}
      view={view}
      onViewChange={setView}
      threadId={selected.threadId}
      {...(message ? { openAt: message, openKey } : {})}
      selectedLocation={selected.location}
      createLocation={createLocation}
      showLocations={scope.kind === "all"}
      locationLabel={locationLabel}
      headerControl={
        <div className="flex gap-2">
          <ThreadViewSelect
            value={view}
            onChange={setView}
            className="w-auto shrink-0"
          />
          <Select
            value={filterValue}
            onValueChange={(value) => {
              if (value) setFilter(value)
            }}
          >
            <SelectTrigger
              aria-label="Thread location filter"
              className="min-w-0 flex-1"
            >
              <SelectValue>
                {scope.kind === "all"
                  ? "All Spaces"
                  : scope.kind === "worktable"
                    ? "Worktable"
                    : (spaceNames.get(scope.spaceId) ?? "Space")}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Spaces</SelectItem>
              <SelectItem value="worktable">Worktable</SelectItem>
              {activeSpaces.map((space) => (
                <SelectItem key={space.id} value={`space:${space.id}`}>
                  {space.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      }
      locationControl={
        <ThreadLocationControl
          spaces={activeSpaces}
          value={createLocation}
          onChange={setCreateLocation}
        />
      }
      threadLink={threadLink}
      onNavigateNew={() => {
        void navigate({
          to: "/threads/$",
          params: { _splat: "" },
          search,
        })
      }}
    />
  )
}

function ThreadLocationControl({
  spaces,
  value,
  onChange,
}: {
  spaces: Array<{ id: string; name: string }>
  value: ThreadLocation
  onChange: (location: ThreadLocation) => void
}) {
  const selectedValue =
    value.kind === "worktable" ? "worktable" : `space:${value.spaceId}`
  const selectedLabel =
    value.kind === "worktable"
      ? "Worktable"
      : (spaces.find((space) => space.id === value.spaceId)?.name ?? "Space")

  return (
    <Select
      value={selectedValue}
      onValueChange={(nextValue) => {
        if (!nextValue) return
        onChange(
          nextValue === "worktable"
            ? { kind: "worktable" }
            : {
                kind: "space",
                spaceId: nextValue.slice("space:".length),
              }
        )
      }}
    >
      <SelectTrigger
        aria-label="Thread location"
        className="h-8 w-auto max-w-40 shrink-0 rounded-full border-transparent bg-transparent px-2.5 text-xs shadow-none hover:bg-muted max-sm:h-11"
      >
        <SelectValue>{selectedLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="worktable">Worktable</SelectItem>
        {spaces.map((space) => (
          <SelectItem key={space.id} value={`space:${space.id}`}>
            {space.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
