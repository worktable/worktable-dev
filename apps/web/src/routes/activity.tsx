import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { Clock3, Folder, Users } from "lucide-react"
import { EmptyPlace } from "@worktable/ui/components/empty-place"
import { useMemo, useState } from "react"
import type { ActivityEntry } from "@worktable/types"
import { Checkbox } from "@worktable/ui/components/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import { Button } from "@worktable/ui/components/button"
import {
  ActivityItem,
  ActivityList,
  ActorBadge,
} from "@/components/home/activity-feed"
import { groupByDay } from "@/lib/activity-format"
import { useActivityAgents, useActivityPages } from "@/lib/activity"
import { useSpaces } from "@/lib/queries"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import type { RevertGroup } from "@/components/records/activity-revert-dialog"
import { ActivityRevert } from "@/components/records/activity-revert"

/** Lines whose records can be put back: what was changed, archived or restored. */
function revertable(entry: ActivityEntry): boolean {
  return (
    entry.target.kind === "collection" &&
    entry.spaceId !== null &&
    (entry.action === "records.updated" ||
      entry.action === "records.archived" ||
      entry.action === "records.restored") &&
    Boolean(entry.records?.length) &&
    Boolean(entry.calls?.length)
  )
}

/**
 * One picked record, with the calls whose changes to it go back: those of
 * each line it was picked on, as the line was then. Kept apart from the
 * lines, which a refresh can renew when more changes join them.
 */
interface Pick {
  spaceId: string
  collectionId: string
  id: string
  calls: ReadonlySet<string>
}

type Picks = ReadonlyMap<string, Pick>

function pickKey(entry: ActivityEntry, id: string): string | null {
  return entry.target.kind === "collection" && entry.spaceId
    ? `${entry.spaceId}/${entry.target.collectionId}/${id}`
    : null
}

/** Whether a record is picked on this line: picked with one of its calls. */
function pickedOn(picks: Picks, entry: ActivityEntry, id: string): boolean {
  const key = pickKey(entry, id)
  const pick = key ? picks.get(key) : undefined
  return Boolean(pick && entry.calls?.some((call) => pick.calls.has(call)))
}

/** Pick or unpick some of a line's records, touching only that line's calls. */
function withPicked(picks: Picks, entry: ActivityEntry, ids: readonly string[], on: boolean): Picks {
  if (entry.target.kind !== "collection" || !entry.spaceId) return picks
  const next = new Map(picks)
  for (const id of ids) {
    const key = pickKey(entry, id)!
    const calls = new Set(next.get(key)?.calls ?? [])
    for (const call of entry.calls ?? []) {
      if (on) calls.add(call)
      else calls.delete(call)
    }
    if (calls.size > 0) next.set(key, { spaceId: entry.spaceId, collectionId: entry.target.collectionId, id, calls })
    else next.delete(key)
  }
  return next
}

/** The picked records of each collection, each with the calls whose changes go back. */
function revertGroups(picks: Picks): RevertGroup[] {
  const groups = new Map<string, RevertGroup>()
  for (const pick of picks.values()) {
    const key = `${pick.spaceId}/${pick.collectionId}`
    const group = groups.get(key) ?? { spaceId: pick.spaceId, collectionId: pick.collectionId, records: [] }
    groups.set(key, group)
    group.records.push({ id: pick.id, calls: [...pick.calls] })
  }
  return [...groups.values()]
}

interface ActivitySearch {
  spaceId?: string
  actor?: "person" | "agent"
  /** One agent, by its activity actor id. */
  agent?: string
}

export const Route = createFileRoute("/activity")({
  validateSearch: (search: Record<string, unknown>): ActivitySearch => ({
    ...(typeof search["spaceId"] === "string" && search["spaceId"]
      ? { spaceId: search["spaceId"] }
      : {}),
    ...(search["actor"] === "person" || search["actor"] === "agent"
      ? { actor: search["actor"] }
      : {}),
    ...(typeof search["agent"] === "string" && search["agent"]
      ? { agent: search["agent"] }
      : {}),
  }),
  component: ActivityPage,
})

const ACTORS: Record<string, string> = {
  all: "Everyone",
  person: "You",
  agent: "All agents",
}

function ActivityPage() {
  const search = Route.useSearch()
  const navigate = useNavigate({ from: "/activity" })
  const { data: spaces } = useSpaces()
  const pages = useActivityPages({
    ...(search.spaceId ? { spaceId: search.spaceId } : {}),
    ...(search.agent
      ? { actorId: search.agent }
      : search.actor
        ? { actor: search.actor }
        : {}),
    limit: 50,
  })
  const { data: agentData } = useActivityAgents(search.spaceId)
  const agents = agentData?.agents ?? []
  const who = search.agent ? `agent:${search.agent}` : (search.actor ?? "all")
  const names = useMemo(
    () => new Map((spaces ?? []).map((space) => [space.id, space.name])),
    [spaces]
  )
  const activeSpaces = (spaces ?? []).filter(
    (space) => !getSpaceArchiveInfo(space) || space.id === search.spaceId
  )
  const entries = pages.data?.pages.flatMap((page) => page.entries) ?? []
  // Select: tick lines, or records in an opened line, and undo them together.
  const [selecting, setSelecting] = useState(false)
  const [picks, setPicks] = useState<Picks>(new Map())
  const [undoing, setUndoing] = useState(false)
  const pickedCount = picks.size
  const stopSelecting = () => {
    setSelecting(false)
    setPicks(new Map())
    setUndoing(false)
  }

  const setSearch = (next: ActivitySearch) =>
    void navigate({ search: next, replace: true })

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-8 lg:py-10">
      <h1
        data-page-title
        className="mb-5 font-display text-3xl font-semibold tracking-tight text-foreground sm:text-[2rem]"
      >
        Activity
      </h1>
      <div className="flex flex-wrap gap-2">
        <Select
          value={search.spaceId ?? "all"}
          onValueChange={(value) =>
            setSearch({
              ...search,
              spaceId: !value || value === "all" ? undefined : String(value),
            })
          }
        >
          <SelectTrigger aria-label="Filter by Space" className="h-8 w-auto">
            <Folder className="size-3.5 text-muted-foreground" />
            <SelectValue>
              {(value: string) =>
                value === "all" ? "All Spaces" : (names.get(value) ?? value)
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Spaces</SelectItem>
            {activeSpaces.map((space) => (
              <SelectItem key={space.id} value={space.id}>
                {space.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={who}
          onValueChange={(value) => {
            const next = String(value ?? "all")
            setSearch({
              ...(search.spaceId ? { spaceId: search.spaceId } : {}),
              ...(next === "person" || next === "agent" ? { actor: next } : {}),
              ...(next.startsWith("agent:") ? { agent: next.slice(6) } : {}),
            })
          }}
        >
          <SelectTrigger aria-label="Filter by who" className="h-8 w-auto">
            <Users className="size-3.5 text-muted-foreground" />
            <SelectValue>
              {(value: string) =>
                value.startsWith("agent:")
                  ? (agents.find((agent) => `agent:${agent.id}` === value)
                      ?.name ?? "Agent")
                  : (ACTORS[value] ?? ACTORS["all"])
              }
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {Object.entries(ACTORS).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
            {agents.length > 0 && <SelectSeparator />}
            {agents.map((agent) => (
              <SelectItem key={agent.id} value={`agent:${agent.id}`}>
                <span className="flex items-center gap-2">
                  <ActorBadge actor={agent} />
                  {agent.name ?? "Agent"}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
        >
          {selecting ? "Done" : "Select"}
        </Button>
      </div>

      {pages.isPending ? (
        <div className="mt-8 space-y-3">
          {Array.from({ length: 8 }).map((_, index) => (
            <div
              key={index}
              className="h-10 animate-pulse rounded-lg bg-muted"
            />
          ))}
        </div>
      ) : pages.isError && !pages.data ? (
        <p className="mt-8 text-sm text-muted-foreground">
          Couldn’t load activity.{" "}
          <button
            type="button"
            className="text-primary-text hover:underline"
            onClick={() => void pages.refetch()}
          >
            Try again
          </button>
        </p>
      ) : entries.length === 0 ? (
        <EmptyPlace
          icon={Clock3}
          title="Nothing here yet"
          description="What you and your agents do shows up here."
        />
      ) : (
        <div className="mt-4">
          {groupByDay(entries).map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h2 className="mt-6 mb-1 flex items-center gap-3 text-xs font-semibold text-foreground after:h-px after:flex-1 after:bg-border">
                {group.label}
              </h2>
              <ActivityList>
                {group.items.map((entry, index) => {
                  const can = selecting && revertable(entry)
                  const lineRecords = new Set((entry.records ?? []).filter((id) => pickedOn(picks, entry, id)))
                  const all = lineRecords.size === (entry.records?.length ?? 0)
                  return (
                    <ActivityItem
                      key={entry.id}
                      entry={entry}
                      last={index === group.items.length - 1}
                      spaceName={
                        entry.spaceId && !search.spaceId
                          ? names.get(entry.spaceId)
                          : undefined
                      }
                      {...(selecting
                        ? {
                            muted: !can,
                            leading: (
                              <span className="relative z-20 flex w-15 shrink-0 self-start pt-0.5">
                                {can && (
                                  <Checkbox
                                    aria-label="Select"
                                    checked={lineRecords.size > 0 && all}
                                    indeterminate={lineRecords.size > 0 && !all}
                                    onCheckedChange={() =>
                                      setPicks((current) => withPicked(current, entry, entry.records ?? [], !(lineRecords.size > 0 && all)))
                                    }
                                  />
                                )}
                              </span>
                            ),
                          }
                        : {})}
                      {...(can
                        ? {
                            pick: {
                              picked: lineRecords,
                              onPick: (id: string) =>
                                setPicks((current) => withPicked(current, entry, [id], !lineRecords.has(id))),
                            },
                          }
                        : {})}
                    />
                  )
                })}
              </ActivityList>
            </section>
          ))}
          {pages.hasNextPage && (
            <Button
              variant="outline"
              size="sm"
              className="mt-6"
              disabled={pages.isFetchingNextPage}
              onClick={() => void pages.fetchNextPage()}
            >
              {pages.isFetchingNextPage ? "Loading…" : "Show older"}
            </Button>
          )}
        </div>
      )}
      {/* Outside the list, so picks stay in reach when a filter hides their lines. */}
      {selecting && pickedCount > 0 && (
        <div className="sticky bottom-0 z-30 mt-6 flex items-center gap-2 border-t border-border bg-background py-3">
          <span className="mr-auto text-sm text-foreground">{pickedCount} selected</span>
          <Button variant="ghost" size="sm" onClick={() => setPicks(new Map())}>
            Clear
          </Button>
          <Button size="sm" onClick={() => setUndoing(true)}>
            Undo
          </Button>
        </div>
      )}
      {undoing && (
        <ActivityRevert
          groups={revertGroups(picks)}
          onOpenChange={(open) => !open && setUndoing(false)}
          onDone={stopSelecting}
        />
      )}
    </div>
  )
}
