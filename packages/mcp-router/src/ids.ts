/**
 * Ids that say which Worktable they belong to. A Worktable's handle is 8
 * lowercase base32 characters (Crockford's alphabet, so no i, l, o or u).
 * The server derives it from the Worktable's manifest id; this module only
 * reads handles, so it needs no hashing.
 */
export const HANDLE_LENGTH = 8
const HANDLE = /^[0-9a-hjkmnp-tv-z]{8}$/

export function isWorktableHandle(value: string): boolean {
  return HANDLE.test(value)
}

/** The random part of each kind of id, after its handle in the new form. */
const ID_BODIES = { thr: 16, msg: 16, ann: 12, lease: 24 } as const
export type HandleIdKind = keyof typeof ID_BODIES

/**
 * The handle an id was made with, or null for an id from before handles.
 * Old ids are told apart by length: their random part is shorter than a
 * handle, an underscore and the random part together.
 */
export function handleOfId(id: string): string | null {
  const separator = id.indexOf("_")
  if (separator < 0) return null
  const kind = id.slice(0, separator)
  if (!Object.hasOwn(ID_BODIES, kind)) return null
  const body = id.slice(separator + 1)
  if (body.length !== HANDLE_LENGTH + 1 + ID_BODIES[kind as HandleIdKind]) return null
  if (body[HANDLE_LENGTH] !== "_") return null
  const handle = body.slice(0, HANDLE_LENGTH)
  return isWorktableHandle(handle) ? handle : null
}

/**
 * A Space id as an agent may give it: `general`, or `general@k7q2m9xd` to
 * name its Worktable. `handle` is everything after the first `@`, unchecked,
 * so a caller can refuse a malformed one rather than ignore it.
 */
export function splitSpaceId(spaceId: string): { spaceId: string; handle: string | null } {
  const at = spaceId.indexOf("@")
  if (at < 0) return { spaceId, handle: null }
  return { spaceId: spaceId.slice(0, at), handle: spaceId.slice(at + 1) }
}
