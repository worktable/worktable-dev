// Types only: the types package's schemas stay out of the app's entry bundle.
import type { PersonalNavigation } from "@worktable/types"
import { formatGroupLabel } from "./spaces"

// How someone's own groups and pins change. The web app and the mobile app
// save them their own way and change them the same way.

/** What a change produces; the server assigns the revision. */
export type NavigationChange = (
  current: PersonalNavigation
) => Omit<PersonalNavigation, "revision">

/**
 * Before someone arranges anything, they start from the groups Spaces
 * already name. It is a copy: later changes are theirs alone. Names that
 * match ignoring case become one group, trimmed to what a group allows.
 */
export function startingNavigation(
  spaces: readonly { id: string; group?: string }[]
): PersonalNavigation {
  const byName = new Map<string, { id: string; name: string }>()
  const spaceGroups: Record<string, string> = {}
  for (const space of spaces) {
    const name = space.group
      ? formatGroupLabel(space.group.trim()).slice(0, 60).trim()
      : ""
    if (!name) continue
    const key = name.toLocaleLowerCase()
    let group = byName.get(key)
    if (!group) {
      group = { id: `shared-${byName.size + 1}`, name }
      byName.set(key, group)
    }
    spaceGroups[space.id] = group.id
  }
  return { revision: 0, groups: [...byName.values()], spaceGroups, pins: [] }
}

const rest = ({ groups, spaceGroups, pins }: PersonalNavigation) => ({
  groups,
  spaceGroups,
  pins,
})

export function sortedGroups<T extends { name: string }>(
  groups: readonly T[]
): T[] {
  return [...groups].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  )
}

export const togglePin =
  (spaceId: string): NavigationChange =>
  (current) => ({
    ...rest(current),
    pins: current.pins.includes(spaceId)
      ? current.pins.filter((id) => id !== spaceId)
      : [...current.pins, spaceId],
  })

export const moveToGroup =
  (spaceId: string, groupId: string | null): NavigationChange =>
  (current) => {
    const spaceGroups = { ...current.spaceGroups }
    if (groupId && current.groups.some((group) => group.id === groupId)) {
      spaceGroups[spaceId] = groupId
    } else {
      delete spaceGroups[spaceId]
    }
    return { ...rest(current), spaceGroups }
  }

/** Adds the group unless one with that name exists, then moves the Space into it. */
export const addGroup =
  (id: string, name: string, spaceId?: string): NavigationChange =>
  (current) => {
    const existing = current.groups.find(
      (group) =>
        group.name.toLocaleLowerCase() === name.trim().toLocaleLowerCase()
    )
    const groupId = existing?.id ?? id
    const groups = existing
      ? current.groups
      : [...current.groups, { id, name: name.trim() }]
    const spaceGroups = { ...current.spaceGroups }
    if (spaceId) spaceGroups[spaceId] = groupId
    return { ...rest(current), groups, spaceGroups }
  }

export const renameGroup =
  (groupId: string, name: string): NavigationChange =>
  (current) => ({
    ...rest(current),
    groups: current.groups.map((group) =>
      group.id === groupId ? { ...group, name: name.trim() } : group
    ),
  })

export const removeGroup =
  (groupId: string): NavigationChange =>
  (current) => ({
    ...rest(current),
    groups: current.groups.filter((group) => group.id !== groupId),
    spaceGroups: Object.fromEntries(
      Object.entries(current.spaceGroups).filter(([, id]) => id !== groupId)
    ),
  })

/** Puts back a group and its Spaces as they were before it was removed. */
export const restoreGroup =
  (
    group: { id: string; name: string },
    index: number,
    spaceIds: readonly string[]
  ): NavigationChange =>
  (current) => {
    if (current.groups.some((existing) => existing.id === group.id)) {
      return rest(current)
    }
    const groups = [...current.groups]
    groups.splice(Math.min(index, groups.length), 0, group)
    const spaceGroups = { ...current.spaceGroups }
    for (const spaceId of spaceIds) spaceGroups[spaceId] ??= group.id
    return { ...rest(current), groups, spaceGroups }
  }
