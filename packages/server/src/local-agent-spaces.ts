// ============================================================
// Which Spaces each agent may work in, on a Worktable without Teams
// ============================================================
//
// The owner can narrow an agent to some Spaces. The lists live on the agent's
// record in agent-connections.json (`spaceIds`); absent means every Space, as
// for a Team personal agent. Policy checks run many times per request and
// can't read a file, so this keeps an index from participant key (and, for
// apps that sign in, principal ID) to the allowed Spaces, checked against
// the file by one stat at most once a second, the way the skill library keeps
// library.json. The store resets the clock when this process writes.
//
// The owner, the owner's own credential and the loopback bridge are people,
// never limited. Neither is anything with Teams on: wt_agents holds limits there.
//
// A guest of a shared Space (space-share-store.ts), and their agents, are
// always limited to it, whatever the file says, and work in no thread outside
// a Space. Every question below answers for them first.

import { readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import type { ThreadLocation } from "@worktable/types"
import { getAppDir } from "./app-storage.ts"
import { logError } from "./debug-log.ts"
import { participantKey } from "./participant-store.ts"
import {
  anySpaceGuests,
  guestIdOf,
  guestIdOfKey,
  guestSpace,
  spaceShareRevision,
} from "./space-share-store.ts"
import type { TokenIdentity } from "./token-store.ts"
import { getWorkspaceRoot } from "./workspace.ts"

const REVALIDATE_MS = 1_000

export type SpaceLimit = ReadonlySet<string>

interface LimitIndex {
  /** By participant key: paired and labeled agents, Link apps, sign-ins. */
  byKey: Map<string, SpaceLimit>
  /** By principal ID: Link apps and sign-ins, whose key may be bound later. */
  byPrincipal: Map<string, SpaceLimit>
  /**
   * Participant keys of agents connected straight here that moved to Cloud
   * (Add to Your Worktables): they answer through Link now, as the same
   * participant, though their own keys are retired.
   */
  moved: Set<string>
  /** The file holds limits that can't be read: every agent works in no Space. */
  closed?: true
}

const EMPTY: LimitIndex = {
  byKey: new Map(),
  byPrincipal: new Map(),
  moved: new Set(),
}
const UNREADABLE: LimitIndex = {
  byKey: new Map(),
  byPrincipal: new Map(),
  moved: new Set(),
  closed: true,
}
const NO_SPACES: SpaceLimit = new Set()

/** The one Space a guest works in, or none once they are out. */
function guestLimit(guestId: string): SpaceLimit {
  const spaceId = guestSpace(guestId)
  return spaceId ? new Set([spaceId]) : NO_SPACES
}

interface StoredLimit {
  id?: unknown
  credentialId?: unknown
  movedFrom?: unknown
  movedCredential?: unknown
  workspace?: unknown
  spaceIds?: unknown
  participantKey?: unknown
  principalId?: unknown
}

let cache: {
  path: string
  workspace: string
  signature: string
  checkedAt: number
  index: LimitIndex
  revision: number
} | null = null
let revision = 0

function connectionFile(): string {
  return join(getAppDir(), "agent-connections.json")
}

function signatureOf(path: string): string {
  try {
    const stat = statSync(path)
    return `${stat.ino}:${stat.size}:${stat.mtimeMs}`
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT"
      ? "missing"
      : "unreadable"
  }
}

/**
 * An agent's stored Spaces: null when it has no limit (the field absent or
 * null). A limit that is there but can't be read keeps it in no Space: a
 * damaged value never lifts a limit.
 */
function spaceIdsOf(record: StoredLimit): string[] | null {
  if (record.spaceIds === undefined || record.spaceIds === null) return null
  return Array.isArray(record.spaceIds) &&
    record.spaceIds.every((id) => typeof id === "string")
    ? (record.spaceIds as string[])
    : []
}

function add(map: Map<string, SpaceLimit>, key: string, ids: string[]): void {
  // Two records that resolve to one agent: it may work where either allows.
  const known = map.get(key)
  map.set(key, new Set([...(known ?? []), ...ids]))
}

function load(
  path: string,
  signature: string,
  workspace: string
): LimitIndex | null {
  if (signature === "missing") return EMPTY
  try {
    const file = JSON.parse(readFileSync(path, "utf8")) as {
      connections?: StoredLimit[]
      linkedApps?: StoredLimit[]
      signIns?: StoredLimit[]
    }
    const index: LimitIndex = {
      byKey: new Map(),
      byPrincipal: new Map(),
      moved: new Set(),
    }
    // A connection that moved to Cloud is retired: the app that took it over
    // holds its limits from then on, until it is connected again with a new
    // credential.
    const retired = new Set<string>()
    for (const record of file.linkedApps ?? [])
      if (record.workspace === workspace && record.movedFrom) {
        retired.add(`${record.movedFrom}\0${record.movedCredential}`)
        if (typeof record.participantKey === "string")
          index.moved.add(record.participantKey)
      }
    for (const record of file.connections ?? []) {
      const ids = spaceIdsOf(record)
      if (
        !ids ||
        record.workspace !== workspace ||
        retired.has(`${record.id}\0${record.credentialId}`)
      )
        continue
      if (typeof record.participantKey === "string")
        add(index.byKey, record.participantKey, ids)
    }
    for (const record of file.linkedApps ?? []) {
      const ids = spaceIdsOf(record)
      if (!ids || record.workspace !== workspace) continue
      if (typeof record.participantKey === "string")
        add(index.byKey, record.participantKey, ids)
      if (typeof record.principalId === "string")
        add(index.byPrincipal, record.principalId, ids)
    }
    // A Cloud Worktable has one workspace per app folder.
    for (const record of file.signIns ?? []) {
      const ids = spaceIdsOf(record)
      if (!ids || typeof record.principalId !== "string") continue
      add(index.byKey, `principal:${record.principalId}`, ids)
      add(index.byPrincipal, record.principalId, ids)
    }
    return index
  } catch (error) {
    console.error(
      "[agent-spaces] could not read agent Space limits:",
      logError(error)
    )
    return null
  }
}

function currentIndex(): LimitIndex {
  const path = connectionFile()
  const workspace = getWorkspaceRoot()
  const now = Date.now()
  const same = cache?.path === path && cache.workspace === workspace
  if (same && now - cache!.checkedAt < REVALIDATE_MS) return cache!.index
  const signature = signatureOf(path)
  if (same && cache!.signature === signature) {
    cache!.checkedAt = now
    return cache!.index
  }
  // A damaged file keeps the limits last read; with none read yet, agents
  // work in no Space until it can be read. A read failure never lifts a limit.
  const loaded = load(path, signature, workspace)
  const index = loaded ?? (same ? cache!.index : UNREADABLE)
  if (!same || cache!.index !== index) revision += 1
  cache = { path, workspace, signature, checkedAt: now, index, revision }
  return index
}

/** This process changed agent-connections.json: read it on the next check. */
export function noteAgentConnectionsWritten(): void {
  if (cache) cache.checkedAt = 0
}

/** Whether any agent here has a limit, so callers can skip the work when none does. */
export function anyLocalSpaceLimits(): boolean {
  const index = currentIndex()
  return (
    anySpaceGuests() ||
    Boolean(index.closed) || index.byKey.size > 0 || index.byPrincipal.size > 0
  )
}

/** Whether this participant key is an agent that moved to Cloud from here. */
export function movedAgentKey(key: string): boolean {
  return currentIndex().moved.has(key)
}

/** Changes whenever the limits read from the file change; fences shared reads. */
export function localSpaceLimitRevision(): number {
  currentIndex()
  return revision + spaceShareRevision()
}

/**
 * The Spaces an identity may work in, or null for every Space. Only agents
 * and guests are ever limited.
 */
export function localSpaceLimit(identity: TokenIdentity): SpaceLimit | null {
  const guest = guestIdOf(identity)
  if (guest !== null) return guestLimit(guest)
  if (identity.principal.type !== "agent" || identity.operatorVerification)
    return null
  const index = currentIndex()
  if (index.closed) return NO_SPACES
  if (index.byKey.size === 0 && index.byPrincipal.size === 0) return null
  return (
    index.byKey.get(participantKey(identity)) ??
    index.byPrincipal.get(identity.principal.id) ??
    null
  )
}

/** The same, for background work that knows an agent by its participant key. */
export function localSpaceLimitForKey(key: string): SpaceLimit | null {
  const guest = guestIdOfKey(key)
  if (guest !== null) return guestLimit(guest)
  const index = currentIndex()
  return index.closed ? NO_SPACES : (index.byKey.get(key) ?? null)
}

/** The limits as read now; a new value whenever they change. Never changed in place. */
export type LocalSpaceLimits = Readonly<LimitIndex>

export function localSpaceLimits(): LocalSpaceLimits {
  return currentIndex()
}

/** Whether, under these limits, the agent with this key may work in a Space (null: outside Spaces). */
export function limitsReach(
  limits: LocalSpaceLimits,
  key: string,
  spaceId: string | null
): boolean {
  const guest = guestIdOfKey(key)
  if (guest !== null) return spaceId !== null && guestLimit(guest).has(spaceId)
  if (spaceId === null) return true
  if (limits.closed) return false
  const limit = limits.byKey.get(key)
  return !limit || limit.has(spaceId)
}

/** Whether the agent with this participant key may work in a thread's location. */
export function localKeyReaches(
  key: string,
  location: ThreadLocation
): boolean {
  if (location.kind !== "space") return guestIdOfKey(key) === null
  const limit = localSpaceLimitForKey(key)
  return !limit || limit.has(location.spaceId)
}
