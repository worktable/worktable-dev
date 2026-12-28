// What a person opened on this device, newest first, for search to offer
// before they type and the sidebar's Recent. Kept in the browser, so it
// costs no request. On a team, each member keeps their own, and signing out
// clears it.

import { useSyncExternalStore } from "react"
import {
  isRecentOpen,
  withMovedOpens,
  withOpenInPlace,
  withRecentOpen,
  type RecentOpen,
} from "./recent-list"
import { browserTeamCacheKey } from "./team-context"

export {
  isRecentOpenRole,
  recentOpenSpace,
  type RecentOpen,
} from "./recent-list"

function storageKey(worktableId: string): string {
  const member = browserTeamCacheKey()
  return member
    ? `worktable-recent-opens:member:${member}`
    : `worktable-recent-opens:${worktableId}`
}

export function readRecentOpens(worktableId: string): RecentOpen[] {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(storageKey(worktableId)) ?? "[]"
    )
    return Array.isArray(parsed) ? parsed.filter(isRecentOpen) : []
  } catch {
    return []
  }
}

// The page opened from a Recent list, which keeps its place there.
let keepingPlace: string | null = null

/**
 * The next open of `path` comes from a Recent list. It keeps its place
 * while it stays open, so the list holds still as the person uses it.
 */
export function openFromRecent(path: string): void {
  keepingPlace = path
}

/** The route is at `path` now: a page left behind no longer keeps its place. */
export function noteRecentRoute(path: string): void {
  if (keepingPlace !== path) keepingPlace = null
}

export function recordRecentOpen(worktableId: string, open: RecentOpen): void {
  noteRecentRoute(open.path)
  const opens = readRecentOpens(worktableId)
  const next = keepingPlace
    ? withOpenInPlace(opens, open)
    : withRecentOpen(opens, open)
  try {
    localStorage.setItem(storageKey(worktableId), JSON.stringify(next))
  } catch {
    // Storage that is full or switched off only costs the list.
  }
  for (const listener of listeners) listener()
}

/** Keep this device's Recent pointing at what moved. */
export function moveRecentOpens(
  worktableId: string,
  spaceId: string,
  from: string,
  to: string,
  toSpaceId: string = spaceId
): void {
  const opens = readRecentOpens(worktableId)
  const next = withMovedOpens(opens, spaceId, from, to, toSpaceId)
  if (
    next.length === opens.length &&
    next.every((open, i) => open === opens[i])
  ) {
    return
  }
  try {
    localStorage.setItem(storageKey(worktableId), JSON.stringify(next))
  } catch {
    // Storage that is full or switched off only costs the list.
  }
  for (const listener of listeners) listener()
}

const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith("worktable-recent-opens:")) listener()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}

const NONE: RecentOpen[] = []
let snapshot: { key: string; raw: string | null; opens: RecentOpen[] } | null =
  null

function currentOpens(worktableId: string | undefined): RecentOpen[] {
  if (!worktableId) return NONE
  const key = storageKey(worktableId)
  let raw: string | null = null
  try {
    raw = localStorage.getItem(key)
  } catch {
    return NONE
  }
  if (snapshot?.key !== key || snapshot.raw !== raw) {
    snapshot = { key, raw, opens: readRecentOpens(worktableId) }
  }
  return snapshot.opens
}

/** What this person opened on this device, newest first, kept current. */
export function useRecentOpens(worktableId: string | undefined): RecentOpen[] {
  return useSyncExternalStore(
    subscribe,
    () => currentOpens(worktableId),
    () => NONE
  )
}
