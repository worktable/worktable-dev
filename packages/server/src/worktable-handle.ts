import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { getWorkspaceManifestPath, isWorkspaceManifest } from "./workspace.ts"

/**
 * A Worktable's handle: 8 lowercase base32 characters (Crockford's alphabet,
 * so no i, l, o or u) derived from its manifest id. Agents see the handle and
 * the Worktable's name, never the manifest id. Every Worktable, local or
 * hosted, writes a manifest with an id when it first starts, so nothing has
 * to store the handle. An import is a new Worktable with a new id, and so a
 * new handle; ids made before it keep the handle they were made with.
 */
export const HANDLE_LENGTH = 8
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"
const HANDLE = /^[0-9a-hjkmnp-tv-z]{8}$/

export function worktableHandle(worktableId: string): string {
  const digest = createHash("sha256").update(`wt-handle:${worktableId}`).digest()
  // The first 40 bits, 5 at a time.
  let bits = 0n
  for (let index = 0; index < 5; index++) bits = (bits << 8n) | BigInt(digest[index]!)
  let handle = ""
  for (let shift = 35n; shift >= 0n; shift -= 5n) handle += ALPHABET[Number((bits >> shift) & 31n)]
  return handle
}

export function isWorktableHandle(value: string): boolean {
  return HANDLE.test(value)
}

export interface CurrentWorktable {
  handle: string
  name: string
  team: boolean
}

let current: { path: string; mtimeMs: number; size: number; value: CurrentWorktable } | null = null

/**
 * This Worktable's handle and name, re-read only when its manifest changes.
 * Null when the manifest can't be read.
 */
export function currentWorktable(): CurrentWorktable | null {
  const path = getWorkspaceManifestPath()
  try {
    const { mtimeMs, size } = statSync(path)
    if (current?.path !== path || current.mtimeMs !== mtimeMs || current.size !== size) {
      const manifest: unknown = JSON.parse(readFileSync(path, "utf8"))
      if (!isWorkspaceManifest(manifest)) return null
      current = {
        path,
        mtimeMs,
        size,
        value: {
          handle: worktableHandle(manifest.id),
          name: manifest.name.trim(),
          team: (manifest as { teamAccessRequired?: unknown }).teamAccessRequired === true,
        },
      }
    }
    return current.value
  } catch {
    return null
  }
}

/** The handle and name a result names its Worktable by. */
export function worktableLabel(): { handle: string; name: string } | null {
  const worktable = currentWorktable()
  return worktable ? { handle: worktable.handle, name: worktable.name } : null
}

/** The line a result's text names its Worktable with. */
export function worktableLine(label: { handle: string; name: string }): string {
  return `From the Worktable ${JSON.stringify(label.name)} (@${label.handle}).`
}

/**
 * Whether new thread, message, comment and lease ids embed this Worktable's
 * handle. Off until a router can use them: WORKTABLE_HANDLE_IDS=1 turns it on.
 */
export function handleIdsEnabled(): boolean {
  const value = process.env["WORKTABLE_HANDLE_IDS"]?.trim().toLowerCase()
  return value === "1" || value === "true"
}

/** The random part of each kind of id, after its handle in the new form. */
const ID_BODIES = { thr: 16, msg: 16, ann: 12, lease: 24 } as const
export type HandleIdKind = keyof typeof ID_BODIES

/**
 * A new id: `<kind>_<handle>_<random>` when handle ids are on, else
 * `<kind>_<random>`. Both match the released id patterns.
 */
export function newWorktableId(kind: HandleIdKind, random: string): string {
  const handle = handleIdsEnabled() ? currentWorktable()?.handle : undefined
  return handle ? `${kind}_${handle}_${random}` : `${kind}_${random}`
}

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

export class WrongWorktableError extends Error {
  readonly code = "wrong_worktable"
  readonly details: { worktable: { handle: string; name: string } }
  constructor(given: string, here: { handle: string; name: string }) {
    super(
      `${given} names another Worktable. This is the Worktable ${JSON.stringify(here.name)} (@${here.handle}).`
    )
    this.details = { worktable: here }
  }
}

/**
 * A Space id as an agent may give it, `general` or `general@k7q2m9xd`, as
 * this Worktable knows it. A handle that isn't this Worktable's is refused,
 * so a write meant for another Worktable never lands here.
 */
export function ownSpaceId(spaceId: string): string {
  const at = spaceId.indexOf("@")
  if (at < 0) return spaceId
  const here = worktableLabel()
  if (here && spaceId.slice(at + 1) === here.handle) return spaceId.slice(0, at)
  if (!here) throw new Error(`${spaceId}: this Worktable can't check its handle right now.`)
  throw new WrongWorktableError(spaceId, here)
}
