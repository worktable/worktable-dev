import { randomBytes } from "node:crypto"
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type {
  ThreadActivity,
  ThreadHeldTurn,
  ThreadLocation,
} from "@worktable/types"
import { threadLocationKey } from "@worktable/types"
import { ensureAppDir } from "./app-storage.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { readFileFingerprint } from "./file-fingerprint.ts"
import { notifyWorkspaceChange, onWorkspaceChange } from "./workspace-events.ts"
import { workspaceCacheKey } from "./workspace.ts"
import { grokBotPolicy, updateGrokBot } from "./grok-bot-store.ts"
import { newWorktableId } from "./worktable-handle.ts"

type InternalDeliveryState =
  | "queued"
  | "leased"
  | "accepted"
  | "working"
  | "receiving"
  | "replied"
  | "failed"

interface DeliveryRecord {
  messageId: string
  threadId: string
  location: ThreadLocation
  authorId: string
  participantId: string
  identityId: string
  state: InternalDeliveryState
  revision: number
  attempts: number
  nextAttemptAt?: string
  leaseId?: string
  leaseExpiresAt?: string
  /** Persisted fencing survives disconnects, restarts, and routine edits. */
  managedBy?: "grok-bot"
  /**
   * A comment sent to this agent, delivered like a thread message. threadId
   * is the comment's id and messageId the request's. Comments on one page
   * are handed out together, under one lease.
   */
  comment?: CommentDeliveryRef
  /** The lease whose reply answered this comment, so a retry finds it done. */
  repliedUnder?: string
  /**
   * The turn this went out in: everything one agent was handed from one
   * conversation under one lease, a page of comments or a thread's messages.
   * A retry keeps it and its members, so a runtime can tell the turn it
   * already answered. (Named for the comment pages it first grouped; an
   * older release reads it for those alone.)
   */
  batchId?: string
  /**
   * A message that came in the conversation while the agent held a turn
   * there. It asks the agent nothing; it goes out in the agent's next turn
   * there, so the agent reads it, and closes with that turn. An older
   * release, which doesn't know it, retires it as an ask no longer open.
   */
  context?: true
  /**
   * A person's message to the room that another agent answered while this
   * copy was in a turn: if the turn ends without an answer, it is let go.
   */
  roomAnswered?: true
  /**
   * A line that rides in the agent's next turn in its conversation and never
   * starts one: an agent's reply to this agent's message, which asks nothing.
   */
  rides?: true
  /**
   * When the turn this went out in was handed to the agent. A message said in
   * the conversation after it is a follow-up for that turn; one said before
   * it, the agent read with the turn, and a post under its lease is checked
   * from there (preview). Records leased before this was kept have none.
   */
  handedAt?: string
  /**
   * The newest message of the thread the turn's claim read, raised by each
   * checked post under its lease: how far the agent has seen (preview).
   */
  readThrough?: number
  /**
   * The turn was taken, then went quiet, and was handed back once to its
   * agent. Going quiet again marks it for a person.
   */
  interrupted?: true
  /**
   * The session that holds this turn, by the id of its wait, when a
   * waiting session rather than a runtime took it (preview). The nonce is
   * the wait task's, so cancelling an old task leaves a successor's turn.
   */
  session?: { holdId: string; nonce?: string }
  /**
   * Handed back while its conversation was still held: it is offered to
   * waits again once the conversation is free.
   */
  returned?: true
  /** The comment's pending-list revision, so an older snapshot can't retire it. */
  pendingRevision?: number
  receivedCharacters?: number
  error?: {
    code: string
    message: string
    retryable: boolean
  }
  createdAt: string
  updatedAt: string
}

interface DeliveryFile {
  type: "worktable.thread-deliveries"
  version: 4
  deliveries: DeliveryRecord[]
  canonicalRevisions: Record<string, number>
  /** Agents whose runtime has asked for comments; only these get them. */
  commentParticipants?: string[]
  /**
   * Agents whose runtime last claimed turns whole (preview). Only these are
   * handed the messages said while they held a turn; every other runtime
   * gets one ask at a time, as before. An older release ignores the field.
   */
  turnParticipants?: string[]
  /**
   * Agents whose runtime last claimed without saying it can tell a guest from
   * its owner. A guest's message waits until one says so.
   */
  guestlessParticipants?: string[]
  /**
   * When records from before turns were converted (convertOnce). A file
   * without it is converted before its first change; an older release drops
   * it, so upgrading again converts what that release wrote.
   */
  convertedAt?: string
}

/** A comment request delivered to an agent, and the page it is on. */
export interface CommentDeliveryRef {
  spaceId: string
  annotationId: string
  requestId: string
  /** The page: its durable id, or its path when it has none. */
  page: string
}

export class ThreadDeliveryError extends Error {
  readonly code: "LEASE_LOST" | "DELIVERY_FAILED"

  constructor(code: "LEASE_LOST" | "DELIVERY_FAILED", message: string) {
    super(message)
    this.name = "ThreadDeliveryError"
    this.code = code
  }
}

export interface ClaimedDelivery {
  messageId: string
  threadId: string
  location: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  leaseId: string
  leaseExpiresAt: string
  attempt: number
  identityId: string
  /** Comments on one page, leased together, instead of a thread message. */
  comments?: CommentDeliveryRef[]
  /** The turn, the same on every retry of it. */
  turnId: string
  /**
   * A thread turn's messages, oldest first: its open asks and the messages
   * that came while the agent last held this conversation. A claim that
   * doesn't take turns is handed one.
   */
  messages?: Array<{ messageId: string; ask: boolean }>
  /** The turn was taken before and stopped partway; this is its one hand-back. */
  interrupted?: true
}

/** Default execution deadline before an unanswered claim or wait hold lapses. */
export const DEFAULT_EXECUTION_DEADLINE_MINUTES = 30
export const DEFAULT_EXECUTION_DEADLINE_MS =
  DEFAULT_EXECUTION_DEADLINE_MINUTES * 60_000

const LEASE_MS = 60_000
/**
 * A person leaves comments on a page in a run, seconds apart. A new page
 * turn waits until the page has been quiet this long, so the run goes out
 * as one turn, but never longer than SETTLE_MAX_MS after its first comment.
 */
const SETTLE_MS = 1_500
const SETTLE_MAX_MS = 5_000
const MAX_ATTEMPTS = 3
const PROGRESS_COALESCE_MS = 500

let mutationQueue: Promise<unknown> = Promise.resolve()
let tmpCounter = 0

function normalizeDeliveryLocation(
  location: ThreadLocation | string
): ThreadLocation {
  return typeof location === "string"
    ? { kind: "space", spaceId: location }
    : location
}

function deliveryInputLocation(input: {
  location?: ThreadLocation
  spaceId?: string
}): ThreadLocation {
  if (input.location) return input.location
  if (input.spaceId) return { kind: "space", spaceId: input.spaceId }
  throw new Error("Thread delivery location is required")
}

/**
 * When this process started serving Worktable, as the server declares at
 * boot. Worktable's own downtime is not an agent's silence: every hold in
 * progress then gets until a minute past start-up to be heard from, so a
 * runtime can reconnect after a restart. A process that only loads this
 * store, such as the CLI's in-process MCP, declares nothing and gives no
 * grace.
 */
let startedAt: number | undefined
/** Delivery files whose holds have been renewed since that start. */
const renewedSinceStart = new Set<string>()

/** The server has started; null clears it, for tests. */
export function declareServerStart(at: number | null = Date.now()): void {
  startedAt = at ?? undefined
  renewedSinceStart.clear()
  checkedForConversion.clear()
}

/**
 * Once per server start and file, before anything can settle a lapsed turn:
 * every hold in progress, a Grok Bot's included, runs to at least LEASE_MS
 * past start-up, so its runtime can reconnect. A deadline before that floor
 * moves to it; a later one is never moved.
 */
async function renewHoldsAfterStart(): Promise<void> {
  if (startedAt === undefined) return
  const path = deliveryPath()
  if (renewedSinceStart.has(path)) return
  const file = await loadFile()
  const start = startedAt
  const floor = start + LEASE_MS
  // Only holds already in progress when the server started.
  const renewed = file.deliveries.filter(
    (record) =>
      held(record) &&
      Date.parse(record.updatedAt) < start &&
      (!record.leaseExpiresAt || Date.parse(record.leaseExpiresAt) < floor)
  )
  for (const record of renewed)
    record.leaseExpiresAt = new Date(floor).toISOString()
  if (renewed.length) await saveFile(file)
  renewedSinceStart.add(path)
}

// ============================================================
// Records from before turns, converted once
// ============================================================
//
// Before turns, a waiting session held its requests and comments in the
// pending list, and a runtime's lease on a thread had no turn of its own.
// Everything else on file then reads as it is. Converted once per file,
// before a process first changes it: a session's hold on an ask still
// waiting becomes that session's turn, so neither a runtime nor another
// session takes the ask while the session answers it; a lease in flight
// gets a turn of its own, so a hand-back goes out as itself. Nothing is
// removed. The file as it was is kept beside it until a later start reads
// the converted one whole.

/** Delivery files this process has checked for conversion. */
const checkedForConversion = new Set<string>()

/**
 * Beside the file, named so nothing that lists the folder's `.json` files
 * reads it as live deliveries. A Cloud backup carries it as the file's
 * sidecar, and the start after a restore drops it.
 */
function conversionBackupPath(path: string): string {
  return `${path}.before-turns`
}

async function convertOnce(): Promise<void> {
  const path = deliveryPath()
  if (checkedForConversion.has(path)) return
  let original: string
  try {
    original = await readFile(path, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    checkedForConversion.add(path)
    return
  }
  const file = await loadFile()
  const backup = conversionBackupPath(path)
  if (file.convertedAt) {
    // Converted by an earlier process and read whole since: the file as it
    // was has done its job.
    await rm(backup, { force: true })
    checkedForConversion.add(path)
    return
  }
  // The file as it was, written whole before the conversion is: a crash
  // between the two converts again from the same file.
  const tmp = `${backup}.tmp-${process.pid}-${tmpCounter++}`
  try {
    await writeFile(tmp, original, { encoding: "utf8", mode: 0o600 })
    await rename(tmp, backup)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
  const nowMs = Date.now()
  // Asks only ever move from waiting to held: none closes.
  const changed = convertRecords(file, await sessionHoldsOnFile(), nowMs)
  file.convertedAt = new Date(nowMs).toISOString()
  await saveFile(file)
  checkedForConversion.add(path)
  for (const record of changed) notify(record)
}

interface SessionHold {
  participantId: string
  holdId: string
  nonce?: string
  expiresAt: string
}

/**
 * The holds waiting sessions have in the pending list, by item, read from
 * its file: the pending list itself reads this store, so it can't be asked.
 */
async function sessionHoldsOnFile(): Promise<Map<string, SessionHold>> {
  const holds = new Map<string, SessionHold>()
  let items: Record<string, Partial<{
    participantId: string
    heldBy: string
    heldByNonce: string
    holdExpiresAt: string
  }>>
  let text: string
  try {
    text = await readFile(
      join(ensureAppDir(), "pending", `${workspaceCacheKey()}.json`),
      "utf8"
    )
  } catch (error) {
    // No list: no holds. Any other failure is thrown, so the file isn't
    // marked converted without them and the next change tries again.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return holds
    throw error
  }
  try {
    const marks = JSON.parse(text) as { type?: unknown; items?: typeof items }
    if (marks?.type !== "worktable.pending" || !marks.items) return holds
    items = marks.items
  } catch {
    // Not a pending list, which the pending list starts again itself: no holds.
    return holds
  }
  for (const [itemId, marks] of Object.entries(items))
    if (marks.participantId && marks.heldBy && marks.holdExpiresAt)
      holds.set(itemId, {
        participantId: marks.participantId,
        holdId: marks.heldBy,
        ...(marks.heldByNonce ? { nonce: marks.heldByNonce } : {}),
        expiresAt: marks.holdExpiresAt,
      })
  return holds
}

/** Converts records from before turns in place; returns those it changed. */
function convertRecords(
  file: DeliveryFile,
  holds: ReadonlyMap<string, SessionHold>,
  nowMs: number
): DeliveryRecord[] {
  const now = new Date(nowMs).toISOString()
  const newTurnId = () => `trn_${randomBytes(12).toString("base64url")}`
  const changed: DeliveryRecord[] = []
  // A lease in flight: one turn of its own, shared by what it covers.
  const leaseTurns = new Map<string, string>()
  for (const record of file.deliveries) {
    if (record.state === "queued" || record.state === "replied") continue
    if (record.state === "failed" || !record.leaseId || record.batchId) continue
    let turn = leaseTurns.get(record.leaseId)
    if (!turn) leaseTurns.set(record.leaseId, (turn = newTurnId()))
    record.batchId = turn
    changed.push(record)
  }
  // A session's hold on an ask still waiting: that session's turn, until
  // the hold would have run out. One holder per conversation, the earliest.
  const held = file.deliveries
    .flatMap((record) => {
      const hold = holds.get(sessionItemId(record))
      return record.state === "queued" &&
        !record.managedBy &&
        !record.context &&
        !record.rides &&
        hold &&
        hold.participantId === record.participantId &&
        Date.parse(hold.expiresAt) > nowMs
        ? [{ record, hold }]
        : []
    })
    .sort((a, b) => a.hold.expiresAt.localeCompare(b.hold.expiresAt))
  const holders = new Map<string, ReturnType<typeof conversationHolders>>()
  for (const { record, hold } of held) {
    let turns = holders.get(record.participantId)
    if (!turns)
      holders.set(
        record.participantId,
        (turns = conversationHolders(file.deliveries, record.participantId, nowMs))
      )
    const key = conversationKey(record)
    const current = turns.get(key)
    // Another holder has the conversation: this waits behind its turn.
    if (current && current.holdId !== hold.holdId) continue
    const turn = current ?? {
      leaseId: newWorktableId("lease", randomBytes(18).toString("base64url")),
      leaseExpiresAt: hold.expiresAt,
      batchId: record.batchId ?? newTurnId(),
      holdId: hold.holdId,
    }
    turns.set(key, turn)
    record.state = "accepted"
    record.session = {
      holdId: hold.holdId,
      ...(hold.nonce ? { nonce: hold.nonce } : {}),
    }
    record.leaseId = turn.leaseId
    record.leaseExpiresAt = turn.leaseExpiresAt
    record.batchId = turn.batchId
    record.attempts += 1
    record.nextAttemptAt = undefined
    record.error = undefined
    record.revision += 1
    record.updatedAt = now
    changed.push(record)
  }
  return changed
}

function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const locked = () =>
    withCrossProcessLock(
      `${deliveryPath()}.lock`,
      { label: "Thread delivery state" },
      async () => {
        await convertOnce()
        await renewHoldsAfterStart()
        return fn()
      }
    )
  const next = mutationQueue.then(locked, locked)
  mutationQueue = next.catch(() => undefined)
  return next
}

function deliveryPath(): string {
  return join(
    ensureAppDir(),
    "thread-deliveries",
    `${workspaceCacheKey()}.json`
  )
}

function emptyFile(): DeliveryFile {
  return {
    type: "worktable.thread-deliveries",
    version: 4,
    deliveries: [],
    canonicalRevisions: {},
    // A new file holds nothing from before turns.
    convertedAt: new Date().toISOString(),
  }
}

/**
 * The conversations each agent held a turn in, as the file last read or
 * written for a change had them. A write that leaves one free offers what
 * still waits there to waits again.
 */
let heldOnDisk = { conversations: new Set<string>(), records: new Set<string>() }

function heldConversations(deliveries: readonly DeliveryRecord[]) {
  const held_ = { conversations: new Set<string>(), records: new Set<string>() }
  for (const record of deliveries)
    if (held(record)) {
      held_.conversations.add(heldKey(record))
      held_.records.add(`${heldKey(record)}\0${record.messageId}`)
    }
  return held_
}

function heldKey(record: DeliveryRecord): string {
  return `${record.participantId}\0${conversationKey(record)}`
}

async function loadFile(): Promise<DeliveryFile> {
  const file = await parseFile()
  heldOnDisk = heldConversations(file.deliveries)
  return file
}

async function parseFile(): Promise<DeliveryFile> {
  try {
    const value = JSON.parse(await readFile(deliveryPath(), "utf8")) as unknown
    if (
      !value ||
      typeof value !== "object" ||
      (value as { type?: unknown }).type !== "worktable.thread-deliveries" ||
      ![1, 2, 3, 4].includes(
        (value as { version?: unknown }).version as number
      ) ||
      !Array.isArray((value as { deliveries?: unknown }).deliveries)
    ) {
      throw new Error("Invalid thread delivery file")
    }
    const stored = value as {
      version: 1 | 2 | 3 | 4
      canonicalRevisions?: Record<string, number>
      commentParticipants?: string[]
      turnParticipants?: string[]
      guestlessParticipants?: string[]
      convertedAt?: string
      deliveries: Array<
        | DeliveryRecord
        | (Omit<DeliveryRecord, "location"> & {
            spaceId: string
          })
      >
    }
    return {
      type: "worktable.thread-deliveries",
      version: 4,
      canonicalRevisions: stored.canonicalRevisions ?? {},
      commentParticipants: stored.commentParticipants ?? [],
      turnParticipants: stored.turnParticipants ?? [],
      guestlessParticipants: stored.guestlessParticipants ?? [],
      ...(stored.convertedAt ? { convertedAt: stored.convertedAt } : {}),
      deliveries: stored.deliveries.map((delivery) =>
        "location" in delivery
          ? {
              ...delivery,
              identityId:
                delivery.identityId ??
                `idt_${delivery.participantId.replace(/^ptc_/, "")}`,
            }
          : {
              ...delivery,
              location: { kind: "space", spaceId: delivery.spaceId },
              spaceId: undefined,
              identityId:
                delivery.identityId ??
                `idt_${delivery.participantId.replace(/^ptc_/, "")}`,
            }
      ),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyFile()
    throw error
  }
}

interface DeliveryReadState {
  path: string
  /** The file's fingerprint when it was read; null when it did not exist. */
  key: string | null
  racy: boolean
  deliveries: readonly DeliveryRecord[]
  commentParticipants: ReadonlySet<string>
  turnParticipants: ReadonlySet<string>
  guestlessParticipants: ReadonlySet<string>
  lookup: ThreadActivityLookup
  /** Names this reading of the state; a later reading has a higher one. */
  version: number
}

let readState: DeliveryReadState | undefined
let lastStateVersion = 0

/**
 * A number that only goes up, across restarts too, for each reading of the
 * delivery state: the app keeps what a later reading shows.
 */
function nextStateVersion(): number {
  lastStateVersion = Math.max(lastStateVersion + 1, Date.now() * 1000)
  return lastStateVersion
}
/**
 * The agents whose runtimes asked for comments, as this process last read
 * or wrote them. Only this process writes the file, so asking it costs no
 * read on the request path.
 */
let commentTakers: ReadonlySet<string> | undefined

/** WORKTABLE_MODEL=0 turns off reuse of state derived from the file. */
function readStateTrusted(): boolean {
  return process.env["WORKTABLE_MODEL"] !== "0"
}

/**
 * The delivery state for reads, parsed again only when the file's
 * fingerprint changes. Callers must not modify it; writers load their own
 * copy under the lock.
 */
async function readDeliveryState(): Promise<DeliveryReadState> {
  const path = deliveryPath()
  // Stat before reading: a write that lands in between leaves an older
  // fingerprint, so the next read parses the file again.
  const fingerprint = await readFileFingerprint(path)
  const key = fingerprint?.key ?? null
  if (
    readState &&
    readState.path === path &&
    readState.key === key &&
    !readState.racy &&
    readStateTrusted()
  ) {
    return readState
  }
  // Taken before the file is read, so readings that overlap are ordered by
  // when each read it, not by when each finished.
  const version = nextStateVersion()
  const {
    deliveries,
    commentParticipants,
    turnParticipants,
    guestlessParticipants,
  } = await parseFile()
  // The server keeps one timer for session leases; after a restart it comes
  // back from the leases on file, before anything is written.
  if (startedAt !== undefined && !sessionLapseTimer)
    scheduleSessionLapse({ deliveries } as DeliveryFile)
  commentTakers = new Set(commentParticipants)
  readState = {
    path,
    key,
    racy: fingerprint?.racy ?? false,
    deliveries,
    commentParticipants: new Set(commentParticipants),
    turnParticipants: new Set(turnParticipants),
    guestlessParticipants: new Set(guestlessParticipants),
    lookup: activityLookup(deliveries),
    version,
  }
  return readState
}

async function saveFile(file: DeliveryFile): Promise<void> {
  const path = deliveryPath()
  // A conversation whose turn ended, however it ended, offers what still
  // waits there to waits again: a wait skipped it while it was held. Worked
  // out before the write, so what is remembered is saved with it.
  const now = heldConversations(file.deliveries)
  const freed: SessionTurnEnd[] = []
  for (const record of file.deliveries) {
    if (record.state !== "queued") {
      if (record.returned) record.returned = undefined
      continue
    }
    const key = heldKey(record)
    const handedBack = heldOnDisk.records.has(`${key}\0${record.messageId}`)
    // Still behind a turn: remembered, so it is offered once that ends.
    if (now.conversations.has(key)) {
      if (handedBack) record.returned = true
      continue
    }
    if (heldOnDisk.conversations.has(key) || record.returned) {
      freed.push({
        ...sessionEnd(record),
        wasHeld: handedBack || record.returned === true,
      })
      record.returned = undefined
    }
  }
  // Their items are saved as offered again before the write that ends their
  // turns holds, so a crash between the two shows an item once too often,
  // never leaves one unsaid. That saving is part of this write: if it fails,
  // nothing is written, and the next write tries again. Waits are told only
  // once the write holds.
  endedSessionTurns.push(...freed)
  const ended = endedSessionTurns.splice(0)
  const announcements: Array<() => void> = []
  if (ended.length) {
    try {
      for (const listener of sessionTurnListeners) {
        const announce = await listener(ended)
        if (announce) announcements.push(announce)
      }
    } catch (error) {
      endedSessionTurns.unshift(...ended)
      throw error
    }
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp-${process.pid}-${tmpCounter++}`
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8")
  await chmod(tmp, 0o600)
  await rename(tmp, path)
  commentTakers = new Set(file.commentParticipants ?? [])
  heldOnDisk = now
  for (const announce of announcements) {
    try {
      announce()
    } catch {
      // Telling waits never fails the write.
    }
  }
  scheduleSessionLapse(file)
}

function notify(record: DeliveryRecord): void {
  notifyWorkspaceChange({
    type: "threadActivity",
    location: record.location,
    ...(record.location.kind === "space"
      ? { spaceId: record.location.spaceId }
      : {}),
    threadId: record.threadId,
    messageId: record.messageId,
    participantId: record.participantId,
    identityId: record.identityId,
  })
}

function publicState(record: DeliveryRecord): ThreadActivity["state"] {
  switch (record.state) {
    case "queued":
    case "leased":
      return "queued"
    case "accepted":
    case "working":
      return "working"
    case "receiving":
      return "receiving"
    case "replied":
      return "replied"
    case "failed":
      return "failed"
  }
}

function activityFor(record: DeliveryRecord): ThreadActivity {
  return {
    messageId: record.messageId,
    participantId: record.participantId,
    identityId: record.identityId,
    state: publicState(record),
    revision: record.revision,
    attempts: record.attempts,
    receivedCharacters: record.receivedCharacters,
    updatedAt: record.updatedAt,
    error: record.error,
  }
}

function deliveryKey(
  location: ThreadLocation,
  threadId: string,
  messageId: string,
  identityId: string
): string {
  return `${threadLocationKey(location)}\0${threadId}\0${messageId}\0${identityId}`
}

function canonicalThreadKey(
  participantId: string,
  location: ThreadLocation,
  threadId: string
): string {
  return `${participantId}\0${threadLocationKey(location)}\0${threadId}`
}

function requireLease(
  file: DeliveryFile,
  messageId: string,
  leaseId: string,
  participantId: string
): DeliveryRecord {
  // A turn shares one lease: once the agent has answered the message or
  // comment the lease was reported against, another one of that turn still
  // holds it. A message from outside the turn never does.
  const holder = file.deliveries.find(
    (delivery) =>
      delivery.leaseId === leaseId && delivery.participantId === participantId
  )
  const record =
    file.deliveries.find(
      (delivery) =>
        delivery.messageId === messageId &&
        delivery.leaseId === leaseId &&
        delivery.participantId === participantId
    ) ??
    (holder?.batchId !== undefined &&
    file.deliveries.some(
      (delivery) =>
        delivery.messageId === messageId &&
        delivery.participantId === participantId &&
        delivery.batchId === holder.batchId
    )
      ? holder
      : undefined)
  if (
    !record ||
    !record.leaseExpiresAt ||
    Date.parse(record.leaseExpiresAt) <= Date.now()
  ) {
    throw new ThreadDeliveryError(
      "LEASE_LOST",
      `Delivery lease is no longer valid for message ${messageId}`
    )
  }
  return record
}

interface DeliveryReplyLease {
  messageId: string
  threadId: string
  location: ThreadLocation
  identityId: string
  participantId: string
  leaseId: string
}

function replyLease(
  file: DeliveryFile,
  input: DeliveryReplyLease
): DeliveryRecord {
  const turnMember = requireLease(
    file,
    input.messageId,
    input.leaseId,
    input.participantId
  )
  // A reply answers a message of its own turn, never another one the lease
  // happens to hold.
  const record =
    turnMember.messageId === input.messageId ? turnMember : undefined
  if (
    !record ||
    record.threadId !== input.threadId ||
    threadLocationKey(record.location) !== threadLocationKey(input.location) ||
    record.identityId !== input.identityId
  ) {
    throw new ThreadDeliveryError(
      "LEASE_LOST",
      `Delivery lease does not authorize ${input.identityId} in thread ${input.threadId}`
    )
  }
  if (record.managedBy === "grok-bot" && record.state === "leased") {
    throw new ThreadDeliveryError(
      "LEASE_LOST",
      "Accept the Grok Bot delivery before posting its reply"
    )
  }
  return record
}

/** Where a delivery lease handed out here belongs, and to whom; undefined once released. */
export async function deliveryLeaseHolder(
  leaseId: string
): Promise<{ location: ThreadLocation; participantId: string } | undefined> {
  const delivery = (await readDeliveryState()).deliveries.find(
    (candidate) => candidate.leaseId === leaseId
  )
  return delivery
    ? { location: delivery.location, participantId: delivery.participantId }
    : undefined
}

export async function requireThreadDeliveryLease(
  input: DeliveryReplyLease
): Promise<void> {
  await serialized(async () => {
    replyLease(await loadFile(), input)
  })
}

/** Linearize a managed reply with expiry/retry, including the canonical append. */
export async function commitThreadDeliveryReply<T>(
  input: DeliveryReplyLease,
  append: () => Promise<T>,
  replay?: () => Promise<T | null>
): Promise<T> {
  return serialized(async () => {
    const file = await loadFile()
    let record: DeliveryRecord
    try {
      record = replyLease(file, input)
    } catch (error) {
      if (
        error instanceof ThreadDeliveryError &&
        error.code === "LEASE_LOST" &&
        replay
      ) {
        const committed = await replay()
        if (committed) return committed
      }
      throw error
    }
    const result = await append()
    const settled = answerInTurn(file, record, new Date().toISOString())
    await saveFile(file)
    for (const member of settled) notify(member)
    return result
  })
}

function markReplied(record: DeliveryRecord, now: string): void {
  record.session = undefined
  record.state = "replied"
  record.leaseId = undefined
  record.leaseExpiresAt = undefined
  record.nextAttemptAt = undefined
  record.error = undefined
  record.revision += 1
  record.updatedAt = now
}

/** A thread record that still asks its agent for an answer. */
function askWaiting(record: DeliveryRecord): boolean {
  return (
    !record.context && record.state !== "replied" && record.state !== "failed"
  )
}

/**
 * One message of a thread turn was answered. Once none of the turn's asks
 * still waits, the turn is over: the messages it carried to read are done
 * with it. Until then the rest stay under the turn's lease. Returns every
 * record that changed.
 */
function answerInTurn(
  file: DeliveryFile,
  record: DeliveryRecord,
  now: string
): DeliveryRecord[] {
  const turn = record.batchId
    ? file.deliveries.filter(
        (member) =>
          member !== record &&
          !member.comment &&
          member.participantId === record.participantId &&
          member.batchId === record.batchId
      )
    : []
  markReplied(record, now)
  if (turn.some(askWaiting)) return [record]
  const read = turn.filter(
    (member) =>
      member.context && member.state !== "replied" && member.state !== "failed"
  )
  for (const member of read) markReplied(member, now)
  return [record, ...read]
}

function renewLease(record: DeliveryRecord, nowMs: number): void {
  // Native routines cannot reliably heartbeat. Their claim has one absolute deadline.
  if (record.managedBy === "grok-bot") return
  record.leaseExpiresAt = new Date(nowMs + LEASE_MS).toISOString()
}

export async function requiresManagedDeliveryLease(input: {
  participantId: string
  messageId: string
  threadId: string
  location: ThreadLocation
}): Promise<boolean> {
  if (await grokBotPolicy(input.participantId)) return true
  return (await readDeliveryState()).deliveries.some(
    (record) =>
      record.managedBy === "grok-bot" &&
      record.participantId === input.participantId &&
      record.messageId === input.messageId &&
      record.threadId === input.threadId &&
      threadLocationKey(record.location) === threadLocationKey(input.location)
  )
}

function active(record: DeliveryRecord): boolean {
  return (
    record.state !== "queued" &&
    record.state !== "replied" &&
    record.state !== "failed"
  )
}
/**
 * A line that only rides: it asks the agent nothing and comes with a turn
 * something else starts. Once it asks, it starts one like any ask.
 */
function riding(record: DeliveryRecord): boolean {
  return record.context === true && record.rides === true
}

/**
 * Why a guest's message waits: the agent's connector can't tell it apart.
 * An earlier version marked the whole turn, with GUEST_MESSAGES_UNSUPPORTED:
 * those are offered again, and only the guest's are marked here.
 */
export const GUEST_MESSAGE_WAITS = "GUEST_MESSAGE_WAITS"

/**
 * A guest's message this agent's connector was offered and can't take. It
 * waits for one that can, and nothing else sent to the agent waits behind it.
 */
function awaitsConnector(
  record: DeliveryRecord,
  options: { guestMessages?: boolean }
): boolean {
  return (
    !options.guestMessages && record.error?.code === GUEST_MESSAGE_WAITS
  )
}

/** Whether a guest's message waits that this agent's last claim couldn't take. */
export async function guestMessageWaits(participantId: string): Promise<boolean> {
  return serialized(async () =>
    (await loadFile()).deliveries.some(
      (record) =>
        record.participantId === participantId &&
        record.state === "queued" &&
        awaitsConnector(record, {})
    )
  )
}

/**
 * A message carried to read in a turn that ended without an answer: it asks
 * nothing, so there is nothing to retry or confirm. It is let go.
 */
function letGo(record: DeliveryRecord, now: string): void {
  record.session = undefined
  record.state = "failed"
  record.leaseId = undefined
  record.leaseExpiresAt = undefined
  record.nextAttemptAt = undefined
  record.error = {
    code: "DELIVERY_RETIRED",
    message: "Its turn ended without an answer.",
    retryable: false,
  }
  record.revision += 1
  record.updatedAt = now
}

const UNCONFIRMED_GROK =
  "Grok Bot's execution deadline passed. Check its run before retrying; external work may have completed."
const UNCONFIRMED_AGENT = "The agent took this message and then stopped reporting"

/**
 * Whether a runtime gets back, once, a turn it took and then went quiet on.
 * A Grok Bot's routine says how to pick an interrupted turn up again only in
 * the text that claims turns, so a Bot whose routine doesn't claim them yet
 * keeps its old rule: it never reruns uncertain work.
 */
function handsBackInterrupted(file: DeliveryFile, record: DeliveryRecord): boolean {
  return (
    record.managedBy !== "grok-bot" ||
    (file.turnParticipants ?? []).includes(record.participantId)
  )
}

/**
 * The one retry rule, applied to turns whose lease ran out:
 *
 * - Never accepted (still leased): nobody took it, so it goes back to wait,
 *   as its own turn. Handed out MAX_ATTEMPTS times without an accept, it
 *   fails as never confirmed, on its own messages only.
 * - Accepted, or reporting progress: the agent took it and went quiet. A
 *   runtime that takes interrupted turns gets it back once, marked as
 *   interrupted. Quiet again, or for a runtime that doesn't, its messages
 *   are marked unconfirmed for a person to retry, and it is never handed out
 *   again on its own. Nothing else of the agent's stops.
 *
 * A Grok Bot's claim made before its routine was set up had no accept-first
 * contract, so its being unaccepted proves nothing: it is marked
 * unconfirmed. Messages carried only to read go where their turn goes, or
 * are let go. Returns every record that changed.
 */
function settleLapsed(
  file: DeliveryFile,
  participantId: string,
  nowMs: number,
  scope: {
    /** This agent is a Grok Bot now. */
    policy: boolean
    /** Settle records claimed under the Bot's routine. */
    managed: boolean
    /** Settle records claimed as any other runtime claims. */
    unmanaged: boolean
  }
): DeliveryRecord[] {
  const now = new Date(nowMs).toISOString()
  const lapsed = file.deliveries.filter(
    (record) =>
      record.participantId === participantId &&
      held(record) &&
      (record.managedBy === "grok-bot" ? scope.managed : scope.unmanaged) &&
      (!record.leaseExpiresAt || Date.parse(record.leaseExpiresAt) <= nowMs)
  )
  for (const record of lapsed) {
    record.session = undefined
    const preRoutine = scope.policy && record.managedBy !== "grok-bot"
    if (scope.policy) record.managedBy = "grok-bot"
    // Handed back once already, it was taken before: a lapse now, accepted
    // again or not, can't prove nothing ran.
    const taken = record.state !== "leased" || preRoutine || record.interrupted
    const outcome = !taken
      ? record.attempts >= MAX_ATTEMPTS
        ? "never-confirmed"
        : "wait"
      : !preRoutine &&
          !record.interrupted &&
          handsBackInterrupted(file, record)
        ? "hand-back"
        : "unconfirmed"
    if (
      record.context &&
      (outcome === "never-confirmed" ||
        outcome === "unconfirmed" ||
        record.roomAnswered)
    ) {
      letGo(record, now)
      continue
    }
    record.leaseId = undefined
    record.leaseExpiresAt = undefined
    record.nextAttemptAt = undefined
    record.revision += 1
    record.updatedAt = now
    if (outcome === "unconfirmed") {
      record.state = "failed"
      record.error = {
        code: "REMOTE_EXECUTION_UNCONFIRMED",
        retryable: false,
        message: record.managedBy === "grok-bot" ? UNCONFIRMED_GROK : UNCONFIRMED_AGENT,
      }
    } else if (outcome === "never-confirmed") {
      record.state = "failed"
      record.error = {
        code: "DELIVERY_FAILED",
        message: "The agent never confirmed it got this message",
        retryable: false,
      }
    } else {
      if (outcome === "hand-back") record.interrupted = true
      record.state = "queued"
      record.error = undefined
    }
  }
  return lapsed
}

// ── Turns that waiting sessions take (preview) ───────────

/** A turn that ended without an answer: lapsed, given back or handed back. */
export interface SessionTurnEnd {
  participantId: string
  /** A thread message, or a comment's request id. */
  messageId: string
  threadId: string
  identityId: string
  /** For a comment: its request id. */
  requestId?: string
  /** It went back to wait, so a wait may take it again. */
  waitsAgain: boolean
  /**
   * It was in the turn that ended. One that only waited behind it is
   * offered again only if no wait has shown it.
   */
  wasHeld?: boolean
}

const endedSessionTurns: SessionTurnEnd[] = []
/**
 * Hears turns end before the write that ends them: what it must save, it
 * saves (a failure fails the write), and what it returns runs once the
 * write holds.
 */
type SessionTurnEndListener = (
  ended: SessionTurnEnd[]
) => Promise<(() => void) | void> | (() => void) | void
const sessionTurnListeners = new Set<SessionTurnEndListener>()

/** Hear turns end without an answer: a session's or a runtime's, lapsed or given back. */
export function onSessionTurnsEnded(
  listener: SessionTurnEndListener
): () => void {
  sessionTurnListeners.add(listener)
  return () => sessionTurnListeners.delete(listener)
}

function sessionEnd(record: DeliveryRecord): SessionTurnEnd {
  return {
    participantId: record.participantId,
    messageId: record.messageId,
    threadId: record.threadId,
    identityId: record.identityId,
    ...(record.comment ? { requestId: record.comment.requestId } : {}),
    waitsAgain: record.state === "queued",
  }
}

let sessionLapseTimer: ReturnType<typeof setTimeout> | undefined

/** Wait tasks cancelled lately, so a take still on its way holds nothing. */
const cancelledNonces = new Set<string>()
const CANCELLED_NONCES_KEPT = 1024

/** The pending-list item a record is a turn for. */
function sessionItemId(record: DeliveryRecord): string {
  return record.comment
    ? `cmt:${record.threadId}:${record.comment.requestId}`
    : `thr:${record.threadId}:${record.messageId}:${record.identityId}`
}

/**
 * A session can't report progress, so nothing else tells Worktable its turn
 * ran out: one timer for the earliest session lease, which settles it by the
 * retry rule and lets waits take it again.
 */
function scheduleSessionLapse(file: DeliveryFile): void {
  if (sessionLapseTimer) clearTimeout(sessionLapseTimer)
  sessionLapseTimer = undefined
  let earliest = Number.POSITIVE_INFINITY
  const participants = new Set<string>()
  for (const record of file.deliveries) {
    if (!record.session || !held(record) || !record.leaseExpiresAt) continue
    earliest = Math.min(earliest, Date.parse(record.leaseExpiresAt))
    participants.add(record.participantId)
  }
  if (!Number.isFinite(earliest)) return
  // Set for this delivery file: fired after the app folder or workspace
  // changed, it does nothing there.
  const path = deliveryPath()
  sessionLapseTimer = setTimeout(
    () => {
      sessionLapseTimer = undefined
      if (deliveryPath() !== path) return
      void serialized(async () => {
        const current = await loadFile()
        const nowMs = Date.now()
        const lapsed = [...participants].flatMap((participantId) =>
          settleLapsed(current, participantId, nowMs, {
            policy: false,
            managed: false,
            unmanaged: true,
          })
        )
        if (lapsed.length) {
          await saveFile(current)
          for (const record of lapsed) notify(record)
        } else scheduleSessionLapse(current)
      }).catch(() => {
        console.error("[Worktable] A session's lapsed turns could not be settled")
      })
    },
    Math.max(earliest - Date.now(), 0)
  )
  sessionLapseTimer.unref?.()
}

/** The server's timer for session leases, from what is on file, if it isn't set. */
export async function ensureSessionLapseTimer(): Promise<void> {
  if (startedAt === undefined || sessionLapseTimer) return
  scheduleSessionLapse({
    deliveries: (await readDeliveryState()).deliveries,
  } as DeliveryFile)
}

/**
 * Settle this agent's session turns whose lease ran out, so a wait reads
 * them as they are now: handed back, or marked. Takes the lock only when one
 * has lapsed.
 */
export async function settleLapsedSessionTurns(participantId: string): Promise<void> {
  const nowMs = Date.now()
  const lapsed = (deliveries: readonly DeliveryRecord[]) =>
    deliveries.some(
      (record) =>
        record.participantId === participantId &&
        record.session !== undefined &&
        held(record) &&
        (!record.leaseExpiresAt || Date.parse(record.leaseExpiresAt) <= nowMs)
    )
  if (!lapsed((await readDeliveryState()).deliveries)) return
  await serialized(async () => {
    const file = await loadFile()
    const settled = settleLapsed(file, participantId, Date.now(), {
      policy: false,
      managed: false,
      unmanaged: true,
    })
    if (!settled.length) return
    await saveFile(file)
    for (const record of settled) notify(record)
  })
}

/**
 * The asks a turn's lease handed this identity in one thread that still
 * wait: what one reply under that lease answers. Asks said after the turn was
 * handed out aren't in it; they wait for the next one.
 */
export async function turnAsks(input: {
  participantId: string
  leaseId: string
  identityId: string
  threadId: string
  location: ThreadLocation
}): Promise<string[]> {
  const conversation = threadLocationKey(input.location)
  return (await readDeliveryState()).deliveries
    .filter(
      (record) =>
        record.participantId === input.participantId &&
        record.leaseId === input.leaseId &&
        record.identityId === input.identityId &&
        record.threadId === input.threadId &&
        threadLocationKey(record.location) === conversation &&
        askWaiting(record)
    )
    .map((record) => record.messageId)
}

/**
 * When the turn this lease holds was handed to a runtime that reads turns
 * whole; undefined for any other runtime, or a lease no longer held.
 */
export async function turnReadAt(
  participantId: string,
  leaseId: string
): Promise<{ handedAt: string; readThrough?: number } | undefined> {
  const state = await readDeliveryState()
  if (!state.turnParticipants.has(participantId)) return undefined
  const record = state.deliveries.find(
    (record) =>
      record.participantId === participantId && record.leaseId === leaseId
  )
  return record?.handedAt
    ? {
        handedAt: record.handedAt,
        ...(record.readThrough !== undefined
          ? { readThrough: record.readThrough }
          : {}),
      }
    : undefined
}

/**
 * A checked post under this lease showed its writer had read the thread up
 * to this message: later posts in the turn are checked from there.
 */
export async function noteTurnReadThrough(
  participantId: string,
  leaseId: string,
  sequence: number
): Promise<void> {
  await serialized(async () => {
    const file = await loadFile()
    const turn = file.deliveries.filter(
      (record) =>
        record.participantId === participantId &&
        record.leaseId === leaseId &&
        (record.readThrough ?? 0) < sequence
    )
    if (!turn.length) return
    for (const record of turn) record.readThrough = sequence
    await saveFile(file)
  })
}

/** One item a session's wait would show: a thread request or a comment request. */
export type SessionTurnRef =
  | {
      key: string
      location: ThreadLocation
      threadId: string
      messageId: string
      identityId?: string
    }
  | { key: string; requestId: string }

function findTurnRecord(
  file: DeliveryFile,
  participantId: string,
  ref: SessionTurnRef
): DeliveryRecord | undefined {
  return file.deliveries.find((record) =>
    record.participantId !== participantId
      ? false
      : "requestId" in ref
        ? record.comment?.requestId === ref.requestId
        : !record.comment &&
          record.messageId === ref.messageId &&
          record.threadId === ref.threadId &&
          (!ref.identityId || record.identityId === ref.identityId) &&
          threadLocationKey(record.location) === threadLocationKey(ref.location)
  )
}

/** Who holds each conversation of this agent's, by its key. */
function conversationHolders(
  deliveries: readonly DeliveryRecord[],
  participantId: string,
  nowMs: number
): Map<string, { holdId?: string; leaseId?: string; leaseExpiresAt?: string; batchId?: string }> {
  const holders = new Map<
    string,
    { holdId?: string; leaseId?: string; leaseExpiresAt?: string; batchId?: string }
  >()
  for (const record of deliveries) {
    if (
      record.participantId !== participantId ||
      !held(record) ||
      !record.leaseExpiresAt ||
      Date.parse(record.leaseExpiresAt) <= nowMs
    )
      continue
    holders.set(conversationKey(record), {
      holdId: record.session?.holdId,
      leaseId: record.leaseId,
      leaseExpiresAt: record.leaseExpiresAt,
      batchId: record.batchId,
    })
  }
  return holders
}

/**
 * Which of these items another holder has: a runtime, or another session
 * of this agent, holding their conversation's turn. Read only.
 */
export async function sessionItemsHeldElsewhere(
  participantId: string,
  refs: readonly SessionTurnRef[],
  holdId: string | undefined
): Promise<Set<string>> {
  const { deliveries } = await readDeliveryState()
  const holders = conversationHolders(deliveries, participantId, Date.now())
  const file = { deliveries } as DeliveryFile
  const elsewhere = new Set<string>()
  for (const ref of refs) {
    const record = findTurnRecord(file, participantId, ref)
    if (!record) continue
    const holder = holders.get(conversationKey(record))
    // A runtime's turn is never a wait's own.
    if (holder && (holder.holdId === undefined || holder.holdId !== holdId))
      elsewhere.add(ref.key)
  }
  return elsewhere
}

/**
 * A waiting session takes the turns of the conversations its wait shows it,
 * in the store runtimes claim from, with the same rules: nobody else of this
 * agent takes a conversation it holds until the turn ends on a reply, a
 * lapse or the wait being cancelled. A session can't send heartbeats, so its
 * lease is the execution deadline; a lapse is settled by the retry rule.
 *
 * Returns the items the session holds now (newly or already), and those
 * another holder has. An item with no turn of its own is in neither.
 */
export async function takeSessionTurns(
  participantId: string,
  refs: readonly SessionTurnRef[],
  holder: { holdId: string; nonce?: string; durationMs?: number }
): Promise<{
  held: Set<string>
  elsewhere: Set<string>
  newlyHeld: string[]
  /** Items the store has no turn for, such as after app data was lost. */
  untracked: Set<string>
  /** Items waiting out a retry delay: takeable later, as they are. */
  later: Set<string>
}> {
  const result = {
    held: new Set<string>(),
    elsewhere: new Set<string>(),
    newlyHeld: [] as string[],
    untracked: new Set<string>(),
    later: new Set<string>(),
  }
  if (!refs.length) return result
  // A Grok Bot takes its work by its routine's claims, never by a wait.
  if (await grokBotPolicy(participantId)) return result
  return serialized(async () => {
    if (holder.nonce && cancelledNonces.has(holder.nonce)) return result
    const file = await loadFile()
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const changed = settleLapsed(file, participantId, nowMs, {
      policy: false,
      managed: false,
      unmanaged: true,
    })
    const holders = conversationHolders(file.deliveries, participantId, nowMs)
    const durationMs = holder.durationMs ?? DEFAULT_EXECUTION_DEADLINE_MS
    for (const ref of refs) {
      const record = findTurnRecord(file, participantId, ref)
      if (!record || record.context) {
        result.untracked.add(ref.key)
        continue
      }
      const key = conversationKey(record)
      const current = holders.get(key)
      if (current && current.holdId !== holder.holdId) {
        result.elsewhere.add(ref.key)
        continue
      }
      if (held(record) && record.session?.holdId === holder.holdId) {
        result.held.add(ref.key)
        continue
      }
      if (record.state !== "queued") continue
      if (record.nextAttemptAt && Date.parse(record.nextAttemptAt) > nowMs) {
        result.later.add(ref.key)
        continue
      }
      // One turn per conversation: a second item there joins the session's.
      const turn = current ?? {
        leaseId: newWorktableId("lease", randomBytes(18).toString("base64url")),
        leaseExpiresAt: new Date(nowMs + durationMs).toISOString(),
        batchId: record.batchId ?? `trn_${randomBytes(12).toString("base64url")}`,
        holdId: holder.holdId,
      }
      holders.set(key, turn)
      record.state = "accepted"
      record.session = {
        holdId: holder.holdId,
        ...(holder.nonce ? { nonce: holder.nonce } : {}),
      }
      record.leaseId = turn.leaseId
      record.leaseExpiresAt = turn.leaseExpiresAt
      record.batchId = turn.batchId
      record.attempts += 1
      record.nextAttemptAt = undefined
      record.error = undefined
      record.receivedCharacters = undefined
      record.revision += 1
      record.updatedAt = now
      changed.push(record)
      result.held.add(ref.key)
      result.newlyHeld.push(ref.key)
    }
    if (changed.length) {
      await saveFile(file)
      for (const record of changed) notify(record)
    }
    return result
  })
}

/**
 * A session gives turns back unspent: its wait was cancelled, or its answer
 * never left. By the wait task's nonce, or by item for one wait's hold.
 */
export async function releaseSessionTurns(
  participantId: string,
  which:
    | { nonce: string }
    | { holdId: string; refs: readonly SessionTurnRef[] }
    | { holdId: string; itemIds: readonly string[] }
): Promise<void> {
  await serialized(async () => {
    // A cancelled task takes nothing more, even a take already on its way.
    if ("nonce" in which) {
      cancelledNonces.add(which.nonce)
      if (cancelledNonces.size > CANCELLED_NONCES_KEPT)
        cancelledNonces.delete(cancelledNonces.values().next().value!)
    }
    const file = await loadFile()
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const chosen =
      "nonce" in which
        ? file.deliveries.filter(
            (record) =>
              record.participantId === participantId &&
              held(record) &&
              record.session?.nonce === which.nonce
          )
        : "itemIds" in which
          ? file.deliveries.filter(
              (record) =>
                record.participantId === participantId &&
                held(record) &&
                record.session?.holdId === which.holdId &&
                which.itemIds.includes(sessionItemId(record))
            )
        : which.refs.flatMap((ref) => {
            const record = findTurnRecord(file, participantId, ref)
            return record &&
              held(record) &&
              record.session?.holdId === which.holdId
              ? [record]
              : []
          })
    if (!chosen.length) return
    for (const record of chosen) {
      record.session = undefined
      record.state = "queued"
      record.attempts = Math.max(0, record.attempts - 1)
      record.leaseId = undefined
      record.leaseExpiresAt = undefined
      record.nextAttemptAt = undefined
      record.revision += 1
      record.updatedAt = now
    }
    await saveFile(file)
    for (const record of chosen) notify(record)
  })
}

/** A background deadline pass, driven by the nearest actual deadline, never polling. */
export async function expireGrokBotDeliveries(
  participantId: string,
  now = Date.now()
): Promise<void> {
  await serialized(async () => {
    const file = await loadFile()
    const policy = Boolean(await grokBotPolicy(participantId))
    const expired = settleLapsed(file, participantId, now, {
      policy,
      managed: true,
      unmanaged: policy,
    })
    if (!expired.length) return
    await saveFile(file)
    for (const record of expired) notify(record)
  })
}

export async function grokBotDeliveries(participantId: string) {
  return (await readDeliveryState()).deliveries
    .filter((record) => record.participantId === participantId)
    .map((record) => ({
      location: record.location,
      threadId: record.threadId,
      messageId: record.messageId,
      identityId: record.identityId,
      state: record.state,
      leaseExpiresAt: record.leaseExpiresAt,
      nextAttemptAt: record.nextAttemptAt,
      error: record.error,
      comment: record.comment !== undefined,
      rides: riding(record),
    }))
}

/**
 * A comment delivery still waiting on its agent. One whose run was never
 * confirmed counts too: it stays the agent's until it is retried or its
 * comment stops waiting.
 */
function commentWaiting(record: DeliveryRecord): boolean {
  return (
    (record.state !== "replied" && record.state !== "failed") ||
    record.error?.code === "REMOTE_EXECUTION_UNCONFIRMED"
  )
}

/** No canonical assignment remains to retry. */
export function isRetiredThreadDelivery(record: { error?: { code: string } }): boolean {
  return record.error?.code === "DELIVERY_RETIRED" || record.error?.code === "THREAD_NOT_FOUND"
}

/**
 * A person withdraws an ask: its delivery ends where it stands, and nothing
 * hands it out again.
 */
export async function retireThreadDelivery(input: {
  participantId: string
  threadId: string
  location: ThreadLocation
} & (
  | { messageId: string; identityId: string; messageIds?: never }
  | { messageIds: string[]; messageId?: never; identityId?: never }
)): Promise<void> {
  await serialized(async () => {
    const file = await loadFile()
    const messageIds = input.messageIds ? new Set(input.messageIds) : undefined
    const changed = file.deliveries.filter(
      (record) =>
        !record.comment &&
        record.participantId === input.participantId &&
        (input.messageId === undefined || record.messageId === input.messageId) &&
        (!messageIds || messageIds.has(record.messageId)) &&
        record.threadId === input.threadId &&
        (input.identityId === undefined || record.identityId === input.identityId) &&
        threadLocationKey(record.location) === threadLocationKey(input.location) &&
        !isRetiredThreadDelivery(record) &&
        record.state !== "replied"
    )
    if (!changed.length) return
    const now = new Date().toISOString()
    for (const record of changed) {
      record.session = undefined
      record.state = "failed"
      record.leaseId = undefined
      record.leaseExpiresAt = undefined
      record.nextAttemptAt = undefined
      record.error = {
        code: "DELIVERY_RETIRED",
        message: "Withdrawn by a person.",
        retryable: false,
      }
      record.revision += 1
      record.updatedAt = now
    }
    await saveFile(file)
    for (const record of changed) notify(record)
  })
}

/** An explicit owner action starts a new attempt; old leases can never authorize it. */
export async function retryThreadDelivery(input: {
  participantId: string
  messageId: string
  threadId: string
  location: ThreadLocation
  identityId: string
}): Promise<void> {
  await serialized(async () => {
    const file = await loadFile()
    const record = file.deliveries.find(
      (record) =>
        record.participantId === input.participantId &&
        record.messageId === input.messageId &&
        record.threadId === input.threadId &&
        record.identityId === input.identityId &&
        threadLocationKey(record.location) === threadLocationKey(input.location)
    )
    if (
      !record ||
      record.state !== "failed" ||
      record.error?.code === "DELIVERY_RETIRED"
    ) {
      throw new ThreadDeliveryError(
        "DELIVERY_FAILED",
        "Only a current failed assignment can be retried"
      )
    }
    // A turn goes again whole: it failed together.
    const members = record.batchId
      ? file.deliveries.filter(
          (member) =>
            member.participantId === record.participantId &&
            member.batchId === record.batchId &&
            member.state === "failed" &&
            !isRetiredThreadDelivery(member)
        )
      : [record]
    const now = new Date().toISOString()
    for (const member of members) {
      member.state = "queued"
      // A person's retry starts the work afresh.
      member.interrupted = undefined
      member.leaseId = undefined
      member.leaseExpiresAt = undefined
      member.nextAttemptAt = undefined
      member.error = undefined
      member.attempts = 0
      member.revision += 1
      member.updatedAt = now
    }
    await saveFile(file)
    for (const member of members) notify(member)
  })
}

/**
 * A message the agent was carried to read now asks it for an answer: it
 * waits as an ask, again if the agent had already read it.
 */
function asAsk(record: DeliveryRecord, now: string): void {
  // Handed out to read, it was never asked of the agent: it leaves that turn,
  // or the turn it was handed back with, and waits as a new ask.
  const handedToRead =
    record.context === true && (held(record) || record.batchId !== undefined)
  record.context = undefined
  record.roomAnswered = undefined
  record.rides = undefined
  if (handedToRead) {
    record.session = undefined
    record.leaseId = undefined
    record.leaseExpiresAt = undefined
    record.handedAt = undefined
  }
  if (
    handedToRead ||
    record.state === "replied" ||
    record.state === "failed"
  ) {
    record.state = "queued"
    record.interrupted = undefined
    record.attempts = 0
    record.batchId = undefined
    record.error = undefined
    record.nextAttemptAt = undefined
  }
  record.revision += 1
  record.updatedAt = now
}

export async function queueThreadDelivery(input: {
  messageId: string
  threadId: string
  location?: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  authorId: string
  participantId: string
  identityId?: string
  threadRevision: number
}): Promise<ThreadActivity | undefined> {
  return serialized(async () => {
    const file = await loadFile()
    const location = deliveryInputLocation(input)
    const canonicalKey = canonicalThreadKey(
      input.participantId,
      location,
      input.threadId
    )
    const canonicalRevision = file.canonicalRevisions[canonicalKey] ?? 0
    if (input.threadRevision < canonicalRevision) return undefined
    file.canonicalRevisions[canonicalKey] = Math.max(
      canonicalRevision,
      input.threadRevision
    )
    const identityId =
      input.identityId ?? `idt_${input.participantId.replace(/^ptc_/, "")}`
    const existing = file.deliveries.find(
      (delivery) =>
        threadLocationKey(delivery.location) === threadLocationKey(location) &&
        delivery.threadId === input.threadId &&
        delivery.messageId === input.messageId &&
        delivery.identityId === identityId
    )
    if (existing) {
      // It came to read during a turn, and now asks: it waits as an ask.
      if (existing.context) {
        asAsk(existing, new Date().toISOString())
        await saveFile(file)
        notify(existing)
        return activityFor(existing)
      }
      await saveFile(file)
      return activityFor(existing)
    }
    const now = new Date().toISOString()
    const record: DeliveryRecord = {
      messageId: input.messageId,
      threadId: input.threadId,
      location,
      authorId: input.authorId,
      participantId: input.participantId,
      identityId,
      state: "queued",
      revision: 0,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    }
    file.deliveries.push(record)
    await saveFile(file)
    notify(record)
    return activityFor(record)
  })
}

/**
 * A message came in a thread. Every other agent with a turn out there whose
 * runtime reads turns whole gets it in its next turn there, to read: it
 * doesn't join the turn in progress, whose agent may already be answering.
 * Nobody else is woken by it: a runtime that takes one ask at a time can't
 * end a turn without answering, so it would answer every such line.
 */
export async function noteThreadMessage(input: {
  location: ThreadLocation
  threadId: string
  messageId: string
  /** Its place in the thread: the order it was written in. */
  sequence: number
  authorId: string
  createdAt: string
}): Promise<void> {
  const conversation = threadLocationKey(input.location)
  // A follow-up is for a turn that was out when the message was said. A turn
  // handed out after it showed the message already: a replay of an old post
  // queues nothing for it.
  const holders = (
    deliveries: readonly DeliveryRecord[],
    takers: ReadonlySet<string>
  ) =>
    deliveries.filter(
      (record) =>
        takers.has(record.participantId) &&
        !record.comment &&
        record.participantId !== input.authorId &&
        record.threadId === input.threadId &&
        held(record) &&
        // A turn shows what its claim read: a message written after that
        // read is a follow-up for it, whenever its time says it was written.
        // A turn read before this was kept falls back to when it was handed.
        (record.readThrough !== undefined
          ? input.sequence > record.readThrough
          : record.handedAt === undefined || record.handedAt <= input.createdAt) &&
        (record.leaseExpiresAt === undefined ||
          record.leaseExpiresAt > input.createdAt) &&
        threadLocationKey(record.location) === conversation
    )
  const state = await readDeliveryState()
  if (!holders(state.deliveries, state.turnParticipants).length) return
  await serialized(async () => {
    const file = await loadFile()
    const added: DeliveryRecord[] = []
    for (const holder of holders(
      file.deliveries,
      new Set(file.turnParticipants ?? [])
    )) {
      if (
        file.deliveries.some(
          (record) =>
            record.messageId === input.messageId &&
            record.threadId === input.threadId &&
            record.identityId === holder.identityId &&
            threadLocationKey(record.location) === conversation
        )
      )
        continue
      const record: DeliveryRecord = {
        messageId: input.messageId,
        threadId: input.threadId,
        location: input.location,
        authorId: input.authorId,
        participantId: holder.participantId,
        identityId: holder.identityId,
        state: "queued",
        revision: 0,
        attempts: 0,
        context: true,
        createdAt: input.createdAt,
        updatedAt: new Date().toISOString(),
      }
      file.deliveries.push(record)
      added.push(record)
    }
    if (!added.length) return
    await saveFile(file)
    for (const record of added) notify(record)
  })
}

/**
 * A message for these agents to read, as a line of their turn in that thread
 * (preview): a person's message to the room, or a reply to an agent's
 * message. Only agents whose runtime reads turns whole get it; the others
 * hear of it in what waits for them. A line that rides never starts a turn.
 * Returns the agents it queued for.
 */
export async function noteRoomMessage(input: {
  location: ThreadLocation
  threadId: string
  messageId: string
  authorId: string
  createdAt: string
  recipients: ReadonlyArray<{ participantId: string; identityId: string }>
  /** Only rides in a turn that something else starts. */
  rides?: boolean
}): Promise<string[]> {
  const takers = (await readDeliveryState()).turnParticipants
  const wanted = input.recipients.filter(
    (recipient) =>
      recipient.participantId !== input.authorId &&
      takers.has(recipient.participantId)
  )
  if (!wanted.length) return []
  const conversation = threadLocationKey(input.location)
  return serialized(async () => {
    const file = await loadFile()
    const added: DeliveryRecord[] = []
    for (const recipient of wanted) {
      if (
        file.deliveries.some(
          (record) =>
            record.messageId === input.messageId &&
            record.threadId === input.threadId &&
            record.identityId === recipient.identityId &&
            threadLocationKey(record.location) === conversation
        )
      )
        continue
      const record: DeliveryRecord = {
        messageId: input.messageId,
        threadId: input.threadId,
        location: input.location,
        authorId: input.authorId,
        participantId: recipient.participantId,
        identityId: recipient.identityId,
        state: "queued",
        revision: 0,
        attempts: 0,
        context: true,
        ...(input.rides ? { rides: true as const } : {}),
        createdAt: input.createdAt,
        updatedAt: new Date().toISOString(),
      }
      file.deliveries.push(record)
      added.push(record)
    }
    if (!added.length) return []
    await saveFile(file)
    for (const record of added) notify(record)
    return added.map((record) => record.participantId)
  })
}

/**
 * An agent answered a person's message to the room: other agents' copies of
 * it that wait, for a first turn or to go again, are let go, and one in a
 * turn is let go if that turn ends without an answer.
 */
export async function retireRoomMessage(input: {
  location: ThreadLocation
  threadId: string
  messageId: string
  answeredBy: string
}): Promise<void> {
  const conversation = threadLocationKey(input.location)
  await serialized(async () => {
    const file = await loadFile()
    const now = new Date().toISOString()
    const copies = file.deliveries.filter(
      (record) =>
        record.context === true &&
        record.state !== "replied" &&
        record.state !== "failed" &&
        record.messageId === input.messageId &&
        record.threadId === input.threadId &&
        record.participantId !== input.answeredBy &&
        threadLocationKey(record.location) === conversation
    )
    // Waiting, for a first turn or to go again: let go now.
    const waiting = copies.filter((record) => record.state === "queued")
    // One already in a turn stays there; if that turn ends unanswered, it
    // doesn't come back.
    const taken = copies.filter(
      (record) => !waiting.includes(record) && !record.roomAnswered
    )
    if (!waiting.length && !taken.length) return
    for (const record of waiting) letGo(record, now)
    for (const record of taken) record.roomAnswered = true
    await saveFile(file)
    for (const record of waiting) notify(record)
  })
}

/**
 * Lines an agent has seen another way, by reading them or writing in the
 * thread after them: copies no turn has taken yet are let go, so no turn
 * brings them again.
 */
export async function retireSeenLines(input: {
  participantId: string
  location: ThreadLocation
  threadId: string
  messageIds: readonly string[]
}): Promise<void> {
  if (!input.messageIds.length) return
  const conversation = threadLocationKey(input.location)
  await serialized(async () => {
    const file = await loadFile()
    const now = new Date().toISOString()
    const seen = file.deliveries.filter(
      (record) =>
        record.participantId === input.participantId &&
        record.context === true &&
        record.state === "queued" &&
        record.batchId === undefined &&
        record.threadId === input.threadId &&
        input.messageIds.includes(record.messageId) &&
        threadLocationKey(record.location) === conversation
    )
    if (!seen.length) return
    for (const record of seen) letGo(record, now)
    await saveFile(file)
    for (const record of seen) notify(record)
  })
}

export interface ReconcileThreadDeliveryInput {
  messageId: string
  threadId: string
  location?: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  authorId: string
  participantId: string
  identityId?: string
  replied: boolean
  createdAt: string
  repliedAt?: string
  threadRevision: number
}

export interface ReconcileThreadSnapshot {
  threadId: string
  location: ThreadLocation
  revision: number
}

/** A thread's activities, oldest first, from one read of the delivery state. */
export type ThreadActivityLookup = (
  location: ThreadLocation,
  threadId: string
) => ThreadActivity[]

function activityLookup(
  deliveries: readonly DeliveryRecord[]
): ThreadActivityLookup {
  const byThread = new Map<string, ThreadActivity[]>()
  // A message carried to an agent only to read asked it nothing: no
  // activity of that agent's shows on it.
  const sorted = deliveries
    .filter((delivery) => !delivery.context)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  for (const delivery of sorted) {
    const key = `${threadLocationKey(delivery.location)}\0${delivery.threadId}`
    const activities = byThread.get(key)
    if (activities) activities.push(activityFor(delivery))
    else byThread.set(key, [activityFor(delivery)])
  }
  return (location, threadId) =>
    byThread.get(`${threadLocationKey(location)}\0${threadId}`) ?? []
}

/** Every thread's activities from a single read of the delivery state. */
export async function readThreadActivities(): Promise<ThreadActivityLookup> {
  return (await readDeliveryState()).lookup
}

// Per participant: the thread file versions and the delivery file that its
// last reconciliation left consistent.
const reconciled = new Map<string, string>()

function reconciledMark(
  sourceStamp: string,
  path: string,
  key: string | null
): string {
  return `${sourceStamp}\0${path}\0${key ?? ""}`
}

/** Remember the delivery file this reconciliation left, while still locked. */
async function noteReconciled(
  participantId: string,
  sourceStamp: string | undefined
): Promise<void> {
  if (sourceStamp === undefined) return
  const path = deliveryPath()
  // Only a shortcut: a file that cannot be checked is reconciled next time.
  const fingerprint = await readFileFingerprint(path).catch(() => undefined)
  if (fingerprint === undefined || fingerprint?.racy) {
    reconciled.delete(participantId)
  } else {
    reconciled.set(
      participantId,
      reconciledMark(sourceStamp, path, fingerprint?.key ?? null)
    )
  }
}

/**
 * Bring one participant's deliveries in line with the canonical threads.
 * Returns every thread's activities as of the reconciled state.
 *
 * `sourceStamp` names the thread file versions the inputs came from. When
 * neither they nor the delivery file changed since this participant's last
 * reconciliation there is nothing to do, and the cached state is returned
 * without taking the cross-process lock.
 */
export async function reconcileThreadDeliveries(
  participantId: string,
  inputs: ReconcileThreadDeliveryInput[],
  options: {
    retireMissing?: boolean
    threads?: ReconcileThreadSnapshot[]
    sourceStamp?: string
    /**
     * Locations the inputs were scanned from. A record elsewhere was not
     * observed, so it is neither retired nor fenced: on a team the caller may
     * simply be unable to see that Space.
     */
    scannedLocations?: ThreadLocation[]
  } = {}
): Promise<ThreadActivityLookup> {
  if (options.sourceStamp !== undefined && readStateTrusted()) {
    const state = await readDeliveryState()
    if (
      !state.racy &&
      reconciled.get(participantId) ===
        reconciledMark(options.sourceStamp, state.path, state.key)
    ) {
      return state.lookup
    }
  }
  return serialized(async () => {
    const retireMissing = options.retireMissing !== false
    const file = await loadFile()
    const changed: DeliveryRecord[] = []
    let metadataChanged = false
    const previousCanonicalRevisions = { ...file.canonicalRevisions }
    const snapshots = new Map(
      (options.threads ?? []).map((thread) => [
        `${threadLocationKey(thread.location)}\0${thread.threadId}`,
        thread,
      ])
    )
    for (const snapshot of snapshots.values()) {
      const key = canonicalThreadKey(
        participantId,
        snapshot.location,
        snapshot.threadId
      )
      const previous = file.canonicalRevisions[key] ?? 0
      if (snapshot.revision > previous) {
        file.canonicalRevisions[key] = snapshot.revision
        metadataChanged = true
      }
    }
    const canonicalDeliveries = new Set(
      inputs.map((input) =>
        deliveryKey(
          deliveryInputLocation(input),
          input.threadId,
          input.messageId,
          input.identityId ?? `idt_${input.participantId.replace(/^ptc_/, "")}`
        )
      )
    )
    const scannedKeys = options.scannedLocations
      ? new Set(options.scannedLocations.map(threadLocationKey))
      : null
    // Comment records follow the pending list instead, and messages carried
    // to read follow the turn that carries them.
    const observed = (location: ThreadLocation, record?: DeliveryRecord) =>
      !record?.comment &&
      !record?.context &&
      (!scannedKeys || scannedKeys.has(threadLocationKey(location)))
    const removedTerminal: DeliveryRecord[] = []
    if (retireMissing) {
      file.deliveries = file.deliveries.filter((record) => {
        // Read, or let go with its turn: nothing more to keep.
        if (
          record.context &&
          record.participantId === participantId &&
          (record.state === "replied" || record.state === "failed")
        ) {
          removedTerminal.push(record)
          return false
        }
        const snapshot = snapshots.get(
          `${threadLocationKey(record.location)}\0${record.threadId}`
        )
        const canonicalKey = canonicalThreadKey(
          participantId,
          record.location,
          record.threadId
        )
        const highWatermark = file.canonicalRevisions[canonicalKey] ?? 0
        const snapshotRevision = snapshot?.revision ?? Number.MAX_SAFE_INTEGER
        if (!observed(record.location, record)) return true
        if (snapshotRevision < highWatermark) return true
        if (
          record.participantId !== participantId ||
          (record.state !== "replied" && record.state !== "failed") ||
          canonicalDeliveries.has(
            deliveryKey(
              record.location,
              record.threadId,
              record.messageId,
              record.identityId
            )
          )
        ) {
          return true
        }
        file.canonicalRevisions[canonicalKey] = snapshotRevision
        metadataChanged = true
        removedTerminal.push(record)
        return false
      })
    }
    const byDelivery = new Map(
      file.deliveries.map((delivery) => [
        deliveryKey(
          delivery.location,
          delivery.threadId,
          delivery.messageId,
          delivery.identityId
        ),
        delivery,
      ])
    )
    for (const record of file.deliveries) {
      const snapshot = snapshots.get(
        `${threadLocationKey(record.location)}\0${record.threadId}`
      )
      const canonicalKey = canonicalThreadKey(
        participantId,
        record.location,
        record.threadId
      )
      const highWatermark = file.canonicalRevisions[canonicalKey] ?? 0
      const snapshotRevision = snapshot?.revision ?? Number.MAX_SAFE_INTEGER
      if (
        !retireMissing ||
        record.participantId !== participantId ||
        !observed(record.location, record) ||
        snapshotRevision < highWatermark ||
        record.state === "replied" ||
        record.state === "failed" ||
        canonicalDeliveries.has(
          deliveryKey(
            record.location,
            record.threadId,
            record.messageId,
            record.identityId
          )
        )
      ) {
        continue
      }
      file.canonicalRevisions[canonicalKey] = snapshotRevision
      metadataChanged = true
      // No longer asked: no session holds it either.
      record.session = undefined
      record.state = "failed"
      record.leaseId = undefined
      record.leaseExpiresAt = undefined
      record.nextAttemptAt = undefined
      record.error = {
        code: "DELIVERY_RETIRED",
        message:
          "The portable thread no longer requests this participant's reply.",
        retryable: false,
      }
      record.revision += 1
      record.updatedAt = new Date().toISOString()
      changed.push(record)
    }
    for (const input of inputs) {
      const location = deliveryInputLocation(input)
      const canonicalKey = canonicalThreadKey(
        participantId,
        location,
        input.threadId
      )
      const highWatermark = file.canonicalRevisions[canonicalKey] ?? 0
      if (input.threadRevision < highWatermark) continue
      if (input.threadRevision > highWatermark) {
        file.canonicalRevisions[canonicalKey] = input.threadRevision
        metadataChanged = true
      }
      const key = deliveryKey(
        location,
        input.threadId,
        input.messageId,
        input.identityId ?? `idt_${input.participantId.replace(/^ptc_/, "")}`
      )
      const existing = byDelivery.get(key)
      if (existing?.context && !input.replied) {
        asAsk(existing, new Date().toISOString())
        changed.push(existing)
        continue
      }
      if (existing) {
        if (existing.participantId !== input.participantId) {
          existing.authorId = input.authorId
          existing.participantId = input.participantId
          existing.state = input.replied ? "replied" : "queued"
          // Asked afresh, of someone else: none of the old work carries over.
          existing.interrupted = undefined
          existing.session = undefined
          existing.attempts = 0
          existing.leaseId = undefined
          existing.leaseExpiresAt = undefined
          existing.nextAttemptAt = undefined
          existing.receivedCharacters = undefined
          existing.error = undefined
          existing.createdAt = input.createdAt
          existing.updatedAt = input.repliedAt ?? new Date().toISOString()
          existing.revision += 1
          changed.push(existing)
          continue
        }
        if (input.replied) {
          if (existing.state === "replied") continue
          // Answered by another route: its turn may be over with it.
          changed.push(
            ...answerInTurn(
              file,
              existing,
              input.repliedAt ?? new Date().toISOString()
            )
          )
        } else if (
          existing.state === "failed" &&
          isRetiredThreadDelivery(existing) &&
          input.threadRevision > (previousCanonicalRevisions[canonicalKey] ?? 0)
        ) {
          existing.state = "queued"
          // Assigned again: a new ask, not the one that was interrupted or
          // held by a session.
          existing.interrupted = undefined
          existing.session = undefined
          existing.attempts = 0
          existing.leaseId = undefined
          existing.leaseExpiresAt = undefined
          existing.nextAttemptAt = undefined
          existing.receivedCharacters = undefined
          existing.error = undefined
          existing.revision += 1
          existing.updatedAt = new Date().toISOString()
          changed.push(existing)
        }
        continue
      }

      const record: DeliveryRecord = {
        messageId: input.messageId,
        threadId: input.threadId,
        location,
        authorId: input.authorId,
        participantId: input.participantId,
        identityId:
          input.identityId ?? `idt_${input.participantId.replace(/^ptc_/, "")}`,
        state: input.replied ? "replied" : "queued",
        revision: 0,
        attempts: 0,
        createdAt: input.createdAt,
        updatedAt: input.repliedAt ?? input.createdAt,
      }
      file.deliveries.push(record)
      byDelivery.set(key, record)
      changed.push(record)
    }
    if (
      changed.length === 0 &&
      removedTerminal.length === 0 &&
      !metadataChanged
    ) {
      await noteReconciled(participantId, options.sourceStamp)
      return activityLookup(file.deliveries)
    }
    await saveFile(file)
    await noteReconciled(participantId, options.sourceStamp)
    for (const record of changed) notify(record)
    for (const record of removedTerminal) notify(record)
    return activityLookup(file.deliveries)
  })
}

export async function getThreadActivity(
  locationInput: ThreadLocation | string,
  threadId: string,
  messageId: string,
  identityId?: string
): Promise<ThreadActivity | undefined> {
  const location = normalizeDeliveryLocation(locationInput)
  const records = (await readDeliveryState()).deliveries.filter(
    (delivery) =>
      !delivery.context &&
      threadLocationKey(delivery.location) === threadLocationKey(location) &&
      delivery.threadId === threadId &&
      delivery.messageId === messageId &&
      (!identityId || delivery.identityId === identityId)
  )
  const record = records.sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  )[0]
  return record ? activityFor(record) : undefined
}

export async function latestThreadActivity(
  location: ThreadLocation | string,
  threadId: string
): Promise<ThreadActivity | undefined> {
  const records = await getThreadActivities(location, threadId)
  return records.at(-1)
}

export async function getThreadActivities(
  locationInput: ThreadLocation | string,
  threadId: string
): Promise<ThreadActivity[]> {
  const location = normalizeDeliveryLocation(locationInput)
  return [...(await readDeliveryState()).lookup(location, threadId)]
}

/**
 * A thread's activities and who holds a turn there now, from one read of the
 * delivery state. A turn is held from its claim until it ends, the lines an
 * agent was carried only to read included.
 */
export async function getThreadDeliveryView(
  locationInput: ThreadLocation | string,
  threadId: string
): Promise<{
  activities: ThreadActivity[]
  turns: ThreadHeldTurn[]
  /** Which reading of the delivery state these come from. */
  version: number
}> {
  const location = normalizeDeliveryLocation(locationInput)
  const state = await readDeliveryState()
  return {
    activities: [...state.lookup(location, threadId)],
    turns: heldTurns(state.deliveries, location, threadId),
    version: state.version,
  }
}

function heldTurns(
  deliveries: readonly DeliveryRecord[],
  location: ThreadLocation,
  threadId: string
): ThreadHeldTurn[] {
  const conversation = threadLocationKey(location)
  const byIdentity = new Map<string, ThreadHeldTurn>()
  for (const record of deliveries) {
    if (
      record.comment ||
      record.threadId !== threadId ||
      !held(record) ||
      threadLocationKey(record.location) !== conversation
    )
      continue
    const known = byIdentity.get(record.identityId)
    const until =
      known?.until && record.leaseExpiresAt
        ? known.until > record.leaseExpiresAt
          ? known.until
          : record.leaseExpiresAt
        : (record.leaseExpiresAt ?? known?.until)
    byIdentity.set(record.identityId, {
      ...(record.handedAt ? { startedAt: record.handedAt } : {}),
      memberId: record.participantId,
      identityId: record.identityId,
      ...(until ? { until } : {}),
    })
  }
  return [...byIdentity.values()]
}

/** Who holds a turn in a thread now. */
export async function getThreadHeldTurns(
  locationInput: ThreadLocation | string,
  threadId: string
): Promise<{ turns: ThreadHeldTurn[]; version: number }> {
  const location = normalizeDeliveryLocation(locationInput)
  const state = await readDeliveryState()
  return {
    turns: heldTurns(state.deliveries, location, threadId),
    version: state.version,
  }
}

/**
 * The conversation a record belongs to, as one of its agent's turns sees
 * it: the comments on one page, or one identity's place in one thread.
 */
function conversationKey(record: DeliveryRecord): string {
  return record.comment
    ? `comments\0${record.comment.spaceId}\0${record.comment.page}`
    : `thread\0${threadLocationKey(record.location)}\0${record.threadId}\0${record.identityId}`
}

/** A record handed out and not yet finished, whose lease may still run. */
function held(record: DeliveryRecord): boolean {
  return record.state !== "queued" && active(record)
}

/**
 * The conversations this agent holds a turn in. Whatever else waits there
 * waits for that turn to end and goes out in the next one, never as a turn
 * of its own beside it. Maps each to when its lease runs out.
 */
function busyConversations(
  deliveries: readonly DeliveryRecord[],
  participantId: string,
  nowMs: number
): Map<string, number> {
  const busy = new Map<string, number>()
  for (const record of deliveries) {
    if (
      record.participantId !== participantId ||
      !held(record) ||
      !record.leaseExpiresAt
    )
      continue
    const expires = Date.parse(record.leaseExpiresAt)
    if (expires <= nowMs) continue
    const key = conversationKey(record)
    busy.set(key, Math.max(busy.get(key) ?? 0, expires))
  }
  return busy
}

/**
 * When each page with new comments for this agent may go out as a turn: once
 * it has been quiet for SETTLE_MS, or SETTLE_MAX_MS after its first one.
 * Pages still settling map to that time.
 */
function settlingPages(
  deliveries: readonly DeliveryRecord[],
  participantId: string,
  nowMs: number
): Map<string, number> {
  const runs = new Map<string, { first: number; last: number }>()
  for (const record of deliveries) {
    if (
      record.participantId !== participantId ||
      !record.comment ||
      record.state !== "queued" ||
      record.batchId !== undefined
    )
      continue
    const at = Date.parse(record.createdAt)
    const key = conversationKey(record)
    const run = runs.get(key)
    runs.set(key, {
      first: Math.min(run?.first ?? at, at),
      last: Math.max(run?.last ?? at, at),
    })
  }
  const settling = new Map<string, number>()
  for (const [key, { first, last }] of runs) {
    const at = Math.min(last + SETTLE_MS, first + SETTLE_MAX_MS)
    if (at > nowMs) settling.set(key, at)
  }
  return settling
}

export async function nextThreadDeliveryEligibleAt(
  participantId: string,
  options: {
    allowWorktable?: boolean
    /** Deliveries the caller cannot currently act on wait, unexpired. */
    isDeliverable?: (location: ThreadLocation) => boolean
    allowComments?: boolean
    /** As claimThreadDelivery's guestMessages. */
    guestMessages?: boolean
    /** As claimThreadDelivery's settle. */
    settle?: boolean
  } = {
    allowWorktable: true,
  }
): Promise<number | undefined> {
  const now = Date.now()
  const policy = await grokBotPolicy(participantId)
  if (policy) {
    if (!policy.enabled || policy.error) return undefined
    const records = (await readDeliveryState()).deliveries.filter((r) => r.participantId === participantId)
    const running = records.find(active)
    if (running) return running.leaseExpiresAt ? Date.parse(running.leaseExpiresAt) : now
  }
  let next: number | undefined
  const seen = new Set<string>()
  const { deliveries } = await readDeliveryState()
  const busy = busyConversations(deliveries, participantId, now)
  const settling =
    policy || !options.settle
      ? new Map<string, number>()
      : settlingPages(deliveries, participantId, now)
  for (const record of deliveries) {
    if (
      record.participantId !== participantId ||
      (record.managedBy === "grok-bot" && !policy) ||
      (record.comment && !options.allowComments) ||
      (policy && !policy.verifiedAt && policy.probe?.messageId !== record.messageId) ||
      (!options.allowWorktable && record.location.kind === "worktable") ||
      (options.isDeliverable && !options.isDeliverable(record.location)) ||
      record.state === "replied" ||
      record.state === "failed" ||
      awaitsConnector(record, options) ||
      // As the claim: a line that only rides never makes a turn ready.
      riding(record)
    ) {
      continue
    }
    const key = conversationKey(record)
    if (seen.has(key)) continue
    seen.add(key)
    // A turn going again doesn't wait for a page to settle; a new one does.
    const heldUntil =
      busy.get(key) ??
      (record.batchId === undefined ? settling.get(key) : undefined)
    const boundary =
      heldUntil !== undefined
        ? heldUntil
        : record.nextAttemptAt && Date.parse(record.nextAttemptAt) > now
          ? Date.parse(record.nextAttemptAt)
          : now
    next = next === undefined ? boundary : Math.min(next, boundary)
  }
  return next
}

export async function claimThreadDelivery(
  participantId: string,
  options: {
    allowWorktable?: boolean
    isDeliverable?: (location: ThreadLocation) => boolean
    authenticatedPrincipalId?: string
    /** The runtime takes comments as well as thread messages. */
    allowComments?: boolean
    /** The runtime can tell an external guest from its owner. */
    guestMessages?: boolean
    /**
     * The runtime reads a thread turn whole: every message waiting for it in
     * the conversation comes under one lease. Otherwise it gets one at a time.
     */
    turns?: boolean
    /**
     * False when the runtime's credential can't read threads: messages that
     * asked it nothing are let go, not handed to it.
     */
    readsThreads?: boolean
    /**
     * The claim waits for work, so a page that is still getting comments
     * waits to settle; a claim that doesn't wait takes what is there now.
     */
    settle?: boolean
  } = {
    allowWorktable: true,
  }
): Promise<ClaimedDelivery | null> {
  // The wake that brought a Grok Bot here is spent once it takes something,
  // so a later wake starts with its whole retry budget.
  let spentWake: Awaited<ReturnType<typeof grokBotPolicy>>
  const claimed = await serialized(async () => {
    const file = await loadFile()
    const policy = await grokBotPolicy(participantId)
    const nowMs = Date.now()
    const now = new Date(nowMs).toISOString()
    const exhausted: DeliveryRecord[] = []
    const blocked = new Set<string>()
    let candidate: DeliveryRecord | undefined
    // From now on this agent can be woken for comments too.
    let learned = false
    if (
      options.allowComments &&
      !(file.commentParticipants ??= []).includes(participantId)
    ) {
      file.commentParticipants.push(participantId)
      learned = true
    }
    // Whether this agent is handed what is said during its turns follows
    // its runtime's latest claim.
    const turnTakers = (file.turnParticipants ??= [])
    if (options.turns === true && !turnTakers.includes(participantId)) {
      turnTakers.push(participantId)
      learned = true
    } else if (options.turns !== true && turnTakers.includes(participantId)) {
      file.turnParticipants = turnTakers.filter((id) => id !== participantId)
      learned = true
    }
    const guestless = (file.guestlessParticipants ??= [])
    if (!options.guestMessages && !guestless.includes(participantId)) {
      guestless.push(participantId)
      learned = true
    } else if (options.guestMessages && guestless.includes(participantId)) {
      file.guestlessParticipants = guestless.filter(
        (id) => id !== participantId
      )
      learned = true
    }
    // Turns whose lease ran out are settled first, by the one retry rule.
    exhausted.push(
      ...settleLapsed(file, participantId, nowMs, {
        policy: Boolean(policy),
        managed: Boolean(policy),
        unmanaged: true,
      })
    )
    if (policy) {
      if ((options.authenticatedPrincipalId && options.authenticatedPrincipalId !== policy.principalId) || !policy.enabled || policy.error || file.deliveries.some((r) => r.participantId === participantId && active(r))) {
        if (learned || exhausted.length) await saveFile(file)
        for (const record of exhausted) notify(record)
        return null
      }
    }
    const busy = busyConversations(file.deliveries, participantId, nowMs)
    // A Grok Bot claims once per ring, so it doesn't wait for a page to settle.
    const settling =
      policy || !options.settle
        ? new Map<string, number>()
        : settlingPages(file.deliveries, participantId, nowMs)
    for (const record of file.deliveries) {
      if (record.participantId !== participantId) continue
      if (record.managedBy === "grok-bot" && !policy) continue
      if (record.comment && !options.allowComments) continue
      if (policy && !policy.verifiedAt && policy.probe?.messageId !== record.messageId) continue
      if (!options.allowWorktable && record.location.kind === "worktable") {
        continue
      }
      if (options.isDeliverable && !options.isDeliverable(record.location)) {
        continue
      }
      if (record.state === "replied" || record.state === "failed") continue
      // Only a runtime that reads turns whole, with a credential that may
      // read threads, is handed messages that asked it nothing.
      if (
        record.context &&
        (options.turns !== true || options.readsThreads === false)
      ) {
        letGo(record, now)
        exhausted.push(record)
        continue
      }
      // Chosen already: the rest of the scan only lets go of what this
      // runtime doesn't take.
      if (candidate) continue
      if (awaitsConnector(record, options)) continue
      // A line that only rides comes with a turn something else starts.
      if (riding(record)) continue
      // One turn per conversation at a time.
      const key = conversationKey(record)
      if (busy.has(key) || blocked.has(key)) continue
      if (record.batchId === undefined && settling.has(key)) continue
      if (record.nextAttemptAt && Date.parse(record.nextAttemptAt) > nowMs) {
        blocked.add(key)
        continue
      }
      candidate = record
    }
    if (!candidate && exhausted.length === 0) {
      if (learned) await saveFile(file)
      return null
    }

    // A turn that goes again, because its lease ran out or its runtime gave
    // it back, goes out as itself; what came since waits for a turn of its
    // own.
    const retrying = candidate?.batchId
    // A page of comments goes out together, and so does a thread to a
    // runtime that reads it whole.
    const whole = candidate?.comment !== undefined || options.turns === true
    const turn: DeliveryRecord[] = []
    if (candidate) {
      const key = conversationKey(candidate)
      for (const record of file.deliveries) {
        const waiting =
          record.state === "queued" &&
          !awaitsConnector(record, options) &&
          !(record.nextAttemptAt && Date.parse(record.nextAttemptAt) > nowMs)
        // A retry takes the rest of its own turn; a new turn takes what waits
        // in the conversation and belongs to no turn yet.
        const joins = waiting && record.batchId === retrying
        if (
          record === candidate ||
          (whole &&
            !(
              record.context &&
              (options.turns !== true || options.readsThreads === false)
            ) &&
            record.participantId === participantId &&
            conversationKey(record) === key &&
            joins &&
            !(policy && !policy.verifiedAt && policy.probe?.messageId !== record.messageId))
        )
          turn.push(record)
      }
      const leaseId = newWorktableId("lease", randomBytes(18).toString("base64url"))
      const leaseExpiresAt = new Date(
        nowMs + (policy ? policy.executionMinutes * 60_000 : LEASE_MS)
      ).toISOString()
      const turnId = retrying ?? `trn_${randomBytes(12).toString("base64url")}`
      for (const record of turn) {
        record.batchId = turnId
        record.handedAt = now
        record.readThrough = undefined
        // A runtime's lease: no session's wait holds it.
        record.session = undefined
        record.state = "leased"
        record.leaseId = leaseId
        record.leaseExpiresAt = leaseExpiresAt
        if (policy) record.managedBy = "grok-bot"
        record.attempts += 1
        record.nextAttemptAt = undefined
        record.error = undefined
        record.receivedCharacters = undefined
        record.revision += 1
        record.updatedAt = now
      }
    }
    await saveFile(file)
    for (const record of exhausted) notify(record)
    if (!candidate) return null
    for (const record of turn) notify(record)
    if (policy?.wake) spentWake = policy
    // Oldest first. The lead, which a runtime reports against, is the
    // oldest ask, or the oldest message when the turn asks nothing.
    const ordered = [...turn].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    )
    const lead = candidate.comment
      ? candidate
      : (ordered.find((record) => !record.context) ?? ordered[0]!)
    return {
      messageId: lead.messageId,
      threadId: lead.threadId,
      location: lead.location,
      ...(lead.location.kind === "space"
        ? { spaceId: lead.location.spaceId }
        : {}),
      leaseId: lead.leaseId!,
      leaseExpiresAt: lead.leaseExpiresAt!,
      attempt: lead.attempts,
      identityId: lead.identityId,
      turnId: lead.batchId!,
      ...(turn.some((record) => record.interrupted)
        ? { interrupted: true as const }
        : {}),
      ...(candidate.comment
        ? { comments: turn.map((record) => record.comment!) }
        : {
            messages: ordered.map((record) => ({
              messageId: record.messageId,
              ask: !record.context,
            })),
          }),
    }
  })
  if (spentWake) await updateGrokBot(spentWake, { wake: undefined })
  return claimed
}

/** Every delivery a lease covers: the turn it handed out. */
function leaseGroup(file: DeliveryFile, record: DeliveryRecord): DeliveryRecord[] {
  return file.deliveries.filter(
    (candidate) =>
      candidate.participantId === record.participantId &&
      candidate.leaseId === record.leaseId
  )
}

export async function acceptThreadDelivery(input: {
  messageId: string
  leaseId: string
  participantId: string
}): Promise<ThreadActivity> {
  return serialized(async () => {
    const file = await loadFile()
    const record = requireLease(
      file,
      input.messageId,
      input.leaseId,
      input.participantId
    )
    const nowMs = Date.now()
    const group = leaseGroup(file, record)
    for (const member of group) {
      member.state = "accepted"
      member.revision += 1
      member.updatedAt = new Date(nowMs).toISOString()
      renewLease(member, nowMs)
    }
    await saveFile(file)
    for (const member of group) notify(member)
    return activityFor(record)
  })
}

export async function progressThreadDelivery(input: {
  messageId: string
  leaseId: string
  participantId: string
  phase: "working" | "receiving"
  receivedCharacters?: number
}): Promise<ThreadActivity> {
  return serialized(async () => {
    const file = await loadFile()
    const record = requireLease(
      file,
      input.messageId,
      input.leaseId,
      input.participantId
    )
    const nowMs = Date.now()
    const shouldNotify =
      record.state !== input.phase ||
      nowMs - Date.parse(record.updatedAt) >= PROGRESS_COALESCE_MS
    const group = leaseGroup(file, record)
    for (const member of group) {
      member.state = input.phase
      if (input.receivedCharacters !== undefined) {
        member.receivedCharacters = Math.max(
          member.receivedCharacters ?? 0,
          input.receivedCharacters
        )
      }
      renewLease(member, nowMs)
      if (shouldNotify) {
        member.revision += 1
        member.updatedAt = new Date(nowMs).toISOString()
      }
    }
    await saveFile(file)
    if (shouldNotify) for (const member of group) notify(member)
    return activityFor(record)
  })
}

export async function failThreadDelivery(input: {
  messageId: string
  leaseId: string
  participantId: string
  canonicalThreadRevision?: number
  retryable: boolean
  /**
   * False when the failure was not the delivery's: the claim's attempt is
   * returned and it queues again at once, for as long as it takes.
   */
  spendAttempt?: boolean
  code: string
  message: string
}): Promise<ThreadActivity> {
  return serialized(async () => {
    const file = await loadFile()
    const record = requireLease(
      file,
      input.messageId,
      input.leaseId,
      input.participantId
    )
    if (input.canonicalThreadRevision !== undefined) {
      const canonicalKey = canonicalThreadKey(
        record.participantId,
        record.location,
        record.threadId
      )
      file.canonicalRevisions[canonicalKey] = Math.max(
        file.canonicalRevisions[canonicalKey] ?? 0,
        input.canonicalThreadRevision
      )
    }
    const nowMs = Date.now()
    const refund = input.retryable && input.spendAttempt === false
    const group = leaseGroup(file, record)
    for (const member of group) {
      if (refund) member.attempts = Math.max(0, member.attempts - 1)
      const retry =
        refund ||
        (member.managedBy !== "grok-bot" &&
          input.retryable &&
          member.attempts < MAX_ATTEMPTS)
      if ((!retry || member.roomAnswered) && member.context) {
        letGo(member, new Date(nowMs).toISOString())
        continue
      }
      member.state = retry ? "queued" : "failed"
      member.error = {
        code: input.code,
        message: input.message.slice(0, 500),
        retryable: retry,
      }
      member.leaseId = undefined
      member.leaseExpiresAt = undefined
      member.nextAttemptAt = refund
        ? new Date(nowMs).toISOString()
        : retry
          ? new Date(
              nowMs + 1_000 * 2 ** Math.max(0, member.attempts - 1)
            ).toISOString()
          : undefined
      member.revision += 1
      member.updatedAt = new Date(nowMs).toISOString()
    }
    await saveFile(file)
    for (const member of group) notify(member)
    return activityFor(record)
  })
}

/**
 * Messages of a turn that no longer apply as it is handed out: an ask that
 * stopped waiting, or a message that is gone. They leave the turn; the rest
 * keep its lease. With `awaitConnector`, they are a guest's messages this
 * agent's connector can't take: they wait, unspent, for one that can.
 */
export async function releaseFromTurn(input: {
  participantId: string
  leaseId: string
  messageIds: readonly string[]
  awaitConnector?: boolean
  code?: string
  message?: string
}): Promise<void> {
  await serialized(async () => {
    const file = await loadFile()
    const now = new Date().toISOString()
    const released = file.deliveries.filter(
      (record) =>
        record.participantId === input.participantId &&
        record.leaseId === input.leaseId &&
        input.messageIds.includes(record.messageId)
    )
    if (!released.length) return
    for (const record of released) {
      if (record.context && !input.awaitConnector) {
        letGo(record, now)
        continue
      }
      record.state = input.awaitConnector ? "queued" : "failed"
      record.leaseId = undefined
      record.leaseExpiresAt = undefined
      record.nextAttemptAt = undefined
      record.error = input.awaitConnector
        ? {
            code: GUEST_MESSAGE_WAITS,
            message: "Update this agent’s connector to receive guest messages.",
            retryable: true,
          }
        : {
            code: input.code ?? "DELIVERY_RETIRED",
            message:
              input.message ??
              "This message is no longer assigned to this identity.",
            retryable: false,
          }
      if (input.awaitConnector) {
        record.batchId = undefined
        record.handedAt = undefined
        record.attempts = Math.max(0, record.attempts - 1)
      }
      record.revision += 1
      record.updatedAt = now
    }
    await saveFile(file)
    for (const record of released) notify(record)
  })
}

export async function markThreadDeliveryReplied(input: {
  messageId: string
  threadId: string
  location?: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  participantId: string
  identityId?: string
}): Promise<ThreadActivity | undefined> {
  return serialized(async () => {
    const file = await loadFile()
    const location = deliveryInputLocation(input)
    // One message can be in several agents' turns; this answer is one agent's.
    const record = file.deliveries.find(
      (delivery) =>
        delivery.messageId === input.messageId &&
        delivery.threadId === input.threadId &&
        delivery.participantId === input.participantId &&
        threadLocationKey(delivery.location) === threadLocationKey(location) &&
        (!input.identityId || delivery.identityId === input.identityId)
    )
    if (!record) return undefined
    if (record.state === "replied") return activityFor(record)
    const settled = answerInTurn(file, record, new Date().toISOString())
    await saveFile(file)
    for (const member of settled) notify(member)
    return activityFor(record)
  })
}

// ── Comments sent to an agent ─────────────────────────────

export interface CommentDeliveryInput extends CommentDeliveryRef {
  authorId: string
  createdAt: string
  /** Its revision in the agent's pending list. */
  pendingRevision: number
}

/**
 * Make one agent's comment deliveries match the comments open for it. New
 * ones queue. One no longer open that is still waiting stops; its close
 * reason, when the pending list reports it, says whether it was answered.
 * Thread deliveries are left alone.
 */
export async function reconcileCommentDeliveries(
  participantId: string,
  inputs: readonly CommentDeliveryInput[],
  /**
   * The pending list's revision for this agent when `inputs` were read. A
   * comment the list saw later isn't in them, and stays.
   */
  seenRevision: number
): Promise<void> {
  const open = new Map(inputs.map((input) => [input.requestId, input]))
  const retires = (record: DeliveryRecord) =>
    !open.has(record.comment!.requestId) &&
    commentWaiting(record) &&
    (record.pendingRevision ?? 0) <= seenRevision
  // A page renamed under the same comment moves its delivery with it.
  const moved = (record: DeliveryRecord) => {
    const input = open.get(record.comment!.requestId)
    return input !== undefined && input.page !== record.comment!.page
  }
  const mine = (await readDeliveryState()).deliveries.filter(
    (record) => record.comment && record.participantId === participantId
  )
  const known = new Set(mine.map((record) => record.comment!.requestId))
  if (
    !mine.some((record) => retires(record) || moved(record)) &&
    inputs.every((input) => known.has(input.requestId))
  )
    return
  await serialized(async () => {
    const file = await loadFile()
    const changed: DeliveryRecord[] = []
    const now = new Date().toISOString()
    for (const record of file.deliveries) {
      if (!record.comment || record.participantId !== participantId) continue
      if (moved(record)) {
        record.comment = { ...record.comment, page: open.get(record.comment.requestId)!.page }
        record.revision += 1
        record.updatedAt = now
        changed.push(record)
        continue
      }
      if (!retires(record)) continue
      retireComment(record, now)
      changed.push(record)
    }
    const present = new Set(
      file.deliveries.flatMap((record) =>
        record.comment && record.participantId === participantId
          ? [record.comment.requestId]
          : []
      )
    )
    for (const input of inputs) {
      if (present.has(input.requestId)) continue
      const record: DeliveryRecord = {
        messageId: input.requestId,
        threadId: input.annotationId,
        location: { kind: "space", spaceId: input.spaceId },
        authorId: input.authorId,
        participantId,
        identityId: `idt_${participantId.replace(/^ptc_/, "")}`,
        state: "queued",
        revision: 0,
        attempts: 0,
        createdAt: input.createdAt,
        updatedAt: now,
        pendingRevision: input.pendingRevision,
        comment: {
          spaceId: input.spaceId,
          annotationId: input.annotationId,
          requestId: input.requestId,
          page: input.page,
        },
      }
      file.deliveries.push(record)
      changed.push(record)
    }
    if (!changed.length) return
    await saveFile(file)
    for (const record of changed) notify(record)
  })
}

/**
 * Open comment deliveries on a page follow it to another Space. Safe to
 * repeat.
 */
export async function moveCommentDeliveries(
  fromSpaceId: string,
  toSpaceId: string,
  page: string
): Promise<void> {
  const matches = (record: DeliveryRecord) =>
    record.comment?.spaceId === fromSpaceId &&
    record.comment.page === page &&
    commentWaiting(record)
  if (!(await readDeliveryState()).deliveries.some(matches)) return
  await serialized(async () => {
    const file = await loadFile()
    const changed: DeliveryRecord[] = []
    const now = new Date().toISOString()
    for (const record of file.deliveries) {
      if (!matches(record)) continue
      record.comment = { ...record.comment!, spaceId: toSpaceId }
      if (record.location.kind === "space") {
        record.location = { ...record.location, spaceId: toSpaceId }
      }
      record.revision += 1
      record.updatedAt = now
      changed.push(record)
    }
    if (!changed.length) return
    await saveFile(file)
    for (const record of changed) notify(record)
  })
}

function retireComment(record: DeliveryRecord, now: string): void {
  record.state = "failed"
  record.leaseId = undefined
  record.leaseExpiresAt = undefined
  record.nextAttemptAt = undefined
  record.error = {
    code: "DELIVERY_RETIRED",
    message: "This comment no longer waits on this agent.",
    retryable: false,
  }
  record.revision += 1
  record.updatedAt = now
}

/**
 * A comment stopped waiting on its agent: replied when they answered it, by
 * any route, else retired.
 */
export async function closeCommentDelivery(
  participantId: string,
  requestId: string,
  reason: "replied" | "resolved" | "withdrawn"
): Promise<void> {
  const known = (await readDeliveryState()).deliveries.some(
    (record) =>
      record.participantId === participantId &&
      record.comment?.requestId === requestId &&
      commentWaiting(record)
  )
  if (!known) return
  await serialized(async () => {
    const file = await loadFile()
    const record = file.deliveries.find(
      (candidate) =>
        candidate.participantId === participantId &&
        candidate.comment?.requestId === requestId
    )
    if (!record || !commentWaiting(record)) return
    const now = new Date().toISOString()
    if (reason === "replied") {
      // The runtime may still report the batch it was holding; this lets that
      // report find the comment answered rather than a lost lease.
      if (record.leaseId) record.repliedUnder = record.leaseId
      record.state = "replied"
      record.leaseId = undefined
      record.leaseExpiresAt = undefined
      record.nextAttemptAt = undefined
      record.error = undefined
      record.revision += 1
      record.updatedAt = now
    } else retireComment(record, now)
    await saveFile(file)
    notify(record)
  })
}

/**
 * Post a runtime's answer to the comments its lease still holds open, and
 * close the batch, in one step against expiry and retry. `append` gets the
 * comments still waiting; ones the agent already answered are left out.
 */
export async function commitCommentBatchReply(
  input: { participantId: string; messageId: string; leaseId: string },
  append: (waiting: CommentDeliveryRef[]) => Promise<void>
): Promise<ThreadActivity> {
  return serialized(async () => {
    const file = await loadFile()
    const record = requireLease(
      file,
      input.messageId,
      input.leaseId,
      input.participantId
    )
    if (!record.comment)
      throw new ThreadDeliveryError(
        "LEASE_LOST",
        "This lease is for a thread message; reply in its thread"
      )
    if (record.managedBy === "grok-bot" && record.state === "leased")
      throw new ThreadDeliveryError(
        "LEASE_LOST",
        "Accept the Grok Bot delivery before posting its reply"
      )
    const group = leaseGroup(file, record)
    await append(group.map((member) => member.comment!))
    const now = new Date().toISOString()
    for (const member of group) {
      member.repliedUnder = input.leaseId
      member.state = "replied"
      member.leaseId = undefined
      member.leaseExpiresAt = undefined
      member.nextAttemptAt = undefined
      member.error = undefined
      member.revision += 1
      member.updatedAt = now
    }
    await saveFile(file)
    for (const member of group) notify(member)
    return activityFor(record)
  })
}

/** Whether a lease's reply already went through, for a retry after a lost answer. */
export async function commentBatchReplied(
  participantId: string,
  leaseId: string
): Promise<ThreadActivity | null> {
  const { deliveries } = await readDeliveryState()
  const record = deliveries.find(
    (candidate) =>
      candidate.participantId === participantId &&
      candidate.repliedUnder === leaseId
  )
  if (!record) return null
  // Done only when nothing from its batch still waits: one comment answered
  // directly doesn't answer the rest.
  const pending = deliveries.some(
    (candidate) =>
      candidate.participantId === participantId &&
      candidate.comment !== undefined &&
      record.batchId !== undefined &&
      candidate.batchId === record.batchId &&
      commentWaiting(candidate)
  )
  return pending ? null : activityFor(record)
}

/** Whether this agent's runtime has asked for comments. */
export async function takesComments(participantId: string): Promise<boolean> {
  if (!commentTakers || !readStateTrusted())
    return (await readDeliveryState()).commentParticipants.has(participantId)
  return commentTakers.has(participantId)
}

/** Agents whose connector is too old to be handed a guest's message. */
export async function agentsWithoutGuests(): Promise<ReadonlySet<string>> {
  return (await readDeliveryState()).guestlessParticipants
}

/** How far each of an agent's comment deliveries has got, by request. */
export async function commentDeliveryStates(): Promise<
  ReadonlyMap<
    string,
    { state: ThreadActivity["state"]; attempts: number; error?: string }
  >
> {
  const states = new Map<
    string,
    { state: ThreadActivity["state"]; attempts: number; error?: string }
  >()
  for (const record of (await readDeliveryState()).deliveries)
    if (record.comment)
      states.set(record.comment.requestId, {
        state: publicState(record),
        attempts: record.attempts,
        ...(record.error ? { error: record.error.code } : {}),
      })
  return states
}

onWorkspaceChange((event) => {
  if (event.type === "workspaceReset") {
    return serialized(() => saveFile(emptyFile()))
  }
})
