import { createFileRoute, useNavigate } from "@tanstack/react-router"
import { Folder, Users } from "lucide-react"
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
 * Records picked on one line, with the calls the line had when they were
 * picked: only those calls' changes go back. Kept apart from the line itself,
 * which a refresh can renew when more changes join it.
 */
interface Pick {
  spaceId: string
  collectionId: string
  /** Each record picked, with the line's calls when that record was picked. */
  records: ReadonlyMap<string, readonly string[]>
}

/** The pick a line belongs to: same collection, and a call in common. */
function pickOf(picks: readonly Pick[], entry: ActivityEntry): Pick | undefined {
  if (entry.target.kind !== "collection") return undefined
  const { collectionId } = entry.target
  return picks.find(
    (pick) =>
      pick.spaceId === entry.spaceId &&
      pick.collectionId === collectionId &&
      Boolean(entry.calls?.some((call) => [...pick.records.values()].some((calls) => calls.includes(call))))
  )
}

/** The picked records of each collection, each with every call whose changes go back. */
function revertGroups(picks: readonly Pick[]): RevertGroup[] {
  const groups = new Map<string, { spaceId: string; collectionId: string; calls: Map<string, Set<string>> }>()
  for (const pick of picks) {
    const key = `${pick.spaceId}/${pick.collectionId}`
    const group = groups.get(key) ?? { spaceId: pick.spaceId, collectionId: pick.collectionId, calls: new Map() }
    groups.set(key, group)
    for (const [id, picked] of pick.records) {
      const calls = group.calls.get(id) ?? new Set<string>()
      for (const call of picked) calls.add(call)
      group.calls.set(id, calls)
    }
  }
  return [...groups.values()].map(({ spaceId, collectionId, calls }) => ({
    spaceId,
    collectionId,
    records: [...calls].map(([id, set]) => ({ id, calls: [...set] })),
  }))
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
  const [picks, setPicks] = useState<readonly Pick[]>([])
  const [undoing, setUndoing] = useState(false)
  const pickedCount = picks.reduce((n, pick) => n + pick.records.size, 0)
  const setLine = (entry: ActivityEntry, records: ReadonlySet<string>) =>
    setPicks((current) => {
      const pick = pickOf(current, entry)
      const rest = current.filter((other) => other !== pick)
      if (records.size === 0 || entry.target.kind !== "collection" || !entry.spaceId) return rest
      // A record picked before keeps the calls it was picked with; one picked
      // now takes the line's calls as they are now.
      return [
        ...rest,
        {
          spaceId: entry.spaceId,
          collectionId: entry.target.collectionId,
          records: new Map(
            [...records].map((id) => [id, pick?.records.get(id) ?? entry.calls ?? []])
          ),
        },
      ]
    })
  const stopSelecting = () => {
    setSelecting(false)
    setPicks([])
    setUndoing(false)
  }

  const setSearch = (next: ActivitySearch) =>
    void navigate({ search: next, replace: true })

  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-8 lg:py-10">
      <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground sm:text-[2rem]">
        Activity
      </h1>
      <div className="mt-5 flex flex-wrap gap-2">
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
        <p className="mt-8 text-sm text-muted-foreground">Nothing yet.</p>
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
                  const lineRecords = new Set(pickOf(picks, entry)?.records.keys() ?? [])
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
                                      setLine(entry, lineRecords.size > 0 && all ? new Set() : new Set(entry.records))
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
                              onPick: (id: string) => {
                                const next = new Set(lineRecords)
                                if (next.has(id)) next.delete(id)
                                else next.add(id)
                                setLine(entry, next)
                              },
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
          <Button variant="ghost" size="sm" onClick={() => setPicks([])}>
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
