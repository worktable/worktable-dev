// ============================================================
// Spaces shared by link, and the guests in them
// ============================================================
//
// The owner of a Worktable without Teams shares one Space with a link; people
// who join work in that Space only. Policy checks run many times per request
// and can't read a file, so this keeps an index of who is let in, checked
// against the file by one stat at most once a second, as the agents' Space
// limits are (local-agent-spaces.ts). This process's own writes show at once.
//
// A guest is recognized by their principal and participant key, never by a
// field someone could forget to pass on. Only the Link ingress makes these,
// from what Cloud signed:
//
//   person   principal `guest:<guest id>`
//   agent    participant key `guest-agent:<guest id>:<digest of its Cloud key>`
//
// Every other key belongs to the owner's side.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { SPACE_GUESTS_MAX } from "@worktable/hosted-contract"
import { ensureAppDir, getAppDir } from "./app-storage.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { logError } from "./debug-log.ts"
import type { TokenIdentity } from "./token-store.ts"
import { getWorkspaceRoot, workspaceCacheKey } from "./workspace.ts"

export interface GuestAgent {
  /** Cloud's key for it, as its MCP requests name it. */
  key: string
  name: string
}

export interface SpaceGuest {
  /** Stable for one person in one Space, also when it is shared again. */
  id: string
  spaceId: string
  share: string
  /** Their Cloud account. */
  subject: string
  name: string
  email?: string
  status: "waiting" | "joined" | "left" | "removed"
  askedAt: string
  joinedAt?: string
  lastSeenAt?: string
  /** The agent of theirs that answers in the Space. */
  answers: GuestAgent | null
}

export interface SpaceShare {
  id: string
  spaceId: string
  /** The secret in the link, kept so the owner can copy the link again. */
  token: string
  createdAt: string
  /** The workspace's epoch: replaced content is never shared by an old link. */
  epoch: string
  /** What the owner is called to guests. */
  ownerName: string
  /** The owner's agent that answers guests, by participant id. */
  answers: string | null
  /** When the owner last said to keep sharing a Space that had gone quiet. */
  keptAt?: string
  endedAt?: string
}

interface ShareFile {
  type: "worktable.space-shares"
  version: 1
  shares: SpaceShare[]
  guests: SpaceGuest[]
}

const GUEST_PRINCIPAL = "guest:"
const GUEST_AGENT_KEY = "guest-agent:"
const REVALIDATE_MS = 1_000

// ------------------------------------------------------------
// Recognizing a guest
// ------------------------------------------------------------

export const guestPrincipalId = (guestId: string): string =>
  `${GUEST_PRINCIPAL}${guestId}`

/** The participant key of one guest's agent. */
export const guestAgentKey = (guestId: string, agentKey: string): string =>
  `${GUEST_AGENT_KEY}${guestId}:${createHash("sha256").update(agentKey).digest("base64url").slice(0, 32)}`

/** The guest a participant key belongs to, person or agent, or null. */
export function guestIdOfKey(key: string): string | null {
  if (key.startsWith(GUEST_AGENT_KEY))
    return key.slice(GUEST_AGENT_KEY.length).split(":")[0] || null
  const person = `principal:${GUEST_PRINCIPAL}`
  return key.startsWith(person) ? key.slice(person.length) || null : null
}

export const isGuestAgentKey = (key: string): boolean =>
  key.startsWith(GUEST_AGENT_KEY)

/** The guest an identity works for: themselves, or through one of their agents. */
export function guestIdOf(identity: {
  principal: Pick<TokenIdentity["principal"], "id" | "participantKey">
}): string | null {
  const { id, participantKey } = identity.principal
  if (id.startsWith(GUEST_PRINCIPAL)) return id.slice(GUEST_PRINCIPAL.length)
  return participantKey ? guestIdOfKey(participantKey) : null
}

// ------------------------------------------------------------
// The index
// ------------------------------------------------------------

interface ShareIndex {
  /** Everyone who ever asked to join, by guest id. */
  guests: ReadonlyMap<string, SpaceGuest>
  /** Shares that are on, by Space. */
  open: ReadonlyMap<string, SpaceShare>
  /** Spaces a guest has ever worked in, shared now or not. */
  touched: ReadonlySet<string>
}

const EMPTY: ShareIndex = {
  guests: new Map(),
  open: new Map(),
  touched: new Set(),
}

let cache: {
  path: string
  signature: string
  checkedAt: number
  index: ShareIndex
} | null = null
let revision = 0

function sharesPath(appDir = getAppDir()): string {
  return join(appDir, "space-shares", `${workspaceCacheKey()}.json`)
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

function indexOf(file: ShareFile): ShareIndex {
  return {
    guests: new Map(file.guests.map((guest) => [guest.id, guest])),
    open: new Map(
      file.shares
        .filter((share) => !share.endedAt)
        .map((share) => [share.spaceId, share])
    ),
    touched: new Set(
      file.guests.filter((guest) => guest.joinedAt).map((guest) => guest.spaceId)
    ),
  }
}

function parse(text: string): ShareFile {
  const file = JSON.parse(text) as ShareFile
  if (
    file?.type !== "worktable.space-shares" ||
    file.version !== 1 ||
    !Array.isArray(file.shares) ||
    !Array.isArray(file.guests)
  )
    throw new Error("Invalid space shares file")
  return file
}

function currentIndex(): ShareIndex {
  const path = sharesPath()
  const now = Date.now()
  const same = cache?.path === path
  if (same && now - cache!.checkedAt < REVALIDATE_MS) return cache!.index
  const signature = signatureOf(path)
  if (same && cache!.signature === signature) {
    cache!.checkedAt = now
    return cache!.index
  }
  let index = EMPTY
  if (signature !== "missing") {
    try {
      index = indexOf(parse(readFileSync(path, "utf8")))
    } catch (error) {
      // Nobody is let in by a file that can't be read.
      console.error("[space-shares] could not read shares:", logError(error))
      index = same ? { ...cache!.index, open: new Map() } : EMPTY
    }
  }
  if (cache || index !== EMPTY) revision += 1
  cache = { path, signature, checkedAt: now, index }
  return index
}

/** Changes whenever who is let in changes; fences shared reads. */
export function spaceShareRevision(): number {
  currentIndex()
  return revision
}

/**
 * The one Space a guest works in now: null once sharing stopped, they left or
 * they were taken out, and while they wait to be let in.
 */
export function guestSpace(guestId: string): string | null {
  const { guests, open } = currentIndex()
  const guest = guests.get(guestId)
  if (guest?.status !== "joined") return null
  return open.get(guest.spaceId)?.id === guest.share ? guest.spaceId : null
}

export const guestById = (guestId: string): SpaceGuest | null =>
  currentIndex().guests.get(guestId) ?? null

/** Whether anyone outside the owner's side has ever worked here. */
export const anySpaceGuests = (): boolean => currentIndex().touched.size > 0

/** Whether guests work, or have worked, in this Space. */
export const spaceHadGuests = (spaceId: string): boolean =>
  currentIndex().touched.has(spaceId)

/** This Space's sharing, when it is on. */
export const openShare = (spaceId: string): SpaceShare | null =>
  currentIndex().open.get(spaceId) ?? null

export const openShares = (): SpaceShare[] => [...currentIndex().open.values()]

/** People in a shared Space now, or waiting to be. */
export function guestsIn(share: SpaceShare): SpaceGuest[] {
  return [...currentIndex().guests.values()].filter(
    (guest) =>
      guest.share === share.id &&
      (guest.status === "joined" || guest.status === "waiting")
  )
}

const QUIET_MS = 30 * 24 * 60 * 60_000

/**
 * Since when no guest has been in a shared Space, once that is a month and
 * the owner hasn't said to keep sharing it since. Null otherwise.
 */
export function quietSince(share: SpaceShare, now = Date.now()): string | null {
  const last = [
    share.createdAt,
    ...guestsIn(share).flatMap(({ askedAt, joinedAt, lastSeenAt }) => [
      askedAt,
      joinedAt ?? "",
      lastSeenAt ?? "",
    ]),
  ].reduce((a, b) => (a > b ? a : b))
  if (now - Date.parse(last) < QUIET_MS) return null
  return share.keptAt && share.keptAt > last ? null : last
}

// ------------------------------------------------------------
// Changes
// ------------------------------------------------------------

let queue: Promise<unknown> = Promise.resolve()
let temporary = 0

async function load(path: string): Promise<ShareFile> {
  try {
    return parse(await readFile(path, "utf8"))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return { type: "worktable.space-shares", version: 1, shares: [], guests: [] }
  }
}

type Listener = (spaceId: string) => void
const listeners = new Set<Listener>()

/** Told after who is let into a Space changed, in this process. */
export function onSpaceShareChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Runs one change to the file, alone, and tells listeners which Spaces it touched. */
function change<T>(
  edit: (file: ShareFile) => { result: T; spaceId?: string; quiet?: boolean }
): Promise<T> {
  const work = async () => {
    const path = sharesPath(ensureAppDir())
    const root = getWorkspaceRoot()
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    const { result, spaceId, quiet } = await withCrossProcessLock(
      `${path}.lock`,
      { label: "Shared Spaces" },
      async () => {
        const file = await load(path)
        const made = edit(file)
        if (made.spaceId !== undefined) {
          if (getWorkspaceRoot() !== root)
            throw new Error("The Worktable changed. Try again.")
          const next = `${path}.tmp-${process.pid}-${temporary++}`
          await writeFile(next, `${JSON.stringify(file, null, 2)}\n`, "utf8")
          await chmod(next, 0o600)
          await rename(next, path)
          if (cache) cache.checkedAt = 0
        }
        return made
      }
    )
    if (spaceId !== undefined && !quiet)
      for (const listener of listeners) {
        try {
          listener(spaceId)
        } catch (error) {
          console.error("[space-shares] a listener failed:", logError(error))
        }
      }
    return result
  }
  const next = queue.then(work, work)
  queue = next.catch(() => undefined)
  return next
}

const now = () => new Date().toISOString()
const id = (prefix: string) => `${prefix}_${randomBytes(16).toString("base64url")}`

/** Turns sharing on for a Space, or answers the sharing that is already on. */
export function startShare(input: {
  spaceId: string
  epoch: string
  ownerName: string
  answers: string | null
}): Promise<SpaceShare> {
  return change((file) => {
    const existing = file.shares.find(
      (share) => share.spaceId === input.spaceId && !share.endedAt
    )
    if (existing?.epoch === input.epoch) return { result: existing }
    if (existing) existing.endedAt = now()
    const share: SpaceShare = {
      id: id("sps"),
      token: randomBytes(32).toString("base64url"),
      createdAt: now(),
      ...input,
    }
    file.shares.push(share)
    return { result: share, spaceId: input.spaceId }
  })
}

/** Turns sharing off. The link stops working and every guest is out at once. */
export function stopShare(spaceId: string): Promise<boolean> {
  return change((file) => {
    const share = file.shares.find(
      (candidate) => candidate.spaceId === spaceId && !candidate.endedAt
    )
    if (!share) return { result: false }
    share.endedAt = now()
    return { result: true, spaceId }
  })
}

export function updateShare(
  spaceId: string,
  update: Partial<Pick<SpaceShare, "answers" | "keptAt" | "ownerName">>
): Promise<SpaceShare | null> {
  return change<SpaceShare | null>((file) => {
    const share = file.shares.find(
      (candidate) => candidate.spaceId === spaceId && !candidate.endedAt
    )
    if (!share) return { result: null }
    Object.assign(share, update)
    return { result: share, spaceId }
  })
}

export type JoinOutcome =
  | { state: "joined" | "waiting"; guest: SpaceGuest }
  | { state: "removed" | "full" | "ended" }

/**
 * Someone presses Join. The first person to do so is let in; the link may
 * have been passed on by then, so anyone after them waits for the owner. A
 * person the owner took out isn't let back in by the link.
 */
export function joinShare(
  shareId: string,
  person: { subject: string; name: string; email?: string }
): Promise<JoinOutcome> {
  return change<JoinOutcome>((file) => {
    const share = file.shares.find(
      (candidate) => candidate.id === shareId && !candidate.endedAt
    )
    if (!share) return { result: { state: "ended" } }
    const { spaceId } = share
    let guest = file.guests.find(
      (candidate) =>
        candidate.spaceId === spaceId && candidate.subject === person.subject
    )
    const here = guest?.share === shareId
    if (here && guest!.status === "removed")
      return { result: { state: "removed" } }
    if (here && (guest!.status === "joined" || guest!.status === "waiting")) {
      if (guest!.name === person.name && guest!.email === person.email)
        return { result: { state: guest!.status, guest: guest! } }
      Object.assign(guest!, { name: person.name, email: person.email })
      return { result: { state: guest!.status, guest: guest! }, spaceId }
    }
    const others = file.guests.filter(
      (candidate) => candidate.share === shareId && candidate !== guest
    )
    if (
      others.filter(({ status }) => status === "joined" || status === "waiting")
        .length >= SPACE_GUESTS_MAX
    )
      return { result: { state: "full" } }
    // Whoever came first keeps that, also after leaving: the owner sent the
    // link for one person, and it was used.
    const first = others.length === 0 && !here
    const known = here && guest!.joinedAt !== undefined
    const state = first || known ? ("joined" as const) : ("waiting" as const)
    const at = now()
    if (!guest) {
      guest = {
        id: id("gst"),
        spaceId,
        share: shareId,
        subject: person.subject,
        name: person.name,
        status: state,
        askedAt: at,
        answers: null,
      }
      file.guests.push(guest)
    }
    Object.assign(guest, {
      share: shareId,
      name: person.name,
      status: state,
      askedAt: at,
      ...(state === "joined" ? { joinedAt: at, lastSeenAt: at } : {}),
    })
    if (person.email) guest.email = person.email
    else delete guest.email
    return { result: { state, guest }, spaceId }
  })
}

/** The owner lets someone in, or takes them out; or a guest leaves. */
export function setGuestStatus(
  guestId: string,
  status: "joined" | "removed" | "left"
): Promise<SpaceGuest | null> {
  return change<SpaceGuest | null>((file) => {
    const guest = file.guests.find((candidate) => candidate.id === guestId)
    if (!guest || (guest.status !== "joined" && guest.status !== "waiting"))
      return { result: null }
    if (guest.status === status) return { result: guest }
    guest.status = status
    if (status === "joined") guest.joinedAt = now()
    return { result: guest, spaceId: guest.spaceId }
  })
}

export function setGuestAnswers(
  guestId: string,
  answers: GuestAgent | null
): Promise<SpaceGuest | null> {
  return change<SpaceGuest | null>((file) => {
    const guest = file.guests.find((candidate) => candidate.id === guestId)
    if (!guest || guest.status !== "joined") return { result: null }
    if (
      guest.answers?.key === answers?.key &&
      guest.answers?.name === answers?.name
    )
      return { result: guest }
    guest.answers = answers
    return { result: guest, spaceId: guest.spaceId }
  })
}

const SEEN_EVERY_MS = 10 * 60_000

/** That a guest was here, noted now and then. */
export async function noteGuestSeen(guest: SpaceGuest): Promise<void> {
  if (
    guest.lastSeenAt &&
    Date.now() - Date.parse(guest.lastSeenAt) < SEEN_EVERY_MS
  )
    return
  await change<void>((file) => {
    const stored = file.guests.find((candidate) => candidate.id === guest.id)
    if (stored?.status !== "joined") return { result: undefined }
    stored.lastSeenAt = now()
    return { result: undefined, spaceId: stored.spaceId, quiet: true }
  })
}

/** The sharing a link's secret opens, when it is on. */
export function shareForToken(token: string): SpaceShare | null {
  const digest = (value: string) => createHash("sha256").update(value).digest()
  const given = digest(token)
  return (
    openShares().find((share) => timingSafeEqual(digest(share.token), given)) ??
    null
  )
}

/** A person in one sharing, whatever became of them there. */
export function guestInShare(
  shareId: string,
  subject: string
): SpaceGuest | null {
  for (const guest of currentIndex().guests.values())
    if (guest.share === shareId && guest.subject === subject) return guest
  return null
}
