// ============================================================
// The pending list: what is waiting on each person and agent
// ============================================================
//
// One list for everything that asks a person or agent for a response:
// comments sent to them and thread messages assigned to them, and later other
// kinds. Each kind keeps its own truth in its own files; this list only
// indexes what is open, by recipient, so a request never scans those files.
//
// The list is rebuilt from the sources once per workspace, in the background,
// and then follows writes as they happen: comment writes report themselves,
// thread writes and thread files changed on disk arrive as workspace events.
//
// Each recipient has a revision that only goes up. An item gets the next one
// when the list first sees it, and keeps it across restarts: the revision
// and the Delivered and Read marks are kept in a small private file in the
// app directory, never in the workspace.

import { InboxHistory, commentHistory, threadHistory, type ClosedRequest } from "./inbox-history.ts"
import { existsSync } from "node:fs"
import { mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import type {
  AnnotationAuthor,
  AnnotationMessage,
  AnnotationRequest,
  AnnotationStatus,
  SpaceFile,
  ThreadLifetimeChoice,
  ThreadLocation,
  ThreadQuestionSet,
} from "@worktable/types"
import { isThreadArchived, markdownPlainText, threadLocationKey } from "@worktable/types"
import { getAppDir } from "./app-storage.ts"
import { askingTextHash } from "./annotation-requests.ts"
import { logError } from "./debug-log.ts"
import { configuredMcpSurface } from "./mcp/surface.ts"
import {
  cachedParticipants,
  guestOfParticipant,
  OWNER_PARTICIPANT_KEY,
} from "./participant-store.ts"
import { guestPrincipalId, openShare } from "./space-share-store.ts"
import { listSpaces } from "./store.ts"
import { runWithoutTeamIdentity } from "./team-policy.ts"
import {
  scanAllThreadDigests,
  scanThreadDigests,
  threadPath,
  type ThreadDigest,
} from "./thread-store.ts"
import { DEFAULT_EXECUTION_DEADLINE_MS } from "./thread-delivery-store.ts"
import {
  onWorkspaceChange,
  threadEventLocation,
} from "./workspace-events.ts"
import { getWorkspaceRoot, workspaceCacheKey } from "./workspace.ts"

export type PendingKind =
  | "comment"
  | "threadRequest"
  | "threadReply"
  | "commentReply"
  | "threadRoom"

export type PendingActor = {
  kind: "person" | "agent" | "system"
  id: string
  name?: string
}

export interface PendingCommentSource {
  kind: "comment"
  spaceId: string
  annotationId: string
  requestId: string
  /** The Doc or HTML Doc, by durable id when it has one. */
  documentId?: string
  /** The path when the list saw it; readers prefer the current one. */
  path: string
  from: PendingActor
  /** Who it was sent to, as the comment names them. */
  to: { kind: "human" | "agent"; name: string }
  excerpt: string
  quote?: string
  /**
   * The words are a person's, written in the app and unchanged since they
   * asked, so they may be shown to an agent that didn't ask to see them.
   */
  personWords: boolean
  /** Who wrote the commented text, and when, as its versions record it. */
  passageBy?: string
  passageByPerson?: boolean
  passageAt?: string
}

export interface PendingThreadRequestSource {
  kind: "threadRequest"
  location: ThreadLocation
  threadId: string
  threadTitle: string
  messageId: string
  createdAt: string
  from: PendingActor
  /** The identity it was assigned to, by its name in the thread. */
  recipientName: string
  excerpt: string
  /**
   * Worktable recorded that a person wrote it in the app, not an agent or a
   * connected app signed in as them: it may be quoted unasked.
   */
  personWords?: boolean
  question?: ThreadQuestionSet
}

/**
 * Someone replied to the recipient's message in a thread. It asks nothing:
 * it leaves when the recipient reads the reply, reacts to it, writes in the
 * thread after it, or lets it go.
 */
export interface PendingThreadReplySource {
  kind: "threadReply"
  location: ThreadLocation
  threadId: string
  threadTitle: string
  /** The reply. */
  messageId: string
  /** The recipient's message it answers. */
  answers: string
  createdAt: string
  from: PendingActor
  excerpt: string
}

/**
 * A person wrote to a room the recipient is in, naming nobody (preview). It
 * asks nothing: it leaves when the recipient reads it, reacts to it, writes
 * in the thread after it, or lets it go.
 */
export interface PendingThreadRoomSource {
  kind: "threadRoom"
  location: ThreadLocation
  threadId: string
  threadTitle: string
  /** The message to the room. */
  messageId: string
  createdAt: string
  from: PendingActor
  excerpt: string
  /** A person wrote it in the app: its words may be quoted unasked. */
  personWords: boolean
}

/** Someone replied to the recipient's comment or reply, on a comment. */
export interface PendingCommentReplySource {
  kind: "commentReply"
  spaceId: string
  annotationId: string
  documentId?: string
  path: string
  /** The reply. */
  messageId: string
  /** The recipient's message it answers: the comment's id for the comment. */
  answers: string
  createdAt: string
  from: PendingActor
  excerpt: string
  quote?: string
}

export type PendingSource =
  | PendingCommentSource
  | PendingThreadRequestSource
  | PendingThreadReplySource
  | PendingCommentReplySource
  | PendingThreadRoomSource

export interface PendingEntry {
  /** Stable for the request it stands for; a new request is a new item. */
  itemId: string
  kind: PendingKind
  recipient: { participantId: string; identityId?: string }
  /**
   * The agent it asks, when the recipient is the person that agent works for:
   * they are told what someone else asks of it in a shared Space.
   */
  forAgent?: string
  scope: { spaceId: string | null; documentId?: string; threadId?: string }
  /** The recipient's revision when the list first saw this item. */
  revision: number
  createdAt: string
  source: PendingSource
  /**
   * On a thread request to an agent: its thread's newest message and lifetime
   * choice. Once the thread archives the request stops waiting, and waits
   * again when a message brings the thread back. A request to a person never
   * lapses: it waits until it is answered.
   */
  lapsesWith?: { lastMessageAt: string; lifetime?: ThreadLifetimeChoice }
}

export type PendingCloseReason = "replied" | "resolved" | "withdrawn"

export type PendingChange =
  | { type: "added"; entry: PendingEntry }
  | { type: "released"; entry: PendingEntry }
  | { type: "closed"; entry: PendingEntry; reason: PendingCloseReason }

type Derived = Omit<PendingEntry, "revision">

interface Marks {
  participantId: string
  revision: number
  deliveredAt?: string
  readAt?: string
  /** When a call about its Doc or thread first showed it in full. */
  onTopicAt?: string
  /**
   * Wait identity currently holding this item so other sessions skip it.
   * Only replies are held here: a request or comment is held by its
   * conversation's turn in the delivery store (session-turns.ts), until
   * replies ride in turns too.
   */
  heldBy?: string
  /** Acquiring task nonce for the current hold, so cancelling an old task leaves a successor's hold intact. */
  heldByNonce?: string
  holdExpiresAt?: string
  /** Set when a prior hold expired or was cancelled, making the item open to a first wait again. */
  releasedAt?: string
}

interface MarksFile {
  type: "worktable.pending"
  version: 1
  revisions: Record<string, number>
  items: Record<string, Marks>
  /**
   * Replies their recipient read, or let go, or a runtime handled: the
   * source still shows them, so they are kept here as seen, by when.
   */
  settled?: Record<string, string>
}

interface ListState {
  root: string
  /** Whether replies told their authors when the list was built. */
  replies: boolean
  history: InboxHistory
  entries: Map<string, PendingEntry>
  /** Item IDs by the source group that produced them. */
  groups: Map<string, Set<string>>
  byRecipient: Map<string, Set<string>>
  marks: MarksFile
  ready: Promise<void>
  /** While building, nothing is announced: the backlog is not news. */
  building: boolean
  saveTimer: ReturnType<typeof setTimeout> | null
  holdTimer: ReturnType<typeof setTimeout> | null
  /**
   * Where this list's marks live, fixed when it was built: a save that
   * fires after the app folder or workspace changed writes here, never into
   * the new one.
   */
  path: string
}

let state: ListState | null = null
const listeners = new Set<(change: PendingChange) => void>()

/** Hear items open and close, for wakes and live views. */
export function onPendingChange(
  listener: (change: PendingChange) => void
): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emit(change: PendingChange): void {
  for (const listener of listeners) {
    try {
      listener(change)
    } catch (error) {
      console.error("[pending] listener failed:", logError(error))
    }
  }
}

function marksPath(): string {
  return join(getAppDir(), "pending", `${workspaceCacheKey()}.json`)
}

async function loadMarks(path: string): Promise<MarksFile> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as MarksFile
    if (parsed?.type === "worktable.pending" && parsed.version === 1) {
      return {
        type: "worktable.pending",
        version: 1,
        revisions: parsed.revisions ?? {},
        items: parsed.items ?? {},
        ...(parsed.settled ? { settled: parsed.settled } : {}),
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      console.error("[pending] starting a new list:", logError(error))
    }
  }
  return { type: "worktable.pending", version: 1, revisions: {}, items: {} }
}

let saveCounter = 0

function scheduleSave(current: ListState): void {
  if (current.saveTimer) return
  current.saveTimer = setTimeout(() => {
    current.saveTimer = null
    if (state !== current) return
    void queueMarksSave(current).catch((error: unknown) => {
      console.error("[pending] could not save:", logError(error))
    })
  }, 250)
  current.saveTimer.unref?.()
}

/**
 * Every write of the marks, in the order asked for, each taking its copy
 * when its turn comes: a slower write never lands over a newer one.
 */
let marksWrites: Promise<void> = Promise.resolve()

function queueMarksSave(current: ListState): Promise<void> {
  const write = marksWrites.then(() => saveMarks(current))
  marksWrites = write.catch(() => undefined)
  return write
}

async function saveMarks(current: ListState): Promise<void> {
  const path = current.path
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp-${process.pid}-${(saveCounter += 1)}`
  await writeFile(tmp, `${JSON.stringify(current.marks)}\n`, { mode: 0o600 })
  await rename(tmp, path)
}

function add(current: ListState, group: string, derived: Derived): void {
  const known = current.marks.items[derived.itemId]
  const participantId = derived.recipient.participantId
  let revision = known?.revision
  if (revision === undefined) {
    revision = (current.marks.revisions[participantId] ?? 0) + 1
    current.marks.revisions[participantId] = revision
    current.marks.items[derived.itemId] = { participantId, revision }
    scheduleSave(current)
  }
  const entry: PendingEntry = { ...derived, revision }
  current.entries.set(entry.itemId, entry)
  let ids = current.groups.get(group)
  if (!ids) current.groups.set(group, (ids = new Set()))
  ids.add(entry.itemId)
  let mine = current.byRecipient.get(participantId)
  if (!mine) current.byRecipient.set(participantId, (mine = new Set()))
  mine.add(entry.itemId)
  if (!known && !current.building) emit({ type: "added", entry })
}

function close(
  current: ListState,
  group: string,
  itemId: string,
  reason: PendingCloseReason
): void {
  const entry = current.entries.get(itemId)
  current.groups.get(group)?.delete(itemId)
  if (current.groups.get(group)?.size === 0) current.groups.delete(group)
  if (!entry) return
  current.entries.delete(itemId)
  current.byRecipient.get(entry.recipient.participantId)?.delete(itemId)
  const wasHeld = Boolean(current.marks.items[itemId]?.heldBy)
  // Closed items never open again: a later request is a new item.
  delete current.marks.items[itemId]
  scheduleSave(current)
  if (wasHeld) scheduleHoldExpiry(current)
  if (!current.building) emit({ type: "closed", entry, reason })
}

/**
 * What one side of a shared Space asks the other's agent, for that agent's
 * person as well: the asker can't tell whether it is running, and can't start
 * it. Theirs leaves when the agent answers, or once they have seen it.
 */
function andTheirPerson(item: Derived): Derived[] {
  const { source, scope, recipient } = item
  if (
    (source.kind !== "comment" && source.kind !== "threadRequest") ||
    scope.spaceId === null ||
    !openShare(scope.spaceId)
  )
    return [item]
  const guest = guestOfParticipant(recipient.participantId)
  const person = cachedParticipants().get(
    guest === null
      ? OWNER_PARTICIPANT_KEY
      : `principal:${guestPrincipalId(guest)}`
  )
  return !person ||
    person.id === recipient.participantId ||
    guestOfParticipant(source.from.id, scope.spaceId) === guest
    ? [item]
    : [
        item,
        {
          ...item,
          itemId: `${FOR_AGENT}${item.itemId}`,
          recipient: { participantId: person.id },
          forAgent: recipient.participantId,
        },
      ]
}

const FOR_AGENT = "for:"

/**
 * Make one source group hold exactly these items. Items it no longer holds
 * are closed, for the reason the source gives.
 */
function replaceGroup(
  current: ListState,
  group: string,
  indexed: readonly (Derived | ClosedRequest)[],
  reasonFor: (itemId: string) => PendingCloseReason
): void {
  const past: ClosedRequest[] = []
  let items: Derived[] = []
  for (const item of indexed) {
    if ("closed" in item) past.push(item)
    else items.push(...andTheirPerson(item))
  }
  current.history.replace(group, past)
  // What only tells its recipient stays in its source once seen, but waits no more.
  const settled = current.marks.settled
  if (settled) {
    items = items.filter((item) => {
      if (!settled[item.itemId]) return true
      settledStillShown.add(item.itemId)
      return false
    })
  }
  const next = new Set(items.map((item) => item.itemId))
  for (const itemId of [...(current.groups.get(group) ?? [])]) {
    if (!next.has(itemId)) close(current, group, itemId, reasonFor(itemId))
  }
  const nowMs = Date.now()
  for (const item of items) {
    const known = current.entries.get(item.itemId)
    if (!known) add(current, group, item)
    else if (!stillWaiting(known, nowMs) && stillWaiting(item, nowMs)) {
      reopen(current, item)
    } else current.entries.set(item.itemId, { ...item, revision: known.revision })
  }
}

/**
 * A request that had lapsed with its archived thread waits again now the
 * thread is back. It arrives as new: a later revision and no Delivered or
 * Read marks, so a recipient following its revisions is told about it.
 */
function reopen(current: ListState, derived: Derived): void {
  const participantId = derived.recipient.participantId
  const revision = (current.marks.revisions[participantId] ?? 0) + 1
  current.marks.revisions[participantId] = revision
  current.marks.items[derived.itemId] = { participantId, revision }
  scheduleSave(current)
  const entry: PendingEntry = { ...derived, revision }
  current.entries.set(entry.itemId, entry)
  if (!current.building) emit({ type: "added", entry })
}

/** Replace every group under a prefix, closing groups that are gone. */
function replaceGroups(
  current: ListState,
  prefix: string,
  groups: ReadonlyMap<string, readonly (Derived | ClosedRequest)[]>,
  reasonFor: (group: string, itemId: string) => PendingCloseReason,
  /** Groups a newer write owns, which this replacement leaves alone. */
  keep: (group: string) => boolean = () => false
): void {
  for (const group of new Set([...current.groups.keys(), ...current.history.keys()])) {
    if (group.startsWith(prefix) && !groups.has(group) && !keep(group)) {
      replaceGroup(current, group, [], (itemId) => reasonFor(group, itemId))
    }
  }
  for (const [group, items] of groups) {
    replaceGroup(current, group, items, (itemId) => reasonFor(group, itemId))
  }
}

/** Settled replies a source still shows, so a full build keeps their marks. */
const settledStillShown = new Set<string>()

/**
 * Whether replies tell the author of what they answer. Held for the preview
 * surface: every way an item reaches an agent follows this list.
 */
function repliesTell(): boolean {
  return configuredMcpSurface() === "preview"
}

/**
 * The first of what someone wrote. A short message is given as written, so an
 * agent gets its links; people read it as plain words (pending.ts). A long one
 * is cut as plain words, never halfway through a link.
 */
function excerpt(text: string): string {
  const whole = text.replace(/\s+/g, " ").trim()
  if (whole.length <= 160) return whole
  const plain = markdownPlainText(text).replace(/\s+/g, " ").trim() || whole
  return `${plain.slice(0, 159).trimEnd()}…`
}

// ── Comments ───────────────────────────────────────────────

function commentGroup(spaceId: string, annotationId: string): string {
  return `cmt:${spaceId}:${annotationId}`
}

/**
 * When each comment group was last changed by a write, in a count that only
 * goes up. A rescan that read the files before a write leaves that comment
 * as the write left it, rather than closing it with its older view.
 */
let commentChanges = 0
const commentChangedAt = new Map<string, number>()

/** What the list needs of a comment, in either storage layout. */
export interface IndexedComment {
  id: string
  status: AnnotationStatus
  resolution?: { resolvedAt: string }
  author: AnnotationAuthor
  body: string
  requests?: AnnotationRequest[]
  thread?: Array<
    { id: string; author: AnnotationAuthor; body: string } & Partial<
      Pick<AnnotationMessage, "createdAt" | "by" | "answers" | "reactions">
    >
  >
  passageAuthor?: { by: string; kind: "person" | "agent"; at: string }
}

/** Where a comment is: its Doc's path, durable id, and quoted passage. */
export interface CommentPlace {
  path: string
  documentId?: string
  quote?: string
}

/** The open requests on one comment, as items. */
function commentItems(
  spaceId: string,
  annotation: IndexedComment,
  { path, documentId, quote }: CommentPlace
): Derived[] {
  if (annotation.status === "resolved") return []
  /** Who asked, and what they wrote: the comment, or the reply that asked. */
  const asker = (request: AnnotationRequest) => {
    const reply = request.requestedIn
      ? annotation.thread?.find((message) => message.id === request.requestedIn)
      : undefined
    const { author, body } = reply ?? annotation
    const from: PendingActor = {
      kind: author.type === "user" ? "person" : author.type,
      id: author.id,
      ...(author.name ? { name: author.name } : {}),
    }
    const personWords =
      author.type === "user" &&
      request.textHash !== undefined &&
      request.textHash === askingTextHash(body)
    return { from, body, personWords }
  }
  return (annotation.requests ?? []).flatMap((request) =>
    request.status === "open"
      ? [
          {
            itemId: `cmt:${annotation.id}:${request.id}`,
            kind: "comment" as const,
            recipient: { participantId: request.to.id },
            scope: { spaceId, ...(documentId ? { documentId } : {}) },
            createdAt: request.createdAt,
            source: {
              kind: "comment" as const,
              spaceId,
              annotationId: annotation.id,
              requestId: request.id,
              ...(documentId ? { documentId } : {}),
              path,
              from: asker(request).from,
              to: { kind: request.to.kind, name: request.to.name },
              excerpt: excerpt(asker(request).body),
              personWords: asker(request).personWords,
              ...(quote ? { quote: excerpt(quote) } : {}),
              ...(annotation.passageAuthor
                ? {
                    passageBy: annotation.passageAuthor.by,
                    passageByPerson: annotation.passageAuthor.kind === "person",
                    passageAt: annotation.passageAuthor.at,
                  }
                : {}),
            },
          },
        ]
      : []
  )
}

/** Replies on one comment that still tell the author of what they answer. */
function commentReplyItems(
  spaceId: string,
  annotation: IndexedComment,
  { path, documentId, quote }: CommentPlace
): Derived[] {
  if (!repliesTell()) return []
  const thread = annotation.thread ?? []
  return thread.flatMap((reply, index): Derived[] => {
    const answers = reply.answers
    if (!answers || !reply.createdAt) return []
    const to = answers.to.id
    // Writing on the comment after it answers it; a reaction clears nothing.
    if (thread.slice(index + 1).some((later) => later.by === to)) return []
    return [
      {
        itemId: `rpl:${annotation.id}:${reply.id}:${to}`,
        kind: "commentReply",
        recipient: { participantId: to },
        scope: { spaceId, ...(documentId ? { documentId } : {}) },
        createdAt: reply.createdAt,
        source: {
          kind: "commentReply",
          spaceId,
          annotationId: annotation.id,
          ...(documentId ? { documentId } : {}),
          path,
          messageId: reply.id,
          answers: answers.messageId,
          createdAt: reply.createdAt,
          from: {
            kind: reply.author.type === "user" ? "person" : reply.author.type,
            id: reply.author.id,
            ...(reply.author.name ? { name: reply.author.name } : {}),
          },
          excerpt: excerpt(reply.body),
          ...(quote ? { quote: excerpt(quote) } : {}),
        },
      },
    ]
  })
}

function commentCloseReason(annotation: IndexedComment | null) {
  return (itemId: string): PendingCloseReason => {
    if (!annotation || annotation.status === "resolved") return "resolved"
    const requestId = itemId.slice(itemId.lastIndexOf(":") + 1)
    if (itemId.startsWith("rpl:")) return "replied"
    const request = annotation.requests?.find(
      (candidate) => candidate.id === requestId
    )
    return request?.status === "replied" ? "replied" : "withdrawn"
  }
}

/** A comment changed: its open requests are now exactly these. */
export function noteCommentChanged(
  spaceId: string,
  annotation: IndexedComment,
  place: CommentPlace
): void {
  const current = state
  if (!current || current.root !== getWorkspaceRoot()) return
  const group = commentGroup(spaceId, annotation.id)
  commentChangedAt.set(group, ++commentChanges)
  // A rebuild in progress picks the change up from the files it reads.
  void current.ready.then(() => {
    if (state !== current) return
    replaceGroup(
      current,
      commentGroup(spaceId, annotation.id),
      [
        ...commentItems(spaceId, annotation, place),
        ...commentHistory(spaceId, annotation, place),
        ...commentReplyItems(spaceId, annotation, place),
      ],
      commentCloseReason(annotation)
    )
  })
}

const commentRebuilds = new Map<string, Promise<void>>()

/** Comments in a Space moved or went away: index them again. */
export function noteCommentsMoved(spaceId: string): void {
  const current = state
  if (!current || current.root !== getWorkspaceRoot()) return
  const previous = commentRebuilds.get(spaceId) ?? current.ready
  const next = previous
    .then(() => (state === current ? rebuildSpaceComments(current, spaceId) : undefined))
    .catch((error: unknown) => {
      console.error("[pending] could not follow moved comments:", logError(error))
    })
  commentRebuilds.set(spaceId, next)
  void next.then(() => {
    if (commentRebuilds.get(spaceId) === next) commentRebuilds.delete(spaceId)
  })
}

/**
 * A Doc moved to another Space: its comments' open requests go with it,
 * still open and with their marks, so neither Space's next rescan reads the
 * move as a resolution. Call before either Space is rescanned.
 */
export async function moveCommentGroups(
  fromSpaceId: string,
  toSpaceId: string,
  documentId: string
): Promise<void> {
  const current = state
  if (!current || current.root !== getWorkspaceRoot()) return
  await current.ready
  await commentRebuilds.get(fromSpaceId)
  if (state !== current) return
  const prefix = `cmt:${fromSpaceId}:`
  for (const [group, itemIds] of [...current.groups]) {
    if (!group.startsWith(prefix)) continue
    const entries = [...itemIds].flatMap((itemId) => {
      const entry = current.entries.get(itemId)
      return entry ? [entry] : []
    })
    const onDocument = (entry: PendingEntry) =>
      (entry.source.kind === "comment" || entry.source.kind === "commentReply") &&
      entry.source.documentId === documentId
    if (!entries.some(onDocument)) continue
    const target = commentGroup(toSpaceId, group.slice(prefix.length))
    const moved = current.groups.get(target) ?? new Set<string>()
    for (const entry of entries) {
      moved.add(entry.itemId)
      if (entry.source.kind !== "comment" && entry.source.kind !== "commentReply")
        continue
      current.entries.set(entry.itemId, {
        ...entry,
        scope: { ...entry.scope, spaceId: toSpaceId },
        source: { ...entry.source, spaceId: toSpaceId },
      })
    }
    current.groups.delete(group)
    current.groups.set(target, moved)
    // A write recorded against the old group now belongs to the new one.
    const changedAt = commentChangedAt.get(group)
    if (changedAt !== undefined) {
      commentChangedAt.delete(group)
      commentChangedAt.set(target, changedAt)
    }
  }
}

/** Index every comment in a Space that waits on someone. */
async function rebuildSpaceComments(
  current: ListState,
  spaceId: string
): Promise<void> {
  const { openCommentsWithRequests } = await import("./annotation-store.ts")
  const started = commentChanges
  const comments = await openCommentsWithRequests(spaceId)
  const groups = new Map<string, (Derived | ClosedRequest)[]>()
  for (const { annotation, place } of comments) {
    groups.set(commentGroup(spaceId, annotation.id), [
      ...commentItems(spaceId, annotation, place),
      ...commentHistory(spaceId, annotation, place),
      ...commentReplyItems(spaceId, annotation, place),
    ])
  }
  // Comments written since the files were read keep what the write said.
  const newer = (group: string) => (commentChangedAt.get(group) ?? 0) > started
  for (const group of [...groups.keys()]) if (newer(group)) groups.delete(group)
  replaceGroups(
    current,
    `cmt:${spaceId}:`,
    groups,
    () => "resolved",
    newer
  )
  // This rescan has seen every write before it started.
  for (const [group, at] of commentChangedAt)
    if (at <= started && group.startsWith(`cmt:${spaceId}:`))
      commentChangedAt.delete(group)
}

// ── Thread requests ────────────────────────────────────────

function threadGroup(location: ThreadLocation, threadId: string): string {
  return `thr:${threadLocationKey(location)}:${threadId}`
}

function threadItems(digest: ThreadDigest): Derived[] {
  const thread = digest.summary
  return digest.requests.flatMap(({ openMessage: message, responseRequest, personWords, question }) => {
    if (!message || responseRequest.status !== "open") return []
    const identity = thread.identities.find(
      (candidate) => candidate.id === responseRequest.identityId
    )
    if (!identity) return []
    const member = thread.members.find(
      (candidate) => candidate.id === message.authorMemberId
    )
    const author = thread.identities.find(
      (candidate) => candidate.id === message.authorIdentityId
    )
    const recipient = thread.members.find(
      (candidate) => candidate.id === identity.memberId
    )
    return [
      {
        itemId: `thr:${thread.id}:${message.id}:${identity.id}`,
        kind: "threadRequest" as const,
        recipient: { participantId: identity.memberId, identityId: identity.id },
        ...(recipient?.kind === "agent"
          ? {
              lapsesWith: {
                lastMessageAt: thread.lastMessage.createdAt,
                ...(thread.lifetime ? { lifetime: thread.lifetime } : {}),
              },
            }
          : {}),
        scope: {
          spaceId:
            thread.location.kind === "space" ? thread.location.spaceId : null,
          threadId: thread.id,
        },
        createdAt: message.createdAt,
        source: {
          kind: "threadRequest" as const,
          location: thread.location,
          threadId: thread.id,
          threadTitle: thread.title,
          messageId: message.id,
          createdAt: message.createdAt,
          from: {
            kind:
              member?.kind === "human"
                ? ("person" as const)
                : (member?.kind ?? "agent"),
            id: message.authorMemberId,
            name: author?.name ?? member?.name ?? "Someone",
          },
          recipientName: identity.name,
          excerpt: excerpt(message.body),
          personWords: personWords === true,
          ...(question ? { question } : {}),
        },
      },
    ]
  })
}

/** Replies in one thread that still tell the author of what they answer. */
function threadReplyItems(digest: ThreadDigest): Derived[] {
  if (!repliesTell()) return []
  const thread = digest.summary
  return digest.replies.flatMap(({ message, memberId, identityId }): Derived[] => {
    const member = thread.members.find(
      (candidate) => candidate.id === message.authorMemberId
    )
    const author = thread.identities.find(
      (candidate) => candidate.id === message.authorIdentityId
    )
    const recipient = thread.members.find((candidate) => candidate.id === memberId)
    return [
      {
        itemId: `rpl:${thread.id}:${message.id}:${identityId}`,
        kind: "threadReply",
        recipient: { participantId: memberId, identityId },
        ...(recipient?.kind === "agent"
          ? {
              lapsesWith: {
                lastMessageAt: thread.lastMessage.createdAt,
                ...(thread.lifetime ? { lifetime: thread.lifetime } : {}),
              },
            }
          : {}),
        scope: {
          spaceId:
            thread.location.kind === "space" ? thread.location.spaceId : null,
          threadId: thread.id,
        },
        createdAt: message.createdAt,
        source: {
          kind: "threadReply",
          location: thread.location,
          threadId: thread.id,
          threadTitle: thread.title,
          messageId: message.id,
          answers: message.answers!.messageId,
          createdAt: message.createdAt,
          from: {
            kind: member?.kind === "human" ? "person" : (member?.kind ?? "agent"),
            id: message.authorMemberId,
            name: author?.name ?? member?.name ?? "Someone",
          },
          excerpt: excerpt(message.body),
        },
      },
    ]
  })
}

/** A person's messages to a room each agent there has yet to read (preview). */
function threadRoomItems(digest: ThreadDigest): Derived[] {
  if (!repliesTell()) return []
  const thread = digest.summary
  return digest.rooms.flatMap(({ message, memberId, identityId, personWords }): Derived[] => {
    const member = thread.members.find(
      (candidate) => candidate.id === message.authorMemberId
    )
    const author = thread.identities.find(
      (candidate) => candidate.id === message.authorIdentityId
    )
    return [
      {
        itemId: `room:${thread.id}:${message.id}:${identityId}`,
        kind: "threadRoom",
        recipient: { participantId: memberId, identityId },
        lapsesWith: {
          lastMessageAt: thread.lastMessage.createdAt,
          ...(thread.lifetime ? { lifetime: thread.lifetime } : {}),
        },
        scope: {
          spaceId:
            thread.location.kind === "space" ? thread.location.spaceId : null,
          threadId: thread.id,
        },
        createdAt: message.createdAt,
        source: {
          kind: "threadRoom",
          location: thread.location,
          threadId: thread.id,
          threadTitle: thread.title,
          messageId: message.id,
          createdAt: message.createdAt,
          from: {
            kind: member?.kind === "human" ? "person" : (member?.kind ?? "agent"),
            id: message.authorMemberId,
            name: author?.name ?? member?.name ?? "Someone",
          },
          excerpt: excerpt(message.body),
          personWords: personWords === true,
        },
      },
    ]
  })
}

function threadCloseReason(digest: ThreadDigest | undefined) {
  return (itemId: string): PendingCloseReason => {
    if (itemId.startsWith("rpl:") || itemId.startsWith("room:")) return "replied"
    const messageId = itemId.replace(FOR_AGENT, "").split(":")[2]
    const request = digest?.requests.find(
      (candidate) => candidate.messageId === messageId
    )
    return request?.responseRequest.status === "responded"
      ? "replied"
      : "withdrawn"
  }
}

function applyThreadDigests(
  current: ListState,
  prefix: string,
  threads: readonly ThreadDigest[]
): void {
  const digests = new Map<string, ThreadDigest>()
  const groups = new Map<string, (Derived | ClosedRequest)[]>()
  for (const digest of threads) {
    const group = threadGroup(digest.summary.location, digest.summary.id)
    digests.set(group, digest)
    groups.set(group, [
      ...threadItems(digest),
      ...threadHistory(digest),
      ...threadReplyItems(digest),
      ...threadRoomItems(digest),
    ])
  }
  replaceGroups(current, prefix, groups, (group, itemId) =>
    threadCloseReason(digests.get(group))(itemId)
  )
}

async function rescanThreadLocation(
  current: ListState,
  location: ThreadLocation
): Promise<void> {
  const scan = await runWithoutTeamIdentity(() => scanThreadDigests(location))
  if (scan.complete) {
    applyThreadDigests(current, `thr:${threadLocationKey(location)}:`, scan.threads)
    return
  }
  // A file that couldn't be read keeps what the list had for it; the threads
  // that could be read still update, and threads whose files are gone close.
  const prefix = `thr:${threadLocationKey(location)}:`
  const read = new Set<string>()
  for (const digest of scan.threads) {
    const group = threadGroup(digest.summary.location, digest.summary.id)
    read.add(group)
    replaceGroup(
      current,
      group,
      [
        ...threadItems(digest),
        ...threadHistory(digest),
        ...threadReplyItems(digest),
        ...threadRoomItems(digest),
      ],
      threadCloseReason(digest)
    )
  }
  for (const group of new Set([...current.groups.keys(), ...current.history.keys()])) {
    if (!group.startsWith(prefix) || read.has(group)) continue
    const threadId = group.slice(prefix.length)
    const path = runWithoutTeamIdentity(() => threadPath(location, threadId))
    if (!existsSync(path)) replaceGroup(current, group, [], () => "withdrawn")
  }
}

// ── Building and following ─────────────────────────────────

async function build(current: ListState): Promise<void> {
  current.marks = await loadMarks(current.path)
  settledStillShown.clear()
  const spaces: SpaceFile[] = await listSpaces()
  const scan = await runWithoutTeamIdentity(() => scanAllThreadDigests(spaces))
  for (const location of scan.locations) {
    const key = threadLocationKey(location)
    applyThreadDigests(
      current,
      `thr:${key}:`,
      scan.threads.filter(
        (digest) => threadLocationKey(digest.summary.location) === key
      )
    )
  }
  // Archived Spaces too: readers leave them out, and a restore needs no rebuild.
  let complete = scan.complete
  for (const space of spaces) {
    await rebuildSpaceComments(current, space.id).catch((error: unknown) => {
      complete = false
      console.error(`[pending] skipped comments in ${space.id}:`, logError(error))
    })
  }
  // Marks for items that are no longer open don't come back. After a build
  // that couldn't read everything, an item missing may only be unreadable.
  if (complete) {
    for (const itemId of Object.keys(current.marks.items)) {
      if (!current.entries.has(itemId)) delete current.marks.items[itemId]
    }
    // With previews off no reply is read from its source, so none can be
    // told apart from one that is gone: keep them all until they are back.
    for (const itemId of Object.keys(current.marks.settled ?? {})) {
      if (
        (current.replies || itemId.startsWith(FOR_AGENT)) &&
        !settledStillShown.has(itemId)
      )
        delete current.marks.settled![itemId]
    }
  }
  settledStillShown.clear()
  scheduleSave(current)
}

/** Whether the list was built for this workspace and these settings. */
function listIsCurrent(): boolean {
  return state?.root === getWorkspaceRoot() && state.replies === repliesTell()
}

/**
 * The list for the current workspace, built on first use, and again when
 * the preview tools are turned on or off: replies come and go with them.
 */
export function pendingList(): Promise<void> {
  const root = getWorkspaceRoot()
  if (state && listIsCurrent()) return state.ready
  const previous = state?.root === root ? state : null
  if (state?.saveTimer) clearTimeout(state.saveTimer)
  if (state?.holdTimer) clearTimeout(state.holdTimer)
  const current: ListState = {
    root,
    replies: repliesTell(),
    history: new InboxHistory(),
    entries: new Map(),
    groups: new Map(),
    byRecipient: new Map(),
    marks: { type: "worktable.pending", version: 1, revisions: {}, items: {} },
    ready: Promise.resolve(),
    building: true,
    saveTimer: null,
    holdTimer: null,
    path: marksPath(),
  }
  state = current
  // The previous list's marks are saved before this one reads them.
  const saved = previous
    ? queueMarksSave(previous).catch((error: unknown) => {
        console.error("[pending] could not save:", logError(error))
      })
    : Promise.resolve()
  current.ready = saved
    .then(() => (state === current ? previous?.ready : undefined))
    .then(() => runWithoutTeamIdentity(() => build(current)))
    .catch((error: unknown) => {
      console.error("[pending] could not build the list:", logError(error))
    })
    .finally(() => {
      current.building = false
      if (state === current) scheduleHoldExpiry(current)
    })
  return current.ready
}

/**
 * Open items for one participant, newest first, without waiting: null while
 * the list is still being built. For work that must never hold a request.
 */
export function pendingIfReady(participantId: string): PendingEntry[] | null {
  const current = state
  if (!current || current.building || !listIsCurrent()) {
    if (!current || !listIsCurrent()) void pendingList()
    return null
  }
  const ids = current.byRecipient.get(participantId)
  if (!ids || ids.size === 0) return []
  const nowMs = Date.now()
  return [...ids]
    .map((itemId) => current.entries.get(itemId)!)
    .filter((entry) => entry && stillWaiting(entry, nowMs))
    .sort((a, b) => b.revision - a.revision)
}

/** The list with every change this server has already queued applied. */
async function settled(): Promise<void> {
  await pendingList()
  await Promise.all([...rescans.values(), ...commentRebuilds.values()])
}

/**
 * Whether an open item still waits on its recipient. Archiving follows the
 * clock, so it is decided when the list is read, not when it is indexed.
 */
function stillWaiting(
  entry: Pick<PendingEntry, "lapsesWith">,
  nowMs: number
): boolean {
  return !entry.lapsesWith || !isThreadArchived(entry.lapsesWith, nowMs)
}

export async function historyFor(participantId: string): Promise<ClosedRequest[]> {
  await settled()
  return state!.history.forParticipant(participantId)
}

/** Open items for one participant, newest first. */
export async function pendingFor(participantId: string): Promise<PendingEntry[]> {
  await settled()
  const current = state!
  const nowMs = Date.now()
  return [...(current.byRecipient.get(participantId) ?? [])]
    .map((itemId) => current.entries.get(itemId)!)
    .filter((entry) => entry && stillWaiting(entry, nowMs))
    .sort((a, b) => b.revision - a.revision)
}

/**
 * Which of these lines in a thread, replies or messages to the room, their
 * recipient has seen: read or let go. The marks last while the thread still
 * shows the line as open, which ends once the recipient writes after it.
 */
export async function settledLines(
  threadId: string,
  identityIds: readonly string[],
  messageIds: readonly string[]
): Promise<Set<string>> {
  await settled()
  const marks = state!.marks.settled ?? {}
  return new Set(
    messageIds.filter((messageId) =>
      identityIds.some(
        (identityId) =>
          marks[`rpl:${threadId}:${messageId}:${identityId}`] !== undefined ||
          marks[`room:${threadId}:${messageId}:${identityId}`] !== undefined
      )
    )
  )
}

/** Open items a participant asked of others, newest first. */
export async function pendingFrom(participantId: string): Promise<PendingEntry[]> {
  await settled()
  const nowMs = Date.now()
  return [...state!.entries.values()]
    .filter(
      (entry) =>
        entry.source.from.id === participantId && stillWaiting(entry, nowMs)
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** The highest revision a participant's items have reached. */
export async function pendingRevision(participantId: string): Promise<number> {
  await settled()
  return state!.marks.revisions[participantId] ?? 0
}

/** Synchronous snapshot of a participant's current revision after the list is ready. */
export function pendingRevisionSync(participantId: string): number {
  return state?.marks.revisions[participantId] ?? 0
}

/** Delivered and Read marks for one item, when it is open. */
export function pendingMarks(
  itemId: string
): {
  deliveredAt?: string
  readAt?: string
  onTopicAt?: string
  releasedAt?: string
} | null {
  const marks = state?.marks.items[itemId]
  return marks
    ? {
        ...(marks.deliveredAt ? { deliveredAt: marks.deliveredAt } : {}),
        ...(marks.readAt ? { readAt: marks.readAt } : {}),
        ...(marks.onTopicAt ? { onTopicAt: marks.onTopicAt } : {}),
        ...(marks.releasedAt ? { releasedAt: marks.releasedAt } : {}),
      }
    : null
}

/** Clear the released mark once a wait has handed the item out again. */
export function clearPendingReleased(itemIds: readonly string[]): void {
  const current = state
  if (!current) return
  let changed = false
  for (const itemId of itemIds) {
    const marks = current.marks.items[itemId]
    if (!marks?.releasedAt) continue
    delete marks.releasedAt
    changed = true
  }
  if (changed) scheduleSave(current)
}

/**
 * Mark items as shown to their recipient's model. Returns the items this
 * newly marked; items already marked keep their first time.
 */
export function markPendingDelivered(itemIds: readonly string[]): PendingEntry[] {
  return mark(itemIds, "deliveredAt")
}

/** Mark items as opened by their recipient; opening also delivers. */
export function markPendingRead(itemIds: readonly string[]): PendingEntry[] {
  mark(itemIds, "deliveredAt")
  return mark(itemIds, "readAt")
}

/** Mark items as shown in full on a call about their Doc or thread. */
export function markPendingOnTopic(itemIds: readonly string[]): void {
  mark(itemIds, "onTopicAt")
}

function mark(
  itemIds: readonly string[],
  field: "deliveredAt" | "readAt" | "onTopicAt"
): PendingEntry[] {
  const current = state
  if (!current) return []
  const at = new Date().toISOString()
  const marked: PendingEntry[] = []
  for (const itemId of itemIds) {
    const marks = current.marks.items[itemId]
    const entry = current.entries.get(itemId)
    if (!marks || !entry || marks[field]) continue
    marks[field] = at
    marked.push(entry)
  }
  if (marked.length > 0) scheduleSave(current)
  return marked
}

function activeHold(
  marks: Marks | undefined,
  nowMs: number
): { heldBy: string; expiresAtMs: number } | null {
  if (!marks?.heldBy || !marks.holdExpiresAt) return null
  const expiresAtMs = Date.parse(marks.holdExpiresAt)
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) return null
  return { heldBy: marks.heldBy, expiresAtMs }
}

function scheduleHoldExpiry(current: ListState): void {
  if (current.holdTimer) clearTimeout(current.holdTimer)
  current.holdTimer = null
  let earliest = Number.POSITIVE_INFINITY
  for (const itemId of current.entries.keys()) {
    const marks = current.marks.items[itemId]
    if (!marks?.heldBy || !marks.holdExpiresAt) continue
    const expiresAtMs = Date.parse(marks.holdExpiresAt)
    if (!Number.isFinite(expiresAtMs)) {
      earliest = 0
      break
    }
    if (expiresAtMs < earliest) earliest = expiresAtMs
  }
  if (!Number.isFinite(earliest)) return
  current.holdTimer = setTimeout(() => {
    current.holdTimer = null
    if (state !== current) return
    expirePendingHolds(current)
  }, Math.max(earliest - Date.now(), 0))
  current.holdTimer.unref?.()
}

function releaseHeldEntry(
  current: ListState,
  itemId: string,
  entry: PendingEntry,
  marks: Marks,
  nowMs: number
): PendingEntry | null {
  delete marks.heldBy
  delete marks.heldByNonce
  delete marks.holdExpiresAt
  if (!stillWaiting(entry, nowMs)) {
    delete marks.releasedAt
    return null
  }
  marks.releasedAt = new Date(nowMs).toISOString()
  const participantId = entry.recipient.participantId
  const revision = (current.marks.revisions[participantId] ?? 0) + 1
  current.marks.revisions[participantId] = revision
  marks.revision = revision
  const updated: PendingEntry = { ...entry, revision }
  current.entries.set(itemId, updated)
  return updated
}

function expirePendingHolds(current: ListState): void {
  const nowMs = Date.now()
  const expired: PendingEntry[] = []
  let changed = false
  for (const [itemId, entry] of current.entries) {
    const marks = current.marks.items[itemId]
    if (!marks?.heldBy) continue
    if (activeHold(marks, nowMs)) continue
    changed = true
    const updated = releaseHeldEntry(current, itemId, entry, marks, nowMs)
    if (updated) expired.push(updated)
  }
  if (changed) scheduleSave(current)
  if (!current.building) {
    for (const entry of expired) emit({ type: "released", entry })
  }
  scheduleHoldExpiry(current)
}

/** Whether another active wait currently holds this item. */
export function isPendingHeldByOther(
  itemId: string,
  holdId?: string,
  nowMs = Date.now()
): boolean {
  const hold = activeHold(state?.marks.items[itemId], nowMs)
  return Boolean(hold && hold.heldBy !== holdId)
}

const VALID_HOLD_ID = /^[A-Za-z0-9_-]{1,128}$/

export interface AcquirePendingHoldsResult {
  /** Claimed item IDs mapped to their live revision at the moment of claim. */
  claimedRevisions: Map<string, number>
  /** Subset of claimed IDs that were newly acquired (not already held by this holdId). */
  newlyAcquired: string[]
  /** Eligible unheld candidates that remained after reaching `limit`. */
  remainingEligible: number
}

/**
 * Synchronously walk ordered candidates and claim holds on open items not
 * already held by another wait, up to `limit`. Returns live revisions for
 * every claimed item and counts remaining eligible items for `more`.
 */
export function acquirePendingHolds(
  itemIds: readonly string[],
  holdId: string,
  options: { limit?: number; durationMs?: number; nonce?: string } = {}
): AcquirePendingHoldsResult {
  const current = state
  const claimedRevisions = new Map<string, number>()
  const newlyAcquired: string[] = []
  let remainingEligible = 0
  if (!current || !VALID_HOLD_ID.test(holdId)) {
    return { claimedRevisions, newlyAcquired, remainingEligible }
  }
  if (options.nonce !== undefined && !VALID_HOLD_ID.test(options.nonce)) {
    return { claimedRevisions, newlyAcquired, remainingEligible }
  }
  const nowMs = Date.now()
  const limit = options.limit ?? itemIds.length
  const durationMs = options.durationMs ?? DEFAULT_EXECUTION_DEADLINE_MS
  const eligible: Array<{
    itemId: string
    entry: PendingEntry
    marks: Marks
    existing: { heldBy: string; expiresAtMs: number } | null
  }> = []
  const seen = new Set<string>()
  for (const itemId of itemIds) {
    if (seen.has(itemId)) continue
    seen.add(itemId)
    const marks = current.marks.items[itemId]
    const entry = current.entries.get(itemId)
    if (!marks || !entry) continue
    const existing = activeHold(marks, nowMs)
    if (existing && existing.heldBy !== holdId) continue
    eligible.push({ itemId, entry, marks, existing })
  }
  // Order by live revision so the claimed batch's last revision never skips a
  // remaining eligible item whose live revision is still below a bumped item.
  eligible.sort((a, b) => a.entry.revision - b.entry.revision)
  let changed = false
  for (const { itemId, entry, marks, existing } of eligible) {
    if (claimedRevisions.size >= limit) {
      remainingEligible += 1
      continue
    }
    if (!existing) {
      marks.heldBy = holdId
      if (options.nonce) marks.heldByNonce = options.nonce
      else delete marks.heldByNonce
      marks.holdExpiresAt = new Date(nowMs + durationMs).toISOString()
      delete marks.releasedAt
      newlyAcquired.push(itemId)
      changed = true
    }
    claimedRevisions.set(itemId, entry.revision)
  }
  if (changed) {
    scheduleSave(current)
    scheduleHoldExpiry(current)
  }
  return { claimedRevisions, newlyAcquired, remainingEligible }
}

/**
 * Release holds acquired by one specific task nonce (used by tasks/cancel so
 * cancelling a predecessor task never drops a successor task's holds).
 */
export function releasePendingHoldsByNonce(
  participantId: string,
  nonce: string
): PendingEntry[] {
  const current = state
  if (!current || !VALID_HOLD_ID.test(nonce)) return []
  const nowMs = Date.now()
  const released: PendingEntry[] = []
  let changed = false
  for (const itemId of current.byRecipient.get(participantId) ?? []) {
    const entry = current.entries.get(itemId)
    const marks = current.marks.items[itemId]
    if (!entry || !marks || marks.heldByNonce !== nonce) continue
    changed = true
    const updated = releaseHeldEntry(current, itemId, entry, marks, nowMs)
    if (updated) released.push(updated)
  }
  if (changed) {
    scheduleSave(current)
    scheduleHoldExpiry(current)
  }
  if (released.length > 0 && !current.building) {
    for (const entry of released) emit({ type: "released", entry })
  }
  return released
}

/**
 * Roll back newly acquired holds for specific items (e.g. when a wait's
 * request aborts right after claiming), leaving any prior holds untouched.
 */
export function releasePendingHoldsForItems(
  itemIds: readonly string[],
  holdId: string
): PendingEntry[] {
  const current = state
  if (!current || itemIds.length === 0 || !VALID_HOLD_ID.test(holdId)) return []
  const nowMs = Date.now()
  const released: PendingEntry[] = []
  let changed = false
  for (const itemId of itemIds) {
    const entry = current.entries.get(itemId)
    const marks = current.marks.items[itemId]
    if (!entry || !marks || marks.heldBy !== holdId) continue
    changed = true
    const updated = releaseHeldEntry(current, itemId, entry, marks, nowMs)
    if (updated) released.push(updated)
  }
  if (changed) {
    scheduleSave(current)
    scheduleHoldExpiry(current)
  }
  if (released.length > 0 && !current.building) {
    for (const entry of released) emit({ type: "released", entry })
  }
  return released
}

/**
 * Items whose turn a session held ended without an answer: lapsed or given
 * back. They are offered to a wait again, with a new revision, as a released
 * hold is, telling no one yet: a caller saves the marks first, then
 * announces them.
 */
export function markPendingItemsReleased(itemIds: readonly string[]): PendingEntry[] {
  const current = state
  if (!current || itemIds.length === 0) return []
  const nowMs = Date.now()
  const released: PendingEntry[] = []
  for (const itemId of itemIds) {
    const entry = current.entries.get(itemId)
    const marks = current.marks.items[itemId]
    if (!entry || !marks) continue
    const updated = releaseHeldEntry(current, itemId, entry, marks, nowMs)
    if (updated) released.push(updated)
  }
  if (released.length > 0) scheduleSave(current)
  return released
}

/** Tell waits of items marked offered again. */
export function announcePendingReleased(released: readonly PendingEntry[]): void {
  const current = state
  if (!current || current.building) return
  for (const entry of released) emit({ type: "released", entry })
}

/**
 * Replies their recipient has seen: read, let go, or handled by its runtime,
 * and what a person was told their agent is asked. They leave the list and
 * stay gone; requests are never settled this way, as only an answer or Done
 * ends a request. Returns the items it closed.
 */
export function settlePendingReplies(itemIds: readonly string[]): PendingEntry[] {
  const current = state
  if (!current) return []
  const at = new Date().toISOString()
  const closed: PendingEntry[] = []
  for (const itemId of itemIds) {
    const entry = current.entries.get(itemId)
    if (
      !entry ||
      (!entry.forAgent &&
        entry.source.kind !== "threadReply" &&
        entry.source.kind !== "commentReply" &&
        entry.source.kind !== "threadRoom")
    )
      continue
    current.marks.settled = { ...current.marks.settled, [itemId]: at }
    const group =
      "annotationId" in entry.source
        ? commentGroup(entry.source.spaceId, entry.source.annotationId)
        : threadGroup(entry.source.location, entry.source.threadId)
    close(current, group, itemId, "withdrawn")
    closed.push(entry)
  }
  if (closed.length > 0) scheduleSave(current)
  return closed
}

/**
 * Write the marks as they stand now, without waiting for a build to finish:
 * what a caller has just changed holds before it goes on.
 */
export async function flushPendingMarks(): Promise<void> {
  const current = state
  if (!current) return
  if (current.saveTimer) clearTimeout(current.saveTimer)
  current.saveTimer = null
  await queueMarksSave(current)
}

/** Write the revisions and marks now, as at shutdown. */
export async function savePendingList(): Promise<void> {
  const current = state
  if (!current) return
  await current.ready
  if (current.saveTimer) clearTimeout(current.saveTimer)
  current.saveTimer = null
  await queueMarksSave(current)
}

// Thread files change through this server's writes and on disk; the list
// follows both. A rescan reads only thread files whose fingerprints changed.
const rescans = new Map<string, Promise<void>>()

function queueThreadRescan(location: ThreadLocation): void {
  const current = state
  if (!current || current.root !== getWorkspaceRoot()) return
  const key = threadLocationKey(location)
  const previous = rescans.get(key) ?? current.ready
  const next = previous
    .then(() => (state === current ? rescanThreadLocation(current, location) : undefined))
    .catch((error: unknown) => {
      console.error("[pending] could not follow a thread change:", logError(error))
    })
  rescans.set(key, next)
  void next.then(() => {
    if (rescans.get(key) === next) rescans.delete(key)
  })
}

onWorkspaceChange((event) => {
  if (event.type === "workspaceReset") {
    if (state?.saveTimer) clearTimeout(state.saveTimer)
    if (state?.holdTimer) clearTimeout(state.holdTimer)
    state = null
    return
  }
  if (event.type === "thread" || event.type === "threadCollectionReconcile") {
    queueThreadRescan(threadEventLocation(event))
  }
  // Moves, deletes and folder changes; a change to file contents names paths.
  if (event.type === "documentCorpus" && !event.paths) {
    noteCommentsMoved(event.spaceId)
  }
})
