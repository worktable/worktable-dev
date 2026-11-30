// What a person opened on this device, newest first, for search to offer
// before they type and the sidebar's Recent. Kept in the browser, so it
// costs no request. On a team, each member keeps their own, and signing out
// clears it.

import { useSyncExternalStore } from "react"
import { documentPathKey } from "./document-views"
import { browserTeamCacheKey } from "./team-context"

export type RecentOpenRole =
  | "document"
  | "record"
  | "collection"
  | "thread"
  | "skill"

export interface RecentOpen {
  /** The page's path in the app, without the Worktable's base. */
  path: string
  title: string
  role: RecentOpenRole
  /** A document's format, for its icon. */
  formatId?: string
  at: number
}

export const RECENT_OPENS_LIMIT = 30

const ROLES: ReadonlySet<string> = new Set<RecentOpenRole>([
  "document",
  "record",
  "collection",
  "thread",
  "skill",
])

export function isRecentOpenRole(role: string): role is RecentOpenRole {
  return ROLES.has(role)
}

function storageKey(worktableId: string): string {
  const member = browserTeamCacheKey()
  return member
    ? `worktable-recent-opens:member:${member}`
    : `worktable-recent-opens:${worktableId}`
}

/**
 * Whether two opens are the same page. A skill's address names its library
 * too, so a skill put in another library is the same skill by its id.
 */
function sameOpen(a: RecentOpen, b: RecentOpen): boolean {
  if (a.path === b.path) return true
  return (
    a.role === "skill" &&
    b.role === "skill" &&
    a.path.split("/").at(-1) === b.path.split("/").at(-1)
  )
}

/** `opens` with `open` first, once, and no longer than the limit. */
export function withRecentOpen(
  opens: readonly RecentOpen[],
  open: RecentOpen,
  limit = RECENT_OPENS_LIMIT
): RecentOpen[] {
  return [open, ...opens.filter((other) => !sameOpen(other, open))].slice(
    0,
    limit
  )
}

function isRecentOpen(value: unknown): value is RecentOpen {
  if (!value || typeof value !== "object") return false
  const open = value as Record<string, unknown>
  return (
    typeof open["path"] === "string" &&
    // A page of this app, never another site's address.
    /^\/(?!\/)/.test(open["path"]) &&
    typeof open["title"] === "string" &&
    typeof open["role"] === "string" &&
    isRecentOpenRole(open["role"]) &&
    typeof open["at"] === "number" &&
    (open["formatId"] === undefined || typeof open["formatId"] === "string")
  )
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

/** `opens` with `open` where it was, under its latest name; else first. */
export function withOpenInPlace(
  opens: readonly RecentOpen[],
  open: RecentOpen
): RecentOpen[] {
  const at = opens.findIndex((other) => sameOpen(other, open))
  if (at === -1) return withRecentOpen(opens, open)
  return opens.map((other, index) => (index === at ? open : other))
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

/**
 * Something moved in a Space: its pages, and the pages inside it, are listed
 * where they are now, once each, in the places they had.
 */
export function withMovedOpens(
  opens: readonly RecentOpen[],
  spaceId: string,
  from: string,
  to: string,
  toSpaceId: string = spaceId
): RecentOpen[] {
  const fromKey = documentPathKey(from)
  const moved = opens.map((open) => {
    const match = /^\/spaces\/([^/]+)\/(documents|folders)\/(.+)$/.exec(open.path)
    if (!match || match[1] !== spaceId) return open
    let path: string
    try {
      path = decodeURIComponent(match[3]!)
    } catch {
      return open
    }
    const key = documentPathKey(path)
    if (key !== fromKey && !key.startsWith(`${fromKey}/`)) return open
    // Below the moved part, segments stay as the entry spells them.
    const below = path.split("/").slice(from.split("/").length)
    const next = [to, ...below].join("/")
    const encoded = next.split("/").map(encodeURIComponent).join("/")
    return { ...open, path: `/spaces/${toSpaceId}/${match[2]}/${encoded}` }
  })
  const seen = new Set<string>()
  return moved.filter((open) => {
    if (seen.has(open.path)) return false
    seen.add(open.path)
    return true
  })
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
  if (next.length === opens.length && next.every((open, i) => open === opens[i])) {
    return
  }
  try {
    localStorage.setItem(storageKey(worktableId), JSON.stringify(next))
  } catch {
    // Storage that is full or switched off only costs the list.
  }
  for (const listener of listeners) listener()
}

/** The Space a page belongs to, if any. */
export function recentOpenSpace(open: RecentOpen): string | undefined {
  return open.path.match(/^\/(?:threads\/)?spaces\/([^/]+)/)?.[1]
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
let snapshot: { key: string; raw: string | null; opens: RecentOpen[] } | null = null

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
