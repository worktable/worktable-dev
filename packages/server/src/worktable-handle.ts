import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { splitSpaceId, type HandleIdKind } from "@worktable/mcp-router"
import { cloudRouted } from "./hosted.ts"
import { configuredMcpSurface } from "./mcp/surface.ts"
import { guestById, guestIdOf } from "./space-share-store.ts"
import { currentRequestIdentity } from "./team-policy.ts"
import { getWorkspaceManifestPath, isWorkspaceManifest } from "./workspace.ts"

/**
 * A Worktable's handle: 8 lowercase base32 characters (Crockford's alphabet,
 * so no i, l, o or u) derived from its manifest id. Agents see the handle and
 * the Worktable's name, never the manifest id. Every Worktable, local or
 * hosted, writes a manifest with an id when it first starts, so nothing has
 * to store the handle. An import is a new Worktable with a new id, and so a
 * new handle; ids made before it keep the handle they were made with.
 * Reading handles back out of ids lives in `@worktable/mcp-router`.
 */
const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"

export function worktableHandle(worktableId: string): string {
  const digest = createHash("sha256").update(`wt-handle:${worktableId}`).digest()
  // The first 40 bits, 5 at a time.
  let bits = 0n
  for (let index = 0; index < 5; index++) bits = (bits << 8n) | BigInt(digest[index]!)
  let handle = ""
  for (let shift = 35n; shift >= 0n; shift -= 5n) handle += ALPHABET[Number((bits >> shift) & 31n)]
  return handle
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

/** What each shared Space was called when a guest last reached it. */
const sharedNames = new Map<string, string>()

export function noteSharedSpaceName(shareId: string, name: string): void {
  sharedNames.set(shareId, name)
}

/**
 * The handle and name a result names its Worktable by. For a guest of a
 * shared Space, that Space is all there is: it has a handle of its own, since
 * someone may share two, and the Worktable around it is never named.
 */
export function worktableLabel(): { handle: string; name: string } | null {
  const identity = currentRequestIdentity()
  const guestId = identity ? guestIdOf(identity) : null
  if (guestId !== null) {
    const share = guestById(guestId)?.share
    return share
      ? {
          handle: worktableHandle(share),
          name: sharedNames.get(share) ?? "Shared Space",
        }
      : null
  }
  const worktable = currentWorktable()
  return worktable ? { handle: worktable.handle, name: worktable.name } : null
}

/** The line a result's text names its Worktable with. */
export function worktableLine(label: { handle: string; name: string }): string {
  return `From the Worktable ${JSON.stringify(label.name)} (@${label.handle}).`
}

/**
 * Whether new thread, message, comment and lease ids embed this Worktable's
 * handle: with agent previews on or on a Cloud Worktable Cloud's router may
 * route to, where a router can use them, or with WORKTABLE_HANDLE_IDS=1.
 */
export function handleIdsEnabled(): boolean {
  const value = process.env["WORKTABLE_HANDLE_IDS"]?.trim().toLowerCase()
  return value === "1" || value === "true" || configuredMcpSurface() === "preview" || cloudRouted()
}

/**
 * A new id: `<kind>_<handle>_<random>` when handle ids are on, else
 * `<kind>_<random>`. Both match the released id patterns.
 */
export function newWorktableId(kind: HandleIdKind, random: string): string {
  const handle = handleIdsEnabled() ? currentWorktable()?.handle : undefined
  return handle ? `${kind}_${handle}_${random}` : `${kind}_${random}`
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
  const named = splitSpaceId(spaceId)
  if (named.handle === null) return spaceId
  const here = worktableLabel()
  // A guest may name the Space either way: ids made here carry the Worktable's.
  if (here && (named.handle === here.handle || named.handle === currentWorktable()?.handle))
    return named.spaceId
  if (!here) throw new Error(`${spaceId}: this Worktable can't check its handle right now.`)
  throw new WrongWorktableError(spaceId, here)
}
