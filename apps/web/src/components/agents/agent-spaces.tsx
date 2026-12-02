import { useMemo, useState } from "react"
import { Checkbox } from "@worktable/ui/components/checkbox"
import { Input } from "@worktable/ui/components/input"
import type { SpaceView } from "@/lib/api"
import { sortedGroups, usePersonalNavigation } from "@/lib/personal-navigation"
import { getSpaceArchiveInfo } from "@/lib/spaces"

/** Past this many Spaces the list gets a filter. */
const FILTER_FROM = 12

interface Section {
  key: string
  name: string | null
  spaces: SpaceView[]
}

/**
 * Which Spaces an agent works in: all of them, or the ones ticked. The
 * Spaces show in the person's own sidebar groups, each with a box that ticks
 * or clears its Spaces; only the Spaces are saved, never the group.
 */
export function AgentSpaces({
  spaces,
  spaceIds,
  onChange,
  disabled,
  title,
  allLabel,
}: {
  spaces: readonly SpaceView[] | undefined
  /** null for every Space. */
  spaceIds: string[] | null
  onChange: (spaceIds: string[] | null) => void
  disabled: boolean
  /** Shown above the choices where nothing else names them. */
  title?: string
  allLabel: string
}) {
  const { navigation } = usePersonalNavigation()
  const [filter, setFilter] = useState("")
  const active = useMemo(
    () => (spaces ?? []).filter((space) => !getSpaceArchiveInfo(space)),
    [spaces]
  )
  const sections = useMemo<Section[]>(() => {
    const groups = navigation ? sortedGroups(navigation.groups) : []
    const groupOf = navigation?.spaceGroups ?? {}
    const known = new Set(groups.map((group) => group.id))
    const byName = (a: SpaceView, b: SpaceView) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
    const grouped: Section[] = groups.map((group) => ({
      key: group.id,
      name: group.name,
      spaces: active
        .filter((space) => groupOf[space.id] === group.id)
        .sort(byName),
    }))
    const rest = active
      .filter((space) => !known.has(groupOf[space.id] ?? ""))
      .sort(byName)
    return [
      ...grouped,
      { key: "", name: grouped.length > 0 ? "Other" : null, spaces: rest },
    ].filter((section) => section.spaces.length > 0)
  }, [active, navigation])

  const query = filter.trim().toLocaleLowerCase()
  const shown = query
    ? sections
        .map((section) => ({
          ...section,
          spaces: section.spaces.filter((space) =>
            space.name.toLocaleLowerCase().includes(query)
          ),
        }))
        .filter((section) => section.spaces.length > 0)
    : sections

  const chosen = new Set(spaceIds ?? [])
  const set = (ids: string[], on: boolean) => {
    const next = new Set(chosen)
    for (const id of ids) {
      if (on) next.add(id)
      else next.delete(id)
    }
    onChange([...next])
  }

  return (
    <div className="flex flex-col gap-3">
      {title ? <p className="text-sm font-medium">{title}</p> : null}
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={spaceIds === null}
          // Narrowing waits for the Spaces, so it never saves none by accident.
          disabled={disabled || (spaceIds === null && spaces === undefined)}
          // Narrowing starts from every Space, so leaving a few out is a few clicks.
          onCheckedChange={(checked) =>
            onChange(checked ? null : active.map((space) => space.id))
          }
        />
        {allLabel}
      </label>
      {spaceIds !== null && (
        <div className="flex flex-col gap-3 pl-6">
          {active.length > FILTER_FROM && (
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter Spaces"
              aria-label="Filter Spaces"
              autoComplete="off"
            />
          )}
          {shown.map((section) => {
            const ids = section.spaces.map((space) => space.id)
            const ticked = ids.filter((id) => chosen.has(id)).length
            return (
              <div key={section.key} className="flex flex-col gap-2">
                {section.name && (
                  <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <Checkbox
                      checked={ticked === ids.length}
                      disabled={disabled}
                      onCheckedChange={() => set(ids, ticked < ids.length)}
                    />
                    {section.name}
                  </label>
                )}
                {section.spaces.map((space) => (
                  <label
                    key={space.id}
                    className={
                      section.name
                        ? "flex items-center gap-2 pl-6 text-sm"
                        : "flex items-center gap-2 text-sm"
                    }
                  >
                    <Checkbox
                      checked={chosen.has(space.id)}
                      disabled={disabled}
                      onCheckedChange={(checked) =>
                        set([space.id], checked === true)
                      }
                    />
                    <span className="min-w-0 truncate">{space.name}</span>
                  </label>
                ))}
              </div>
            )
          })}
          {query && shown.length === 0 && (
            <p className="text-sm text-muted-foreground">No Spaces match.</p>
          )}
        </div>
      )}
    </div>
  )
}
