import { isWorktableHandle } from "./ids.ts"

/**
 * Where an agent's pending wait has got to in each Worktable: handle ->
 * that Worktable's own pending revision. A Worktable missing from it is
 * asked from the start, which returns whatever the agent hasn't been shown.
 */
export type PendingCursor = Record<string, number>

const ENTRY = /^([0-9a-hjkmnp-tv-z]{8})-(0|[1-9][0-9]{0,15})$/

/** `k7q2m9xd-12.p3x8w2ra-5`: short and safe in a task id or a URL. */
export function encodeCursor(cursor: PendingCursor): string {
  return Object.entries(cursor)
    .filter(([handle, revision]) => isWorktableHandle(handle) && Number.isSafeInteger(revision) && revision >= 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([handle, revision]) => `${handle}-${revision}`)
    .join(".")
}

/** The cursor `encodeCursor` made, or null for anything else. */
export function decodeCursor(value: string): PendingCursor | null {
  if (value === "") return {}
  const cursor: PendingCursor = {}
  for (const part of value.split(".")) {
    const match = ENTRY.exec(part)
    if (!match) return null
    const [, handle, digits] = match
    const revision = Number(digits)
    if (!Number.isSafeInteger(revision) || Object.hasOwn(cursor, handle!)) return null
    cursor[handle!] = revision
  }
  return cursor
}
