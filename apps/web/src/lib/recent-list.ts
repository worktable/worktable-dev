// What someone opened lately, as a list: what goes in, in what order, and where
// a page is once it moves. The browser and the mobile app each keep their own.

import { documentPathKey } from "./document-views.ts"

export type RecentOpenRole =
  "document" | "record" | "collection" | "thread" | "skill"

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

export function isRecentOpen(value: unknown): value is RecentOpen {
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

/** `opens` with `open` where it was, under its latest name; else first. */
export function withOpenInPlace(
  opens: readonly RecentOpen[],
  open: RecentOpen
): RecentOpen[] {
  const at = opens.findIndex((other) => sameOpen(other, open))
  if (at === -1) return withRecentOpen(opens, open)
  return opens.map((other, index) => (index === at ? open : other))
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
    const match = /^\/spaces\/([^/]+)\/(documents|folders)\/(.+)$/.exec(
      open.path
    )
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

/** The Space a page belongs to, if any. */
export function recentOpenSpace(open: RecentOpen): string | undefined {
  return open.path.match(/^\/(?:threads\/)?spaces\/([^/]+)/)?.[1]
}
