import { openShare } from "./space-share-store.ts"
import { guestMessageForReader } from "./thread-guest-message.ts"
import { publishThreadFiles, threadFilesIn } from "./thread-files.ts"
import { noteStorageChange } from "./storage-usage.ts"
import { z } from "zod"
import { withAdmittedRoom } from "./storage-limit.ts"
import { assertSpaceAccess, assertCurrentTeamIdentity, assertWorktableThreadAccess, canAccessWorktableThreads, currentRequestIdentity, canAccessSpace, readableSpaceIds } from "./team-policy.ts";
import {
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises"
import { constants as fsConstants, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { nanoid } from "nanoid"
import type {
  ParticipantRef,
  Thread,
  ThreadFile,
  ThreadLifetimeState,
  ThreadLocation,
  ThreadMessage,
  ThreadOpenAsk,
  ThreadResponseRequest,
  ThreadSummary,
} from "@worktable/types"
import {
  THREAD_AGENTS_KEY,
  threadAgentReplies,
  defaultConversationIdentityId,
  BODY_MENTIONS_KEY,
  threadBodyMentions,
  MENTION_ASKS_KEY,
  TURN_ANSWERS_KEY,
  messageAssignment,
  threadTurnAnswers,
  QUESTIONS_KEY,
  answersProblem,
  threadQuestions,
  type ThreadAnswer,
  type ThreadQuestionSet,
  ROOM_MESSAGES_KEPT,
  PERSON_WORDS_KEPT,
  PERSON_WORDS_KEY,
  ROOM_PERSON_WORDS_KEY,
  THREAD_FILE_LIMIT,
  threadFileHref,
  threadPersonWords,
  ROOM_MESSAGES_KEY,
  threadRoomMessages,
  mentionAsksByMessage,
  messageAsks,
  newMentionAsks,
  PortableThreadSchema,
  prospectiveDefaultConversationIdentities,
  THREAD_LIFETIME_KEY,
  ThreadV3Schema,
  ThreadTitleSchema,
  threadBodyMentionsIdentity,
  threadMentionAsks,
  threadLifetimeChoice,
  threadLocation,
  threadLocationKey,
  uniqueConversationIdentityNames,
  upgradeThreadToV3,
  withReaction,
  withReactions,
} from "@worktable/types"
import { ensureAppDir } from "./app-storage.ts"
import { mapWithConcurrency } from "./bounded-concurrency.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import {
  readFileFingerprint,
  type FileFingerprint,
} from "./file-fingerprint.ts"
import {
  getSpacesBaseDir,
  prepareSuppressedPathReplay,
  suppressPath,
  unsuppressPath,
  withStoreWriteLock,
} from "./store.ts"
import { listSpaces, readSpace } from "./store.ts"
import { hearsEveryone } from "./space-answering.ts"
import { getWorkspaceRoot, workspaceCacheKey } from "./workspace.ts"
import { teamsEnabled } from "./team-database.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { logError } from "./debug-log.ts"
import { newWorktableId } from "./worktable-handle.ts"

/** The most messages a refused post shows of what others wrote since. */
const MOVED_PAGE_SIZE = 20

export type ThreadErrorCode =
  | "ATTACHMENT_UNAVAILABLE"
  | "THREAD_NOT_FOUND"
  | "IDEMPOTENCY_CONFLICT"
  | "THREAD_STORE_INCOMPLETE"
  | "THREAD_SPACE_MISMATCH"
  | "AMBIGUOUS_THREAD_LOCATION"
  | "FORBIDDEN"
  | "TITLE_CONFLICT"
  | "CONVERSATION_MOVED"
  | "ALREADY_ANSWERED"

export class ThreadError extends Error {
  readonly code: ThreadErrorCode
  /** What a caller needs to act on it, returned with the error. */
  readonly details?: Record<string, unknown>

  constructor(
    code: ThreadErrorCode,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message)
    this.name = "ThreadError"
    this.code = code
    if (details) this.details = details
  }
}

export interface AppendThreadMessageInput {
  guestAudience?: string
  /** Written where the thread's guests are named, so it is for them too. */
  forGuests?: true
  guestDelivery?: ThreadMessage["guestDelivery"]
  /** Only new threads accept an explicit creation title. */
  title?: string
  /**
   * A reply's topic for its thread. It names the thread only while the thread
   * still carries its first message's words; a chosen name stays.
   */
  nameIfUnnamed?: string
  author: ParticipantRef
  authorIdentityId?: string
  recipient?: ParticipantRef
  notifyIdentityIds?: string[]
  responseIdentityId?: string | null
  body: string
  idempotencyKey: string
  inReplyTo?: string
  responseTo?: string
  expectsReply?: boolean
  /**
   * The message the writer saw as the one they answer, when nothing names
   * one: in the app, the newest message from someone else above the box.
   */
  answering?: string
  /**
   * The identities a person's body mentions as @Name, notified on top of
   * whom the fields above address.
   */
  mentionedIdentityIds?: readonly string[]
  /**
   * The notified identities its mentions ask, as a person's do: those who may
   * reply here. An agent's mentions only tell.
   */
  mentionAskIdentityIds?: readonly string[]
  /**
   * A person's message that, asking nobody in a room of three or more, is
   * for every agent there to read (preview).
   */
  toRoom?: boolean
  /**
   * The people on the shared Space this thread is in. A person's message that
   * names nobody asks the one of them it answers.
   */
  sharedWith?: ReadonlySet<string>
  /** A person wrote it in the app: its words may be quoted to an agent. */
  writtenInApp?: boolean
  /**
   * The newest message the writer has read here. When others have written
   * since, nothing is saved: the post is refused with what they wrote.
   */
  readThrough?: number
  /**
   * The rest of the turn this reply answers: other messages whose open ask
   * of the writer's identity it answers too, beside the one it names.
   */
  alsoAnswers?: readonly string[]
  /** What the message asks, with its choices. It asks its assigned identity. */
  question?: ThreadQuestionSet
  /** The answers this reply gives to the questions of the message it names. */
  answers?: ThreadAnswer[]
  participants?: ParticipantRef[]
  availableParticipants?: ParticipantRef[]
}

let tmpCounter = 0

/** What a new message adds to its thread, about, under the storage limit. */
function messageBytes(input: AppendThreadMessageInput): number {
  return Buffer.byteLength(JSON.stringify(input))
}

function assertSafeSegment(value: string, label: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value)) {
    throw new ThreadError("THREAD_NOT_FOUND", `Invalid ${label}`)
  }
}

export function normalizeThreadLocation(
  location: ThreadLocation | string
): ThreadLocation {
  return typeof location === "string"
    ? { kind: "space", spaceId: location }
    : location
}

export function threadsDir(locationInput: ThreadLocation | string): string {
  const identity = currentRequestIdentity();
  if (identity) assertCurrentTeamIdentity(identity);
  const location = normalizeThreadLocation(locationInput)
  if (location.kind === "worktable") {
    assertWorktableThreadAccess("read")
    return join(getWorkspaceRoot(), "threads")
  }
  assertSafeSegment(location.spaceId, "space ID")
  assertSpaceAccess(location.spaceId)
  return join(getSpacesBaseDir(), location.spaceId, "threads")
}

export function threadPath(
  location: ThreadLocation | string,
  threadId: string
): string {
  assertSafeSegment(threadId, "thread ID")
  return join(threadsDir(location), `${threadId}.json`)
}

function threadMutationLockPath(
  locationInput: ThreadLocation | string,
  threadId: string
): string {
  const location = normalizeThreadLocation(locationInput)
  return join(
    ensureAppDir(),
    "thread-locks",
    workspaceCacheKey(),
    location.kind === "space" ? location.spaceId : "worktable",
    `${threadId}.lock`
  )
}

function withThreadMutationLock<T>(
  location: ThreadLocation | string,
  threadId: string,
  operation: () => Promise<T>,
  /** Where the change lands, when the lock is a shared namespace. */
  target: ThreadLocation | string = location
): Promise<T> {
  const lockPath = threadMutationLockPath(location, threadId)
  return withStoreWriteLock(lockPath, () =>
    withCrossProcessLock(lockPath, { label: `Thread ${threadId}` }, () => {
      const resolved = normalizeThreadLocation(target);
      if (resolved.kind === "space") assertSpaceAccess(resolved.spaceId, "edit");
      else assertWorktableThreadAccess("edit");
      return operation();
    })
  )
}

function titleFromBody(body: string): string {
  const firstLine = body
    .split(/\r?\n/, 1)[0]
    ?.replace(/^#{1,6}\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_`~]/g, "")
    .replace(/&#(38|64|91|93|92|42|95|96|60|62|126);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, " ")
    .trim()
  const title = firstLine || "New thread"
  if (title.length <= 72) return title
  const clipped = title.slice(0, 71)
  const lastWordBoundary = clipped.lastIndexOf(" ")
  return `${
    lastWordBoundary > 0
      ? clipped.slice(0, lastWordBoundary).trimEnd()
      : clipped
  }…`
}

// Keep owned naming state separate from arbitrary portable metadata. Unknown
// values (including future versions) remain readable and are never overwritten.
const TITLE_STATE_KEY = "worktable.threadTitle"
const TitleStateSchema = z.object({
  version: z.literal(1),
  source: z.enum(["message", "named"]),
  creationTitle: ThreadTitleSchema.optional(),
}).passthrough()

function titleState(thread: Thread) {
  return TitleStateSchema.safeParse(thread[TITLE_STATE_KEY]).data
}

function hasAutomaticTitle(thread: Thread): boolean {
  if (thread.title !== titleFromBody(thread.messages[0]!.body)) return false
  return (
    thread[TITLE_STATE_KEY] === undefined ||
    titleState(thread)?.source === "message"
  )
}

/** Whether a person or agent named the thread, rather than its first message. */
export function threadTitleChosen(thread: Thread): boolean {
  return !hasAutomaticTitle(thread)
}

/** The thread under a name someone chose. */
function withChosenTitle(thread: Thread, title: string): Thread {
  const state = titleState(thread)
  return {
    ...thread,
    title,
    ...(thread[TITLE_STATE_KEY] === undefined || state
      ? { [TITLE_STATE_KEY]: { ...state, version: 1, source: "named" } }
      : {}),
  }
}

async function writeThreadWithFiles(thread: Thread, owner: string, files: ThreadFile[]) {
  if (files.length > THREAD_FILE_LIMIT)
    throw new ThreadError(
      "ATTACHMENT_UNAVAILABLE",
      `Attach up to ${THREAD_FILE_LIMIT} files at a time.`
    )
  const unavailable = await publishThreadFiles(
    threadsDir(threadLocation(thread)),
    thread.id,
    owner,
    files,
    () => writeThreadFile(thread)
  )
  if (unavailable)
    throw new ThreadError(
      "ATTACHMENT_UNAVAILABLE",
      "An upload expired or is unavailable. Remove it and attach the file again.",
      { unavailableAttachmentIds: unavailable }
    )
}

async function writeThreadFile(thread: Thread): Promise<void> {
  const parsed = ThreadV3Schema.parse(thread)
  const location = threadLocation(parsed)
  const path = threadPath(location, parsed.id)
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${tmpCounter++}`
  const serialized = `${JSON.stringify(parsed, null, 2)}\n`
  suppressPath(path)
  suppressPath(tmp)
  prepareSuppressedPathReplay(path, async () => {
    try {
      if ((await readFile(path, "utf8")) === serialized) return
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    notifyWorkspaceChange({
      type: "thread",
      location,
      ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
      threadId: parsed.id,
    })
  })
  try {
    try {
      const current = PortableThreadSchema.parse(
        JSON.parse(await readFile(path, "utf8"))
      )
      if (current.version < 3) {
        await copyFile(
          path,
          `${path}.v${current.version}.bak`,
          fsConstants.COPYFILE_EXCL
        ).catch((error) => {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
        })
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    await writeFile(tmp, serialized, "utf8")
    await rename(tmp, path)
    noteStorageChange(path)
  } finally {
    setTimeout(() => {
      unsuppressPath(path)
      unsuppressPath(tmp)
    }, 200)
  }
}

// What a thread file keeps for the server alone: who people's mentions asked,
// which messages were the room's or a person's own words, and which asks a
// reply answered in its turn. A page shows each message's asks through its
// activity, never the thread's whole history.
const SERVER_THREAD_KEYS = [
  MENTION_ASKS_KEY,
  BODY_MENTIONS_KEY,
  ROOM_MESSAGES_KEY,
  ROOM_PERSON_WORDS_KEY,
  PERSON_WORDS_KEY,
  TURN_ANSWERS_KEY,
  QUESTIONS_KEY,
] as const

/** A message as a reader sees it: an assignment its asker's turn answered reads as answered. */
export function messageForClient<Message extends ThreadMessage>(
  thread: Thread,
  message: Message,
  readerIsAgent = false
): Message {
  message = guestMessageForReader(message, readerIsAgent)
  const assignment = messageAssignment(thread, message)
  // An agent reads the questions in the message's words.
  const question = readerIsAgent ? undefined : questionsOf(thread)[message.id]
  return assignment === message.responseRequest && !question
    ? message
    : {
        ...message,
        ...(assignment ? { responseRequest: assignment } : {}),
        ...(question ? { question } : {}),
      }
}

// Read once per thread as it stands: a change makes a new thread object.
const questionRecords = new WeakMap<Thread, Record<string, ThreadQuestionSet>>()

function questionsOf(thread: Thread): Record<string, ThreadQuestionSet> {
  let questions = questionRecords.get(thread)
  if (!questions) {
    questions = threadQuestions(thread)
    questionRecords.set(thread, questions)
  }
  return questions
}

/** The asks these messages still wait on, by message and identity. */
export function threadOpenAsks(
  thread: Thread,
  messages: readonly ThreadMessage[] = thread.messages
): ThreadOpenAsk[] {
  const mentions = mentionAsksByMessage(thread)
  return messages.flatMap((message) =>
    messageAsks(thread, message, mentions)
      .filter((ask) => ask.status === "open")
      .map((ask) => ({ messageId: message.id, identityId: ask.identityId }))
  )
}

/**
 * A thread as a reader sees it, over the API or the socket: without the
 * server's own keys, and with each message as {@link messageForClient} shows
 * it. `messages` narrows it to a page.
 */
export function threadForClient(
  thread: Thread,
  messages: readonly ThreadMessage[] = thread.messages,
  readerIsAgent = false
): Thread {
  const shown: Record<string, unknown> & Thread = { ...thread }
  for (const key of SERVER_THREAD_KEYS) delete shown[key]
  if (!stoppedThreadAgents(thread)) delete shown[THREAD_AGENTS_KEY]
  return {
    ...shown,
    messages: messages.map((message) => messageForClient(thread, message, readerIsAgent)),
  }
}

export async function readThread(
  locationInput: ThreadLocation | string,
  threadId: string
): Promise<Thread> {
  const location = normalizeThreadLocation(locationInput)
  const path = threadPath(location, threadId)
  try {
    const parsed = PortableThreadSchema.safeParse(
      JSON.parse(await readFile(path, "utf8"))
    )
    if (!parsed.success) {
      throw new Error(
        `Invalid thread file ${threadLocationKey(location)}/${threadId}: ${parsed.error.message}`
      )
    }
    const thread = upgradeThreadToV3(parsed.data)
    if (
      threadLocationKey(threadLocation(thread)) !==
        threadLocationKey(location) ||
      thread.id !== threadId
    ) {
      throw new ThreadError(
        "THREAD_SPACE_MISMATCH",
        `Thread ${threadId} does not belong to ${threadLocationKey(location)}`
      )
    }
    return thread
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new ThreadError("THREAD_NOT_FOUND", `Thread not found: ${threadId}`)
    }
    throw error
  }
}

/** A message that asks one conversation identity for a response. */
export interface ThreadRequestDigest {
  messageId: string
  authorMemberId: string
  createdAt: string
  responseRequest: ThreadResponseRequest
  /** When the message that answered the request is in the thread. */
  repliedAt?: string
  /** The whole message while its request is open, for Pending. */
  openMessage?: ThreadMessage
  /** A person wrote it in the app: its words may be quoted unasked. */
  personWords: boolean
  question?: ThreadQuestionSet
}

/**
 * A reply its answered author has not yet answered or reacted to, as far
 * as the thread file says. Reading it and Done are kept by the pending list.
 */
export interface ThreadReplyDigest {
  /** The reply. */
  message: ThreadMessage
  /** The member told of it: the answered message's author. */
  memberId: string
  identityId: string
  /** A person wrote it in the app, so its words may be quoted (rooms). */
  personWords?: boolean
}

/**
 * What lists, Pending, participant lookups and delivery reconciliation need
 * from one thread file, derived once per version of the file.
 */
export interface ThreadDigest {
  summary: ThreadSummary
  /** Messages with a response request, oldest first. */
  requests: ThreadRequestDigest[]
  /** Replies that still tell their answered author, oldest first. */
  replies: ThreadReplyDigest[]
  /**
   * A person's messages to the room, naming nobody, that each agent in the
   * thread has yet to read: one per agent, oldest first.
   */
  rooms: ThreadReplyDigest[]
  /** `idempotencyMatchKey` of every message. */
  idempotencyKeys: ReadonlySet<string>
}

export interface ThreadDigestScan {
  /** Newest first. */
  threads: ThreadDigest[]
  /** False when a thread file could not be read. */
  complete: boolean
  /** Locations this scan covered; on a team, only those the caller can read. */
  locations: ThreadLocation[]
  /**
   * Names the exact file versions the scan used: two scans with equal stamps
   * returned equal digests.
   */
  stamp: string
}

interface CachedThreadFile {
  /** Fingerprint of the file when it was read. */
  key: string
  /** Changed too recently for an equal fingerprint to prove equal content. */
  racy: boolean
  /** Unique per read, so a stamp changes whenever any file is read again. */
  read: number
  digest: ThreadDigest | null
}

// Parsed thread files, per threads directory, kept while their fingerprints
// match. Lists and Pending then cost a stat per file and a parse per changed
// file, and writes from any process are seen on the next read. The cache is
// disposable: dropping it only costs the next scan a full read.
// WORKTABLE_MODEL=0 turns it off.
const threadFiles = new Map<string, Map<string, CachedThreadFile>>()
let threadFilesRoot: string | undefined
let threadFileReads = 0

function threadFilesTrusted(): boolean {
  return process.env["WORKTABLE_MODEL"] !== "0"
}

function idempotencyMatchKey(authorMemberId: string, key: string): string {
  return `${authorMemberId}\0${key}`
}

/**
 * The identity a message is a reply to, so it is told of it: the author of
 * the message it answers. A message that asks someone else is for them, not
 * a reply, unless it names the answered message.
 */
export function repliedIdentity(
  thread: Thread,
  message: Thread["messages"][number],
  mentions?: ReturnType<typeof mentionAsksByMessage>
): string | undefined {
  const answers = message.answers
  if (!answers) return undefined
  if (agentIdentity(thread, answers.identityId) && !threadAgentMessageAllowed(thread, message)) return undefined
  if (message.inReplyTo === answers.messageId) return answers.identityId
  const asksOthers = messageAsks(thread, message, mentions).some(
    (ask) => ask.identityId !== answers.identityId
  )
  return asksOthers ? undefined : answers.identityId
}

/**
 * The agents a person's message to the room is for, each as its default
 * active identity: every agent member but the author, and in a shared Space
 * only the ones that answer there for someone else.
 */
export function roomReaders(
  thread: Thread,
  authorId: string
): Array<{ memberId: string; identityId: string }> {
  const location = threadLocation(thread)
  const hears =
    location.kind === "space"
      ? hearsEveryone(location.spaceId, authorId)
      : () => true
  return thread.members.flatMap((member) => {
    if (member.kind !== "agent" || member.id === authorId || !hears(member.id))
      return []
    const active = thread.identities.filter(
      (identity) => identity.memberId === member.id && identity.status === "active"
    )
    const identity = active.find((candidate) => candidate.default) ?? active[0]
    return identity ? [{ memberId: member.id, identityId: identity.id }] : []
  })
}

/**
 * The agents still to read a person's message to the room, by what the
 * thread shows: none once an agent has answered it, and none who wrote in
 * the thread after it or reacted to it.
 */
export function roomReadersWaiting(
  thread: Thread,
  message: ThreadMessage
): Array<{ memberId: string; identityId: string }> {
  if (!threadAgentMessageAllowed(thread, message)) return []
  const later = thread.messages.filter(
    (candidate) => candidate.sequence > message.sequence
  )
  const agents = new Set(
    thread.members.flatMap((member) => (member.kind === "agent" ? [member.id] : []))
  )
  if (
    later.some(
      (candidate) =>
        agents.has(candidate.authorMemberId) &&
        (candidate.inReplyTo === message.id ||
          candidate.answers?.messageId === message.id)
    )
  )
    return []
  return roomReaders(thread, message.authorMemberId).filter(
    (reader) =>
      !later.some((candidate) => candidate.authorMemberId === reader.memberId) &&
      !message.reactions?.some((reaction) => reaction.by === reader.memberId)
  )
}

/** A stop applies only while this Space is shared. */
export function stoppedThreadAgents(thread: Thread) {
  const location = threadLocation(thread)
  const state = threadAgentReplies(thread)
  return state?.stopped && location.kind === "space" && openShare(location.spaceId)
    ? state
    : undefined
}

/** Old waiting lines never start again, including words written while stopped. */
export function threadAgentMessageAllowed(thread: Thread, message: ThreadMessage): boolean {
  return !stoppedThreadAgents(thread) &&
    message.sequence > (threadAgentReplies(thread)?.through ?? 0)
}

function agentIdentity(thread: Thread, identityId: string): boolean {
  const identity = thread.identities.find((one) => one.id === identityId)
  return thread.members.some((member) => member.id === identity?.memberId && member.kind === "agent")
}

export function assertThreadAgentsReply(thread: Thread): void {
  const stopped = stoppedThreadAgents(thread)
  if (!stopped) return
  const name = thread.members.find((member) => member.id === stopped.by)?.name ?? "Someone"
  throw new ThreadError("FORBIDDEN", `${name} stopped the agents in this thread. Do not post here until a person lets agents reply again.`)
}

/** People control this under the same lock as posting, withdrawing asks atomically. */
export async function setThreadAgentsStopped(
  location: ThreadLocation,
  threadId: string,
  actor: ParticipantRef,
  stopped: boolean
): Promise<Thread> {
  if (actor.kind !== "human") throw new ThreadError("FORBIDDEN", "Only a person can stop or let agents reply.")
  return persistThreadMutation(location, threadId, (thread, now) => {
    if (location.kind !== "space" || !openShare(location.spaceId))
      throw new ThreadError("FORBIDDEN", "This Space is not shared.")
    if (Boolean(stoppedThreadAgents(thread)) === stopped) return thread
    const prepared = threadWithParticipants(thread, [actor], now)
    const withdrawn = stopped
      ? withThreadRequestsWithdrawn(prepared, new Set(thread.members
          .filter((member) => member.kind === "agent")
          .map((member) => member.id)), now)
      : prepared
    return {
      ...withdrawn,
      [THREAD_AGENTS_KEY]: { stopped, by: actor.id, at: now, through: thread.messages.at(-1)?.sequence ?? 0 },
      revision: thread.revision + 1,
      updatedAt: now,
    }
  })
}

function digestThread(thread: Thread): ThreadDigest {
  const byId = new Map(thread.messages.map((message) => [message.id, message]))
  const requests: ThreadRequestDigest[] = []
  const mentions = mentionAsksByMessage(thread)
  const personWords = new Set(threadPersonWords(thread))
  for (const message of thread.messages) {
    // Its assigned request, and each identity a person's mention asked.
    for (const responseRequest of messageAsks(thread, message, mentions)) {
      if (responseRequest.status === "open" && agentIdentity(thread, responseRequest.identityId) && stoppedThreadAgents(thread)) continue
      const reply = responseRequest.respondedBy
        ? byId.get(responseRequest.respondedBy)
        : undefined
      requests.push({
        messageId: message.id,
        authorMemberId: message.authorMemberId,
        createdAt: message.createdAt,
        responseRequest,
        ...(reply ? { repliedAt: reply.createdAt } : {}),
        ...(responseRequest.status === "open" ? { openMessage: message } : {}),
        personWords: personWords.has(message.id),
        ...(questionsOf(thread)[message.id]
          ? { question: questionsOf(thread)[message.id] }
          : {}),
      })
    }
  }
  // A reply stops telling its author once they write in the thread after it
  // or read it (the pending list's read marks).
  const replies: ThreadReplyDigest[] = []
  const lastWrote = new Map<string, number>()
  thread.messages.forEach((message, index) =>
    lastWrote.set(message.authorMemberId, index)
  )
  thread.messages.forEach((message, index) => {
    const repliedTo = repliedIdentity(thread, message, mentions)
    if (!repliedTo) return
    const identity = thread.identities.find(
      (candidate) => candidate.id === repliedTo
    )
    if (!identity) return
    // Writing after it ends it; a reaction clears nothing.
    if ((lastWrote.get(identity.memberId) ?? -1) > index) return
    replies.push({ message, memberId: identity.memberId, identityId: identity.id })
  })
  // A person's message to a room of three or more that asks nobody is for
  // every agent there to read, until one of them answers it, or each writes
  // in the thread after it or reacts to it.
  const rooms: ThreadReplyDigest[] = []
  if (thread.members.length > 2) {
    const roomMessages = new Set(threadRoomMessages(thread))
    const agents = new Set(
      thread.members.flatMap((member) => (member.kind === "agent" ? [member.id] : []))
    )
    const answeredByAgent = new Set(
      thread.messages.flatMap((message) =>
        agents.has(message.authorMemberId)
          ? [message.inReplyTo, message.answers?.messageId].filter(
              (id): id is string => id !== undefined
            )
          : []
      )
    )
    thread.messages.forEach((message, index) => {
      const author = thread.members.find(
        (member) => member.id === message.authorMemberId
      )
      if (author?.kind !== "human" || !roomMessages.has(message.id) || !threadAgentMessageAllowed(thread, message)) return
      if (answeredByAgent.has(message.id)) return
      // One whose message it answers is told of that reply instead.
      const answered = thread.identities.find(
        (identity) => identity.id === message.answers?.identityId
      )?.memberId
      for (const reader of roomReaders(thread, author.id)) {
        if (reader.memberId === answered) continue
        if ((lastWrote.get(reader.memberId) ?? -1) > index) continue
        if (message.reactions?.some((reaction) => reaction.by === reader.memberId))
          continue
        rooms.push({
          message,
          ...reader,
          personWords: personWords.has(message.id),
        })
      }
    })
  }
  return {
    summary: summarizeThread(thread),
    requests,
    replies,
    rooms,
    idempotencyKeys: new Set(
      thread.messages.map((message) =>
        idempotencyMatchKey(message.authorMemberId, message.idempotencyKey)
      )
    ),
  }
}

function newestFirst(a: ThreadDigest, b: ThreadDigest): number {
  return b.summary.updatedAt.localeCompare(a.summary.updatedAt)
}

/** Digests of every thread in one location. */
export async function scanThreadDigests(
  locationInput: ThreadLocation | string
): Promise<ThreadDigestScan> {
  const location = normalizeThreadLocation(locationInput)
  const dir = threadsDir(location)
  const root = getWorkspaceRoot()
  if (threadFilesRoot !== root) {
    threadFiles.clear()
    threadFilesRoot = root
  }
  let names: string[]
  try {
    names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== "ENOENT" && code !== "ENOTDIR") throw error
    threadFiles.delete(dir)
    return {
      threads: [],
      complete: true,
      stamp: `${dir}:`,
      locations: [normalizeThreadLocation(location)],
    }
  }
  const shareKey = location.kind === "space" ? openShare(location.spaceId)?.id ?? "" : ""
  const previous = threadFiles.get(dir)
  // An entry that could not be read is never trusted, and its new read
  // number keeps a scan that missed it from sharing a stamp with any other.
  const unreadable = (): CachedThreadFile => ({
    key: "",
    racy: true,
    read: (threadFileReads += 1),
    digest: null,
  })
  const files = await mapWithConcurrency(names, 8, async (name) => {
    const threadId = name.slice(0, -".json".length)
    // Stat before reading: a write that lands in between leaves an older
    // fingerprint, so the next scan reads the file again.
    let fingerprint: FileFingerprint | null
    try {
      fingerprint = await readFileFingerprint(join(dir, name))
    } catch (error) {
      console.error(`[threads] skipping unreadable thread ${threadId}:`, logError(error))
      return [name, unreadable()] as const
    }
    // Removed since the listing.
    if (!fingerprint) return [name, unreadable()] as const
    const cached = previous?.get(name)
    if (
      cached &&
      !cached.racy &&
      cached.key === `${fingerprint.key}:${shareKey}` &&
      threadFilesTrusted()
    ) {
      return [name, cached] as const
    }
    let digest: ThreadDigest | null = null
    try {
      digest = digestThread(await readThread(location, threadId))
    } catch (error) {
      // Report each version of an unreadable file once.
      if (cached?.digest !== null || cached.key !== `${fingerprint.key}:${shareKey}`) {
        console.error(
          `[threads] skipping unreadable thread ${threadId}:`,
          logError(error)
        )
      }
    }
    const read: CachedThreadFile = {
      key: `${fingerprint.key}:${shareKey}`,
      racy: fingerprint.racy,
      read: (threadFileReads += 1),
      digest,
    }
    return [name, read] as const
  })
  const current = new Map(files)
  threadFiles.set(dir, current)
  const threads: ThreadDigest[] = []
  const reads: number[] = []
  for (const file of current.values()) {
    reads.push(file.read)
    if (file.digest) threads.push(file.digest)
  }
  return {
    threads: threads.sort(newestFirst),
    complete: threads.length === names.length,
    stamp: `${dir}:${reads.join(",")}`,
    locations: [normalizeThreadLocation(location)],
  }
}

/**
 * Digests of every thread, in the root and every Space. `spaces` is the
 * current Space list; directories of Spaces no longer in it leave the cache.
 */
export async function scanAllThreadDigests(
  spaces?: Array<{ id: string }>
): Promise<ThreadDigestScan> {
  const locations: ThreadLocation[] = [
    ...(canAccessWorktableThreads("read") ? [{ kind: "worktable" as const }] : []),
    ...(spaces ?? (await listSpaces())).map(
      (space): ThreadLocation => ({ kind: "space", spaceId: space.id })
    ),
  ]
  const scans = await Promise.all(
    locations.map((location) => scanThreadDigests(location))
  )
  // A team member's scan, or that of an agent kept to some Spaces, covers
  // only the Spaces they can read, so it keeps others' cached directories
  // unless the directory is gone.
  const identity = currentRequestIdentity()
  const partial = Boolean(
    identity && (teamsEnabled() || readableSpaceIds(identity) !== null)
  )
  const scanned = new Set(locations.map((location) => threadsDir(location)))
  for (const dir of threadFiles.keys()) {
    if (!scanned.has(dir) && (!partial || !existsSync(dir))) {
      threadFiles.delete(dir)
    }
  }
  return {
    threads: scans.flatMap((scan) => scan.threads).sort(newestFirst),
    complete: scans.every((scan) => scan.complete),
    stamp: scans.map((scan) => scan.stamp).join("\n"),
    locations,
  }
}

/** Threads in a location with a message by this author under this key. */
async function threadsWithIdempotencyKey(
  location: ThreadLocation | string,
  authorMemberId: string,
  idempotencyKey: string
): Promise<Thread[]> {
  const scan = await scanThreadDigests(location)
  if (!scan.complete) {
    throw new ThreadError(
      "THREAD_STORE_INCOMPLETE",
      "Thread creation is temporarily unavailable while a portable thread file is unreadable; retry after the file write completes"
    )
  }
  const key = idempotencyMatchKey(authorMemberId, idempotencyKey)
  const threads: Thread[] = []
  for (const digest of scan.threads) {
    if (!digest.idempotencyKeys.has(key)) continue
    try {
      threads.push(await readThread(location, digest.summary.id))
    } catch (error) {
      if (error instanceof ThreadError && error.code === "THREAD_NOT_FOUND") {
        continue
      }
      throw error
    }
  }
  return threads
}

async function threadFileExists(
  location: ThreadLocation,
  threadId: string
): Promise<boolean> {
  try {
    await stat(threadPath(location, threadId))
    return true
  } catch (error) {
    if (error instanceof ThreadError && error.code === "THREAD_NOT_FOUND") {
      return false
    }
    const code = (error as NodeJS.ErrnoException).code
    if (code === "ENOENT" || code === "ENOTDIR") return false
    throw error
  }
}

/**
 * The locations the caller may read that hold a thread: a stat per location
 * finds the file, and only a Space that has it is checked the way
 * listSpaces would. No thread file is read.
 */
async function threadLocationsOf(threadId: string): Promise<ThreadLocation[]> {
  let spaceIds: string[] = []
  try {
    spaceIds = (await readdir(getSpacesBaseDir(), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && canAccessSpace(entry.name))
      .map((entry) => entry.name)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const candidates: ThreadLocation[] = [
    ...(canAccessWorktableThreads("read") ? [{ kind: "worktable" as const }] : []),
    ...spaceIds.map((spaceId): ThreadLocation => ({ kind: "space", spaceId })),
  ]
  const present = await Promise.all(
    candidates.map((location) => threadFileExists(location, threadId))
  )
  const locations: ThreadLocation[] = []
  for (const [index, location] of candidates.entries()) {
    if (!present[index]) continue
    if (
      location.kind === "space" &&
      (await readSpace(location.spaceId)).data?.id !== location.spaceId
    ) {
      continue
    }
    locations.push(location)
  }
  return locations
}

/** Whether the caller may read a thread with this id here, without reading it. */
export async function threadExists(threadId: string): Promise<boolean> {
  return (await threadLocationsOf(threadId)).length > 0
}

export async function findThread(
  threadId: string,
  preferredLocation?: ThreadLocation | string
): Promise<Thread> {
  if (preferredLocation) return readThread(preferredLocation, threadId)
  let match: Thread | undefined
  for (const location of await threadLocationsOf(threadId)) {
    try {
      const candidate = await readThread(location, threadId)
      if (match) {
        throw new ThreadError(
          "AMBIGUOUS_THREAD_LOCATION",
          `Thread ${threadId} exists in more than one location; provide location`
        )
      }
      match = candidate
    } catch (error) {
      if (
        !(error instanceof ThreadError) ||
        error.code !== "THREAD_NOT_FOUND"
      ) {
        throw error
      }
    }
  }
  if (match) return match
  throw new ThreadError("THREAD_NOT_FOUND", `Thread not found: ${threadId}`)
}

function defaultIdentityForMember(
  thread: Thread,
  memberId: string,
  options: { requireActive?: boolean } = {}
): Thread["identities"][number] | undefined {
  const requireActive = options.requireActive ?? true
  return thread.identities.find(
    (identity) =>
      identity.memberId === memberId &&
      identity.default &&
      (!requireActive || identity.status === "active")
  )
}

function messageTargetMemberIds(
  thread: Thread,
  message: ThreadMessage
): string[] {
  const creationIntent = messageCreationIntent(message)
  const identityIds = new Set([
    ...creationIntent.notifyIdentityIds,
    ...(creationIntent.responseIdentityId
      ? [creationIntent.responseIdentityId]
      : []),
  ])
  return [
    ...new Set(
      thread.identities
        .filter((identity) => identityIds.has(identity.id))
        .map((identity) => identity.memberId)
    ),
  ]
}

function messageCreationIntent(message: ThreadMessage): {
  notifyIdentityIds: string[]
  responseIdentityId: string | null
} {
  return (
    message.creationIntent ?? {
      notifyIdentityIds: message.notifyIdentityIds,
      responseIdentityId: message.responseRequest?.identityId ?? null,
    }
  )
}

/**
 * Whom a person's post naming members only in its body was addressed to: the
 * member it asked, when it was inferred to ask one, never one it mentioned.
 */
function mentionRetryRecipient(
  thread: Thread,
  message: ThreadMessage
): ParticipantRef | undefined {
  const asked = messageCreationIntent(message).responseIdentityId
  const memberId = thread.identities.find((identity) => identity.id === asked)
    ?.memberId
  return thread.members.find((member) => member.id === memberId)
}

function messageRecipientForRetry(
  thread: Thread,
  message: ThreadMessage,
  authorMemberId: string
): ParticipantRef | undefined {
  const targetMemberIds = messageTargetMemberIds(thread, message)
  if (targetMemberIds.length === 1) {
    return thread.members.find((member) => member.id === targetMemberIds[0])
  }
  if (targetMemberIds.length > 1) return undefined
  // An empty recorded intent stays unaddressed as membership changes.
  // Older messages without it still use the legacy two-member fallback.
  if (message.creationIntent) return undefined

  const otherMembers = thread.members.filter(
    (member) => member.id !== authorMemberId
  )
  return otherMembers.length === 1 ? otherMembers[0] : undefined
}

function resolvedIntent(
  thread: Thread,
  input: AppendThreadMessageInput,
  options: { requireActive?: boolean } = {}
): {
  authorIdentityId: string
  notifyIdentityIds: string[]
  responseIdentityId?: string
} {
  const requireActive = options.requireActive ?? true
  const authorIdentity = input.authorIdentityId
    ? thread.identities.find(
        (identity) =>
          identity.id === input.authorIdentityId &&
          identity.memberId === input.author.id &&
          (!requireActive || identity.status === "active")
      )
    : defaultIdentityForMember(thread, input.author.id, { requireActive })
  if (!authorIdentity) {
    throw new ThreadError(
      "FORBIDDEN",
      "The authenticated member has no active conversation identity in this thread"
    )
  }
  const recipientIdentity = input.recipient
    ? defaultIdentityForMember(thread, input.recipient.id, { requireActive })
    : undefined
  if (input.recipient && !recipientIdentity) {
    throw new ThreadError(
      "FORBIDDEN",
      "The recipient has no active conversation identity in this thread"
    )
  }
  const requestedNotifyIdentityIds = [
    ...(input.notifyIdentityIds ?? []),
    ...(input.mentionedIdentityIds ?? []),
  ]
  const responseIdentityId =
    input.responseIdentityId === null
      ? undefined
      : (input.responseIdentityId ??
        (recipientIdentity && (input.expectsReply ?? true)
          ? recipientIdentity.id
          : undefined))
  const notifyIdentityIds = [...new Set(requestedNotifyIdentityIds)].filter(
    (identityId) => identityId !== responseIdentityId
  )
  if (requireActive) {
    assertNotAskingItsAuthor(thread.identities, responseIdentityId, input.author.id)
    const memberIds = new Set(thread.members.map((member) => member.id))
    for (const identityId of [
      ...requestedNotifyIdentityIds,
      ...(responseIdentityId ? [responseIdentityId] : []),
    ]) {
      const identity = thread.identities.find(
        (candidate) => candidate.id === identityId
      )
      if (
        !identity ||
        identity.status !== "active" ||
        !memberIds.has(identity.memberId)
      ) {
        throw new ThreadError(
          "FORBIDDEN",
          `Conversation identity is not active in this thread: ${identityId}`
        )
      }
    }
  }
  if (requireActive) {
    for (const identityId of notifyIdentityIds) {
      const identity = thread.identities.find(
        (candidate) => candidate.id === identityId
      )
      if (identity && !threadBodyMentionsIdentity(input.body, identity.name)) {
        throw new ThreadError(
          "FORBIDDEN",
          `A passive mention of ${identity.name} must appear in the message body as @${identity.name}`
        )
      }
    }
  }
  return {
    authorIdentityId: authorIdentity.id,
    notifyIdentityIds,
    ...(responseIdentityId ? { responseIdentityId } : {}),
  }
}

/**
 * A member never asks itself for a reply. Every surface of a shared sign-in
 * is one member, so a request "to ChatGPT" from ChatGPT would wake whichever
 * surface answers first, not the agent the author meant.
 */
function assertNotAskingItsAuthor(
  identities: Thread["identities"],
  responseIdentityId: string | undefined,
  authorMemberId: string
): void {
  if (!responseIdentityId) return
  const target = identities.find((identity) => identity.id === responseIdentityId)
  if (target?.memberId === authorMemberId) {
    throw new ThreadError(
      "FORBIDDEN",
      "A message cannot ask its own author for a reply. Address the member who should answer."
    )
  }
}

function responseTargetForMessage(
  thread: Thread,
  messageId: string
): string | undefined {
  return (
    thread.messages.find(
      (source) => source.responseRequest?.respondedBy === messageId
    )?.id ??
    threadMentionAsks(thread).find((ask) => ask.respondedBy === messageId)
      ?.messageId
  )
}

/**
 * A person's reply that named no message was recorded as answering the newest
 * request waiting on them, so its retry names none either.
 */
function answeredWaitingRequest(
  thread: Thread,
  message: ThreadMessage,
  input: AppendThreadMessageInput
): boolean {
  return (
    input.author.kind === "human" &&
    input.responseTo === undefined &&
    input.inReplyTo === undefined &&
    message.inReplyTo !== undefined &&
    responseTargetForMessage(thread, message.id) === message.inReplyTo
  )
}

function responseTargetMatchesRetry(
  thread: Thread,
  message: ThreadMessage,
  input: AppendThreadMessageInput
): boolean {
  const recordedTarget = responseTargetForMessage(thread, message.id)
  return (
    recordedTarget === input.responseTo ||
    (input.responseTo === undefined &&
      input.inReplyTo !== undefined &&
      recordedTarget === input.inReplyTo)
  )
}

function sameIdentitySet(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false
  const sortedRight = [...right].sort()
  return [...left].sort().every((value, index) => value === sortedRight[index])
}

function sameMessageIntent(
  thread: Thread,
  message: ThreadMessage,
  input: AppendThreadMessageInput
): boolean {
  const intent = resolvedIntent(thread, input, { requireActive: false })
  const creationIntent = messageCreationIntent(message)
  const replyTarget = input.responseTo ?? input.inReplyTo
  return (
    message.authorMemberId === input.author.id &&
    message.authorIdentityId === intent.authorIdentityId &&
    message.body === input.body &&
    // Kept private by what it answers, it was sent without an audience.
    (input.author.kind !== "human" ||
      (input.guestAudience === undefined && !input.forGuests) ||
      thread.guestAudience?.[message.id] === input.guestAudience) &&
    (message.sequence !== 1 || titleState(thread)?.creationTitle === input.title) &&
    ((message.inReplyTo === replyTarget &&
      responseTargetMatchesRetry(thread, message, input)) ||
      answeredWaitingRequest(thread, message, input)) &&
    sameIdentitySet(
      creationIntent.notifyIdentityIds,
      intent.notifyIdentityIds
    ) &&
    (creationIntent.responseIdentityId ?? undefined) ===
      intent.responseIdentityId
  )
}

function idempotencyMatch(
  thread: Thread,
  input: AppendThreadMessageInput
): ThreadMessage | null {
  const existing = thread.messages.find(
    (message) =>
      message.authorMemberId === input.author.id &&
      message.idempotencyKey === input.idempotencyKey
  )
  if (!existing) return null
  if (!sameMessageIntent(thread, existing, input)) {
    throw new ThreadError(
      "IDEMPOTENCY_CONFLICT",
      `Idempotency key "${input.idempotencyKey}" was already used for different thread content`
    )
  }
  return existing
}

export interface ThreadCreationRetryInput extends Omit<
  AppendThreadMessageInput,
  "recipient"
> {
  to?: string
}

export interface ThreadAppendRetryInput extends Omit<
  AppendThreadMessageInput,
  "recipient"
> {
  to?: string
}

export function findThreadAppendRetry(
  thread: Thread,
  input: ThreadAppendRetryInput
): {
  thread: Thread
  message: ThreadMessage
  recipient?: ParticipantRef
  created: false
} | null {
  const existing = thread.messages.find(
    (message) =>
      message.authorMemberId === input.author.id &&
      message.idempotencyKey === input.idempotencyKey
  )
  if (!existing) return null

  const hasExplicitTargets =
    input.notifyIdentityIds !== undefined ||
    input.responseIdentityId !== undefined
  const recipientNeedle = input.to?.trim().toLocaleLowerCase()
  const recipient = hasExplicitTargets
    ? undefined
    : input.to
      ? thread.members.find(
          (member) => member.id === input.to ||
            member.name.toLocaleLowerCase() === recipientNeedle
        )
      : input.mentionedIdentityIds?.length
        ? mentionRetryRecipient(thread, existing)
        : messageRecipientForRetry(thread, existing, input.author.id)
  const intendedRecipient = hasExplicitTargets
    ? true
    : input.to
      ? recipient &&
        (recipient.id === input.to ||
          recipient.name.toLocaleLowerCase() === recipientNeedle)
      : true

  if (
    !intendedRecipient ||
    !sameMessageIntent(thread, existing, { ...input, recipient })
  ) {
    throw new ThreadError(
      "IDEMPOTENCY_CONFLICT",
      `Idempotency key "${input.idempotencyKey}" was already used for different thread content`
    )
  }
  return { thread, message: existing, recipient, created: false }
}

export async function findThreadCreationRetry(
  location: ThreadLocation | string,
  input: ThreadCreationRetryInput
): Promise<{
  thread: Thread
  message: ThreadMessage
  recipient?: ParticipantRef
  created: false
} | null> {
  const matches: Array<{
    thread: Thread
    message: ThreadMessage
    recipient?: ParticipantRef
    created: false
  }> = []
  const recipientNeedle = input.to?.trim().toLocaleLowerCase()
  for (const thread of await threadsWithIdempotencyKey(
    location,
    input.author.id,
    input.idempotencyKey
  )) {
    const existing = thread.messages.find(
      (message) =>
        message.authorMemberId === input.author.id &&
        message.idempotencyKey === input.idempotencyKey
    )
    if (!existing) continue
    // An unaddressed creation stays unaddressed on retry, even after
    // someone else has joined the conversation.
    const recipient = input.to
      ? thread.members.find((member) => member.id === input.to || member.name.toLocaleLowerCase() === recipientNeedle)
      : undefined
    if (
      (input.to &&
        (!recipient ||
          (recipient.id !== input.to &&
            recipient.name.toLocaleLowerCase() !== recipientNeedle))) ||
      !sameMessageIntent(thread, existing, { ...input, recipient })
    ) {
      throw new ThreadError(
        "IDEMPOTENCY_CONFLICT",
        `Idempotency key "${input.idempotencyKey}" was already used for different thread content`
      )
    }
    matches.push({ thread, message: existing, recipient, created: false })
  }
  if (matches.length > 1) {
    throw new ThreadError(
      "IDEMPOTENCY_CONFLICT",
      `Idempotency key "${input.idempotencyKey}" matches more than one portable thread`
    )
  }
  return matches[0] ?? null
}

export async function createThread(
  locationInput: ThreadLocation | string,
  input: AppendThreadMessageInput
): Promise<{ thread: Thread; message: ThreadMessage; created: boolean }> {
  if (input.inReplyTo || input.responseTo) {
    throw new ThreadError(
      "THREAD_NOT_FOUND",
      "A new thread cannot reply to a message from another thread"
    )
  }
  const location = normalizeThreadLocation(locationInput)
  const recipient = input.recipient
  return withAdmittedRoom((admit) => withThreadMutationLock({ kind: "worktable" }, "create", async () => {
    if (location.kind === "space") assertSpaceAccess(location.spaceId, "edit");
    for (const existingThread of await threadsWithIdempotencyKey(
      location,
      input.author.id,
      input.idempotencyKey
    )) {
      const existing = idempotencyMatch(existingThread, input)
      if (existing) {
        return { thread: existingThread, message: existing, created: false }
      }
    }
    // A retry is answered above; only a new message needs room.
    const files = threadFilesIn(input.body)
    admit(messageBytes(input) + files.reduce((sum, file) => sum + file.size, 0))

    const now = new Date().toISOString()
    let threadId: string
    while (true) {
      threadId = newWorktableId("thr", nanoid(16))
      try {
        await findThread(threadId)
      } catch (error) {
        if (error instanceof ThreadError && error.code === "THREAD_NOT_FOUND") {
          break
        }
        throw error
      }
    }
    const memberRefs = new Map(
      [input.author, ...(recipient ? [recipient] : []), ...(input.participants ?? [])].map((member) => [member.id, member])
    )
    const members: Thread["members"] = [...memberRefs.values()].map(
      (member) => ({
        ...member,
        addedAt: now,
      })
    )
    const prospective = new Map(
      prospectiveDefaultConversationIdentities([], input.availableParticipants ?? [])
        .map((identity) => [identity.memberId, identity.name])
    )
    // Keep the aliases the composer offered, including an unselected namesake.
    // Reserve target names before naming the author of a new conversation.
    const namingOrder = prospective.size
      ? [...members.filter((member) => member.id !== input.author.id), members.find((member) => member.id === input.author.id)!]
      : members
    const identityNames = uniqueConversationIdentityNames(
      namingOrder.map((member) => prospective.get(member.id) ?? member.name)
    )
    const namesByMember = new Map(namingOrder.map((member, index) => [member.id, identityNames[index]!]))
    const identities: Thread["identities"] = members.map((member) => ({
      id: `idt_${member.id.replace(/^ptc_/, "")}`,
      memberId: member.id,
      name: namesByMember.get(member.id)!,
      default: true,
      status: "active",
      createdAt: now,
      updatedAt: now,
    }))
    const authorIdentity = identities.find(
      (identity) => identity.memberId === input.author.id
    )!
    const recipientIdentity = identities.find(
      (identity) => identity.memberId === recipient?.id
    )
    if (
      input.authorIdentityId &&
      input.authorIdentityId !== authorIdentity.id
    ) {
      throw new ThreadError(
        "FORBIDDEN",
        "A new thread starts with the member's default conversation identity"
      )
    }
    const requestedIdentityIds = [
      ...(input.notifyIdentityIds ?? []),
      ...(input.responseIdentityId ? [input.responseIdentityId] : []),
    ]
    if (
      requestedIdentityIds.some(
        (identityId) => !identities.some((identity) => identity.id === identityId)
      )
    ) {
      throw new ThreadError(
        "FORBIDDEN",
        "A new thread can direct attention only to its members"
      )
    }
    const responseIdentityId =
      input.responseIdentityId === null
        ? undefined
        : (input.responseIdentityId ??
          ((input.expectsReply ?? true) ? recipientIdentity?.id : undefined))
    assertNotAskingItsAuthor(identities, responseIdentityId, input.author.id)
    const notifyIdentityIds = [
      ...new Set(input.notifyIdentityIds ?? []),
    ].filter((identityId) => identityId !== responseIdentityId)
    for (const identityId of notifyIdentityIds) {
      const identity = identities.find(
        (candidate) => candidate.id === identityId
      )!
      if (!threadBodyMentionsIdentity(input.body, identity.name)) {
        throw new ThreadError(
          "FORBIDDEN",
          `A passive mention of ${identity.name} must appear in the message body as @${identity.name}`
        )
      }
    }
    const message: ThreadMessage = {
      id: newWorktableId("msg", nanoid(16)),
      sequence: 1,
      authorIdentityId: authorIdentity.id,
      authorMemberId: input.author.id,
      notifyIdentityIds,
      creationIntent: {
        notifyIdentityIds,
        responseIdentityId: responseIdentityId ?? null,
      },
      ...(responseIdentityId
        ? {
            responseRequest: { identityId: responseIdentityId, status: "open" },
          }
        : {}),
      body: input.body,
      idempotencyKey: input.idempotencyKey,
      createdAt: now,
    }
    const mentionAsks = newMentionAsks(
      { identities },
      message,
      input.mentionAskIdentityIds ?? []
    )
    const thread: Thread = {
      type: "worktable.thread",
      version: 3,
      id: threadId,
      location,
      title: input.title === undefined ? titleFromBody(input.body) : ThreadTitleSchema.parse(input.title),
      [TITLE_STATE_KEY]: {
        version: 1,
        source: input.title === undefined ? "message" : "named",
        ...(input.title === undefined ? {} : { creationTitle: ThreadTitleSchema.parse(input.title) }),
      },
      members,
      identities,
      revision: 1,
      messages: [message],
      ...(mentionAsks.length ? { [MENTION_ASKS_KEY]: mentionAsks } : {}),
      ...(input.writtenInApp ? { [PERSON_WORDS_KEY]: [message.id] } : {}),
      ...(input.question
        ? { [QUESTIONS_KEY]: { [message.id]: input.question } }
        : {}),
      createdAt: now,
      updatedAt: now,
    }
    await writeThreadWithFiles(thread, input.author.id, files)
    notifyWorkspaceChange({
      type: "thread",
      location,
      ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
      threadId,
    })
    return { thread, message, created: true }
  }, location))
}

/** A message whose request stops waiting; it keeps who it was meant for. */
function withRequestWithdrawn(
  message: ThreadMessage,
  identityId: string,
  now: string
): ThreadMessage {
  return {
    ...message,
    creationIntent: messageCreationIntent(message),
    responseRequest: { identityId, status: "withdrawn", resolvedAt: now },
  }
}

export async function appendThreadMessage(
  locationInput: ThreadLocation | string,
  threadId: string,
  input: AppendThreadMessageInput
): Promise<{ thread: Thread; message: ThreadMessage; created: boolean }> {
  const location = normalizeThreadLocation(locationInput)
  return withAdmittedRoom((admit) => withThreadMutationLock(location, threadId, async () => {
    const stored = await readThread(location, threadId)
    const existing = idempotencyMatch(stored, input)
    if (existing) return { thread: stored, message: existing, created: false }
    // A retry is answered above; only a new message needs room.
    if (input.author.kind === "agent") assertThreadAgentsReply(stored)
    const requested = threadFilesIn(input.body)
    // Repeating a link in the same conversation reuses its existing bytes.
    const posted = new Set(
      requested.length
        ? stored.messages.flatMap((message) =>
            threadFilesIn(message.body).map(threadFileHref)
          )
        : []
    )
    const files = requested.filter((file) => !posted.has(threadFileHref(file)))
    admit(messageBytes(input) + files.reduce((sum, file) => sum + file.size, 0))
    const now = new Date().toISOString()
    const thread = threadWithParticipants(
      stored,
      [
        input.author,
        ...(input.recipient ? [input.recipient] : []),
        ...(input.participants ?? []),
      ],
      now,
      input.availableParticipants
    )
    // Check the roster under the append lock too. A new member must not
    // silently turn a private exchange into a message to a group.
    if (input.guestAudience) {
      const agent = thread.identities.find((i) => i.id === input.responseIdentityId)
      if (thread.members.length !== 2 || !agent || agent.status !== "active" ||
        !thread.members.some((m) => m.id === agent.memberId && m.kind === "agent") ||
        !thread.members.some((m) => m.id === input.author.id && m.kind === "human") ||
        input.notifyIdentityIds?.some((id) => id !== agent.id) ||
        input.mentionedIdentityIds?.some((id) => id !== agent.id)) {
        throw new ThreadError("FORBIDDEN", "The participants changed. Check who will receive your message.")
      }
    }
    const namedTargetId = input.responseTo ?? input.inReplyTo
    if (
      namedTargetId &&
      !thread.messages.some((message) => message.id === namedTargetId)
    ) {
      throw new ThreadError(
        "THREAD_NOT_FOUND",
        `Reply target not found in thread: ${namedTargetId}`
      )
    }
    if (
      input.responseTo &&
      input.inReplyTo &&
      input.responseTo !== input.inReplyTo
    ) {
      throw new ThreadError(
        "FORBIDDEN",
        "A response cannot reply to a different source message"
      )
    }
    // Others wrote since the writer last read: their post waits until they
    // have read that. Checked under the thread's lock, so two can't both pass.
    if (input.readThrough !== undefined) {
      const since = thread.messages.filter(
        (candidate) =>
          candidate.sequence > input.readThrough! &&
          candidate.authorMemberId !== input.author.id
      )
      // Oldest first, a page at a time: posting again with the readThrough
      // returned shows the next page, until the writer has read them all.
      const shown = since.slice(0, MOVED_PAGE_SIZE)
      if (shown.length)
        throw new ThreadError(
          "CONVERSATION_MOVED",
          "Others wrote in this thread since you last read it. Read what they said, then post again with the readThrough returned, or stay quiet.",
          {
            messages: shown.map((candidate) => ({
              id: candidate.id,
              sequence: candidate.sequence,
              // Who wrote it, so a runtime can apply its owner rule before
              // its agent reads the words.
              authorMemberId: candidate.authorMemberId,
              from:
                thread.identities.find(
                  (identity) => identity.id === candidate.authorIdentityId
                )?.name ?? "Someone",
              body: candidate.body,
              createdAt: candidate.createdAt,
            })),
            readThrough:
              since.length > shown.length
                ? shown.at(-1)!.sequence
                : thread.messages.at(-1)!.sequence,
            ...(since.length > shown.length ? { more: true } : {}),
          }
        )
    }

    const intent = resolvedIntent(thread, input)
    const originalIntent = { ...intent }
    const agentsStopped = Boolean(stoppedThreadAgents(thread))
    if (agentsStopped) {
      if (intent.responseIdentityId && agentIdentity(thread, intent.responseIdentityId)) delete intent.responseIdentityId
      intent.notifyIdentityIds = intent.notifyIdentityIds.filter((id) => !agentIdentity(thread, id))
    }
    // A person's reply answers everything the thread had asked them: the
    // message it replies to, or else the newest one still waiting on them,
    // is answered by it, and their older requests stop waiting. An agent's
    // reply answers only the message it names, which its delivery and its
    // hold on that message depend on.
    const personIdentityIds = new Set(
      input.author.kind === "human"
        ? thread.identities.flatMap((identity) =>
            identity.memberId === input.author.id ? [identity.id] : []
          )
        : []
    )
    const mentions = mentionAsksByMessage(thread)
    const waitsOnAuthor = (candidate: ThreadMessage) =>
      messageAsks(thread, candidate, mentions).some(
        (ask) =>
          ask.status === "open" && ask.identityId === intent.authorIdentityId
      )
    const answeredId =
      input.responseTo ??
      (input.author.kind !== "human"
        ? undefined
        : input.inReplyTo
          ? thread.messages.find(
              (candidate) =>
                candidate.id === input.inReplyTo && waitsOnAuthor(candidate)
            )?.id
          : [...thread.messages].reverse().find(waitsOnAuthor)?.id)
    const replyTargetId = namedTargetId ?? answeredId
    const asked = answeredId ? questionsOf(thread)[answeredId] : undefined
    if (input.answers) {
      const target = thread.messages.find((one) => one.id === answeredId)
      if (!asked || !target)
        throw new ThreadError("THREAD_NOT_FOUND", "Question not found")
      if (!waitsOnAuthor(target))
        throw new ThreadError("ALREADY_ANSWERED", "This is already closed.")
      const problem = answersProblem(asked, input.answers)
      if (problem) throw new ThreadError("FORBIDDEN", problem)
    }
    // Choosing from what one message offers says nothing about the rest;
    // words might, so they let go of everything else that waits.
    const answersOnlyIt =
      input.answers?.every((answer) => answer.choice !== undefined) ?? false
    // What the writer saw comes before a request the server infers for them.
    const answering = namedTargetId ?? input.answering ?? answeredId
    if (
      input.sharedWith &&
      input.expectsReply !== false &&
      !originalIntent.responseIdentityId &&
      !originalIntent.notifyIdentityIds.length
    ) {
      const answered = answeredAuthor(thread, input.author, answering, undefined)
      const identity = thread.identities.find(
        (candidate) =>
          candidate.id === answered?.identityId && candidate.status === "active"
      )
      if (identity && input.sharedWith.has(identity.memberId))
        intent.responseIdentityId = identity.id
    }
    const answers = answeredAuthor(
      thread,
      input.author,
      answering,
      intent.responseIdentityId
    )
    const message: ThreadMessage = {
      id: newWorktableId("msg", nanoid(16)),
      sequence: thread.messages.length + 1,
      authorIdentityId: intent.authorIdentityId,
      authorMemberId: input.author.id,
      notifyIdentityIds: intent.notifyIdentityIds,
      creationIntent: {
        notifyIdentityIds: originalIntent.notifyIdentityIds,
        responseIdentityId: originalIntent.responseIdentityId ?? null,
      },
      ...(intent.responseIdentityId
        ? {
            responseRequest: {
              identityId: intent.responseIdentityId,
              status: "open",
            },
          }
        : {}),
      body: input.body,
      ...(input.guestDelivery ? { guestDelivery: input.guestDelivery } : {}),
      ...(replyTargetId ? { inReplyTo: replyTargetId } : {}),
      ...(answers ? { answers } : {}),
      idempotencyKey: input.idempotencyKey,
      createdAt: now,
    }
    // A mention that asked this identity is answered by replying to it, and
    // a person's reply lets go of every other mention that asked them.
    let answeredMention = false
    const alsoAnswers = new Set(input.alsoAnswers ?? [])
    // An ask a reply's turn answered already is answered: nothing answers it again.
    const answeredInTurn = new Set(
      threadTurnAnswers(thread).map(
        (answer) => `${answer.messageId}\0${answer.identityId}`
      )
    )
    const mentionAsks = threadMentionAsks(thread).map((ask) => {
      if (
        ask.status !== "open" ||
        answeredInTurn.has(`${ask.messageId}\0${ask.identityId}`)
      )
        return ask
      if (ask.messageId === answeredId && ask.identityId === intent.authorIdentityId) {
        answeredMention = true
        return { ...ask, status: "responded" as const, respondedBy: message.id, resolvedAt: now }
      }
      return personIdentityIds.has(ask.identityId) && !answersOnlyIt
        ? { ...ask, status: "withdrawn" as const, resolvedAt: now }
        : ask
    })
    mentionAsks.push(
      ...newMentionAsks(thread, message, (input.mentionAskIdentityIds ?? []).filter((id) => !agentsStopped || !agentIdentity(thread, id)))
    )
    // Other asks of its turn this reply answers too, assignments and
    // mentions alike. An ask is answered by the reply that names it, so
    // these are kept beside the thread and the asks themselves are left as
    // they are; only the named one carries this reply.
    const turnAnswers = thread.messages.flatMap((candidate) =>
      candidate.id === answeredId || !alsoAnswers.has(candidate.id)
        ? []
        : messageAsks(thread, candidate)
            .filter(
              (ask) =>
                ask.status === "open" &&
                ask.identityId === intent.authorIdentityId
            )
            .map((ask) => ({
              messageId: candidate.id,
              identityId: ask.identityId,
              respondedBy: message.id,
              resolvedAt: now,
            }))
    )
    const messages = thread.messages.map((candidate) => {
      const request = candidate.responseRequest
      if (candidate.id === answeredId) {
        const assigned =
          request?.identityId === intent.authorIdentityId &&
          messageAssignment(thread, candidate)?.status === "open"
        if (!assigned && answeredMention) return candidate
        if (!assigned) {
          throw new ThreadError(
            "FORBIDDEN",
            "This conversation identity does not have an open response request for that message"
          )
        }
        return {
          ...candidate,
          creationIntent: messageCreationIntent(candidate),
          responseRequest: {
            ...request,
            status: "responded" as const,
            respondedBy: message.id,
            resolvedAt: now,
          },
        }
      }
      if (
        request?.status !== "open" ||
        answersOnlyIt ||
        !personIdentityIds.has(request.identityId)
      ) {
        return candidate
      }
      return withRequestWithdrawn(candidate, request.identityId, now)
    })
    const named =
      input.nameIfUnnamed !== undefined && hasAutomaticTitle(thread)
        ? withChosenTitle(thread, ThreadTitleSchema.parse(input.nameIfUnnamed))
        : thread
    // A reply whose writer names an agent's message is for that agent, who
    // is told of it as a reply: not a message to the whole room.
    const repliedTo = namedTargetId
      ? named.messages.find((candidate) => candidate.id === namedTargetId)
      : undefined
    const repliesToAgent =
      named.members.find((member) => member.id === repliedTo?.authorMemberId)
        ?.kind === "agent"
    // One answer can cover several asks. Any private source keeps the
    // entire answer out of guest history, including a mixed direct turn. So
    // does a person's, unless the composer said guests would see it: the
    // Inbox and other apps don't name them.
    const audience = !input.forGuests && [replyTargetId, ...alsoAnswers].some(
      (id) => id && named.guestAudience?.[id] === "private"
    )
      ? "private"
      : input.guestAudience
    const next: Thread = {
      ...named,
      ...(agentsStopped ? { [THREAD_AGENTS_KEY]: { ...threadAgentReplies(named)!, through: message.sequence } } : {}),
      ...(audience ? { guestAudience: { ...named.guestAudience, [message.id]: audience } } : {}),
      revision: stored.revision + 1,
      messages: [...messages, message],
      ...(mentionAsks.length ? { [MENTION_ASKS_KEY]: mentionAsks } : {}),
      ...(input.question || (input.answers && asked)
        ? {
            [QUESTIONS_KEY]: {
              ...questionsOf(named),
              ...(input.question ? { [message.id]: input.question } : {}),
              ...(input.answers && asked && answeredId
                ? { [answeredId]: { ...asked, answers: input.answers } }
                : {}),
            },
          }
        : {}),
      ...(turnAnswers.length
        ? { [TURN_ANSWERS_KEY]: [...threadTurnAnswers(named), ...turnAnswers] }
        : {}),
      ...(input.mentionedIdentityIds?.length
        ? {
            [BODY_MENTIONS_KEY]: {
              ...threadBodyMentions(named),
              [message.id]: [...input.mentionedIdentityIds],
            },
          }
        : {}),
      ...(!agentsStopped && input.toRoom &&
      named.members.length > 2 &&
      !message.notifyIdentityIds.length &&
      // Asking the person it answers leaves it one for the room too.
      !originalIntent.responseIdentityId &&
      !repliesToAgent
        ? {
            [ROOM_MESSAGES_KEY]: [...threadRoomMessages(named), message.id].slice(
              -ROOM_MESSAGES_KEPT
            ),
          }
        : {}),
      ...(input.writtenInApp
        ? {
            [PERSON_WORDS_KEY]: [...threadPersonWords(named), message.id].slice(
              -PERSON_WORDS_KEPT
            ),
          }
        : {}),
      updatedAt: now,
    }
    await writeThreadWithFiles(next, input.author.id, files)
    notifyWorkspaceChange({
      type: "thread",
      location,
      ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
      threadId,
    })
    return { thread: next, message, created: true }
  }))
}

/**
 * Whose message a new one answers, so they are told of the reply: the
 * message it names, else the one its writer saw, else the newest earlier
 * message from someone else. Nobody is told of their own message, and a
 * message that already asks its author for a reply tells them nothing more.
 */
function answeredAuthor(
  thread: Thread,
  author: ParticipantRef,
  namedId: string | undefined,
  askedIdentityId: string | null | undefined
): ThreadMessage["answers"] {
  const named = namedId
    ? thread.messages.find((candidate) => candidate.id === namedId)
    : undefined
  const answered =
    named ??
    [...thread.messages]
      .reverse()
      .find((candidate) => candidate.authorMemberId !== author.id)
  if (!answered || answered.authorMemberId === author.id) return undefined
  const member = thread.members.find(
    (candidate) => candidate.id === answered.authorMemberId
  )
  if (!member || member.kind === "system") return undefined
  if (askedIdentityId === answered.authorIdentityId) return undefined
  return { messageId: answered.id, identityId: answered.authorIdentityId }
}

async function persistThreadMutation(
  locationInput: ThreadLocation | string,
  threadId: string,
  mutate: (thread: Thread, now: string) => Thread
): Promise<Thread> {
  const location = normalizeThreadLocation(locationInput)
  return withThreadMutationLock(location, threadId, async () => {
    const thread = await readThread(location, threadId)
    const next = mutate(thread, new Date().toISOString())
    if (next === thread) return thread
    await writeThreadFile(next)
    notifyWorkspaceChange({
      type: "thread",
      location,
      ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
      threadId,
    })
    return next
  })
}

/** Rename under the same lock as replies, preserving both concurrent messages and chosen names. */
export async function renameThread(
  location: ThreadLocation,
  threadId: string,
  input: { title: string; expectedTitle?: string; onlyIfAutomatic?: boolean }
): Promise<Thread> {
  const title = ThreadTitleSchema.parse(input.title)
  return persistThreadMutation(location, threadId, (thread, now) => {
    if (input.onlyIfAutomatic && !hasAutomaticTitle(thread)) return thread
    if (thread.title === title && !hasAutomaticTitle(thread)) return thread
    if (
      input.expectedTitle !== undefined &&
      thread.title !== input.expectedTitle
    ) {
      throw new ThreadError(
        "TITLE_CONFLICT",
        "The thread name changed. Close and reopen Rename to use the latest name."
      )
    }
    return {
      ...withChosenTitle(thread, title),
      revision: thread.revision + 1,
      updatedAt: now,
    }
  })
}

/**
 * Record a Keep, Archive or back-to-temporary choice. The choice says nothing
 * about the conversation, so `updatedAt` and the thread's place in lists by
 * recency stay as they were.
 */
export async function setThreadLifetime(
  location: ThreadLocation,
  threadId: string,
  state: ThreadLifetimeState
): Promise<Thread> {
  return persistThreadMutation(location, threadId, (thread, now) => ({
    ...thread,
    [THREAD_LIFETIME_KEY]: { state, at: now },
    revision: thread.revision + 1,
  }))
}

/**
 * Add or remove one emoji on a message. A reaction says nothing new in the
 * conversation, so `updatedAt` and the thread's place in lists stay as they
 * were, and nobody is asked anything. Reacting makes the reactor a member,
 * as replying does.
 */
export async function reactToThreadMessage(
  location: ThreadLocation | string,
  threadId: string,
  input: {
    messageId: string
    reactor: ParticipantRef
    emoji: string
    remove: boolean
  }
): Promise<{ thread: Thread; message: ThreadMessage }> {
  if (input.reactor.kind === "system") {
    throw new ThreadError("FORBIDDEN", "Only people and agents react")
  }
  const reactor = { ...input.reactor, kind: input.reactor.kind }
  const thread = await persistThreadMutation(location, threadId, (stored, now) => {
    const message = stored.messages.find(
      (candidate) => candidate.id === input.messageId
    )
    if (!message) {
      throw new ThreadError("THREAD_NOT_FOUND", "Message not found")
    }
    const reactions = withReaction(
      message.reactions,
      reactor,
      input.emoji,
      input.remove,
      now
    )
    if (reactions === message.reactions) return stored
    const prepared = input.remove
      ? stored
      : threadWithParticipants(stored, [input.reactor], now)
    return {
      ...prepared,
      messages: prepared.messages.map((candidate) =>
        candidate.id === input.messageId
          ? withReactions(candidate, reactions)
          : candidate
      ),
      revision: stored.revision + 1,
    }
  })
  return {
    thread,
    message: thread.messages.find((candidate) => candidate.id === input.messageId)!,
  }
}

/** A thread deleted or moved since the scan no longer needs the new name. */
async function renameInThread(
  ...args: Parameters<typeof persistThreadMutation>
): Promise<void> {
  try {
    await persistThreadMutation(...args)
  } catch (error) {
    if (
      error instanceof ThreadError &&
      (error.code === "THREAD_NOT_FOUND" ||
        error.code === "THREAD_SPACE_MISMATCH")
    ) {
      return
    }
    throw error
  }
}

/**
 * Carry a participant's new name into every thread it belongs to: its member
 * entry and its default identity, so the thread shows it and @mentions match.
 * Other identities keep the names they were given in that thread.
 */
export async function renameThreadMember(
  participantId: string,
  name: string
): Promise<void> {
  const scan = await scanAllThreadDigests()
  for (const { summary: found } of scan.threads) {
    if (!found.members.some((member) => member.id === participantId)) continue
    await renameInThread(found.location, found.id, (thread, now) => {
      const isRenamed = (identity: Thread["identities"][number]) =>
        identity.memberId === participantId && identity.default
      const otherNames = thread.identities
        .filter((identity) => !isRenamed(identity))
        .map((identity) => identity.name)
      const identityName = uniqueConversationIdentityNames([
        ...otherNames,
        name,
      ]).at(-1)!
      const unchanged =
        thread.members.every(
          (member) => member.id !== participantId || member.name === name
        ) &&
        thread.identities.every(
          (identity) => !isRenamed(identity) || identity.name === identityName
        )
      if (unchanged) return thread
      return {
        ...thread,
        members: thread.members.map((member) =>
          member.id === participantId ? { ...member, name } : member
        ),
        identities: thread.identities.map((identity) =>
          isRenamed(identity)
            ? { ...identity, name: identityName, updatedAt: now }
            : identity
        ),
      }
    })
  }
}

function threadWithParticipants(
  thread: Thread,
  participants: ParticipantRef[],
  now: string,
  availableParticipants: ParticipantRef[] = participants
): Thread {
  const requested = [
    ...new Map(
      participants.map((participant) => [participant.id, participant])
    ).values(),
  ]
  const missing = requested.filter(
    (participant) =>
      !thread.members.some((member) => member.id === participant.id)
  )
  const defaultsToActivate = thread.identities.filter(
    (identity) =>
      identity.default &&
      identity.status !== "active" &&
      requested.some((participant) => participant.id === identity.memberId)
  )
  if (missing.length === 0 && defaultsToActivate.length === 0) return thread
  const addedOrActivated = [
    ...defaultsToActivate.map((identity) =>
      requested.find((participant) => participant.id === identity.memberId)
    ),
    ...missing,
  ].filter((participant): participant is ParticipantRef => Boolean(participant))
  const prospectiveByMemberId = new Map(
    prospectiveDefaultConversationIdentities(thread.identities, [
      ...availableParticipants,
      ...requested,
    ]).map((identity) => [identity.memberId, identity.name])
  )
  const identityNames = addedOrActivated.map(
    (participant) =>
      prospectiveByMemberId.get(participant.id) ?? participant.name
  )
  const activatedNames = new Map(
    defaultsToActivate.map((identity, index) => [
      identity.id,
      identityNames[index]!,
    ])
  )
  return {
    ...thread,
    members: [
      ...thread.members,
      ...missing.map((participant) => ({ ...participant, addedAt: now })),
    ],
    identities: [
      ...thread.identities.map((identity) =>
        activatedNames.has(identity.id)
          ? {
              ...identity,
              name: activatedNames.get(identity.id)!,
              status: "active" as const,
              updatedAt: now,
            }
          : identity
      ),
      ...missing.map((participant, index) => ({
        id: defaultConversationIdentityId(participant.id),
        memberId: participant.id,
        name: identityNames[defaultsToActivate.length + index]!,
        default: true,
        status: "active" as const,
        createdAt: now,
        updatedAt: now,
      })),
    ],
  }
}

export async function assignThreadMessage(
  location: ThreadLocation | string,
  threadId: string,
  messageId: string,
  identityId: string | null,
  participant?: ParticipantRef,
  availableParticipants?: ParticipantRef[]
): Promise<{ thread: Thread; replacedIdentityId?: string }> {
  let replacedIdentityId: string | undefined
  const mutate = (thread: Thread, now: string): Thread => {
    const prepared = participant
      ? threadWithParticipants(
          thread,
          [participant],
          now,
          availableParticipants
        )
      : thread
    const message = prepared.messages.find(
      (candidate) => candidate.id === messageId
    )
    if (!message) {
      throw new ThreadError("THREAD_NOT_FOUND", "Message not found")
    }
    replacedIdentityId = message.responseRequest?.identityId
    // Answered as part of a reply's turn counts as answered here too.
    if (messageAssignment(prepared, message)?.status === "responded") {
      throw new ThreadError(
        "FORBIDDEN",
        "A completed assignment cannot be changed"
      )
    }
    if (identityId) {
      if (agentIdentity(prepared, identityId)) assertThreadAgentsReply(prepared)
      const identity = prepared.identities.find(
        (candidate) => candidate.id === identityId
      )
      const member = identity
        ? prepared.members.find(
            (candidate) => candidate.id === identity.memberId
          )
        : undefined
      if (identity?.status !== "active" || !member) {
        throw new ThreadError(
          "FORBIDDEN",
          "The assigned identity is not available in this thread"
        )
      }
    }
    if (
      message.responseRequest?.status === "open" &&
      message.responseRequest.identityId === identityId
    ) {
      return prepared === thread
        ? thread
        : {
            ...prepared,
            revision: thread.revision + 1,
            updatedAt: now,
          }
    }
    return {
      ...prepared,
      messages: prepared.messages.map((candidate) =>
        candidate.id === messageId
          ? {
              ...candidate,
              creationIntent: messageCreationIntent(candidate),
              notifyIdentityIds: identityId
                ? candidate.notifyIdentityIds.filter(
                    (candidateId) => candidateId !== identityId
                  )
                : candidate.notifyIdentityIds,
              ...(identityId
                ? {
                    responseRequest: {
                      identityId,
                      status: "open" as const,
                    },
                  }
                : { responseRequest: undefined }),
            }
          : candidate
      ),
      revision: thread.revision + 1,
      updatedAt: now,
    }
  }
  const updated = await persistThreadMutation(location, threadId, mutate)
  return { thread: updated, replacedIdentityId }
}

/**
 * A member lets go of everything a thread asked them, without replying: the
 * requests stop waiting.
 */
/**
 * A person withdraws one message's ask of one identity, an assignment or a
 * mention, without an answer. Whether anything was open to withdraw.
 */
export async function withdrawThreadAsk(
  location: ThreadLocation | string,
  threadId: string,
  messageId: string,
  identityId: string
): Promise<{ thread: Thread; changed: boolean }> {
  let changed = false
  const thread = await persistThreadMutation(location, threadId, (current, now) => {
    const asked = current.messages.find((candidate) => candidate.id === messageId)
    // Answered, in its turn or otherwise, it is no longer there to withdraw.
    if (
      !asked ||
      !messageAsks(current, asked).some(
        (ask) => ask.identityId === identityId && ask.status === "open"
      )
    )
      return current
    const messages = current.messages.map((candidate) => {
      if (
        candidate.id !== messageId ||
        candidate.responseRequest?.identityId !== identityId ||
        messageAssignment(current, candidate)?.status !== "open"
      ) {
        return candidate
      }
      changed = true
      return withRequestWithdrawn(candidate, identityId, now)
    })
    const mentionAsks = threadMentionAsks(current).map((ask) => {
      if (
        ask.messageId !== messageId ||
        ask.identityId !== identityId ||
        ask.status !== "open"
      )
        return ask
      changed = true
      return { ...ask, status: "withdrawn" as const, resolvedAt: now }
    })
    return changed
      ? {
          ...current,
          messages,
          ...(mentionAsks.length ? { [MENTION_ASKS_KEY]: mentionAsks } : {}),
          revision: current.revision + 1,
          updatedAt: now,
        }
      : current
  })
  return { thread, changed }
}

function withThreadRequestsWithdrawn(
  thread: Thread,
  memberIds: ReadonlySet<string>,
  now: string,
  through?: string
): Thread {
  const unseen = new Set(
    through
      ? thread.messages.flatMap((message) =>
          message.createdAt > through ? [message.id] : []
        )
      : []
  )
  const identityIds = new Set(
    thread.identities.flatMap((identity) =>
      memberIds.has(identity.memberId) ? [identity.id] : []
    )
  )
  let changed = false
  const messages = thread.messages.map((candidate) => {
    const request = candidate.responseRequest
    if (
      messageAssignment(thread, candidate)?.status !== "open" ||
      !request ||
      !identityIds.has(request.identityId) ||
      unseen.has(candidate.id)
    ) {
      return candidate
    }
    changed = true
    return withRequestWithdrawn(candidate, request.identityId, now)
  })
  const mentionAsks = threadMentionAsks(thread).map((ask) => {
    if (
      ask.status !== "open" ||
      !identityIds.has(ask.identityId) ||
      unseen.has(ask.messageId)
    )
      return ask
    changed = true
    return { ...ask, status: "withdrawn" as const, resolvedAt: now }
  })
  return changed
    ? {
        ...thread,
        messages,
        ...(mentionAsks.length ? { [MENTION_ASKS_KEY]: mentionAsks } : {}),
        revision: thread.revision + 1,
        updatedAt: now,
      }
    : thread
}

export async function withdrawThreadRequests(
  location: ThreadLocation | string,
  threadId: string,
  memberId: string,
  /** When the newest one they saw was asked: a later one still waits. */
  through?: string
): Promise<Thread> {
  return persistThreadMutation(location, threadId, (thread, now) =>
    withThreadRequestsWithdrawn(thread, new Set([memberId]), now, through)
  )
}

function summarizeThread(thread: Thread): ThreadSummary {
  const location = threadLocation(thread)
  const lifetime = threadLifetimeChoice(thread)
  return {
    id: thread.id,
    version: thread.version,
    location,
    ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
    title: thread.title,
    members: thread.members,
    identities: thread.identities,
    revision: thread.revision,
    messageCount: thread.messages.length,
    lastMessage: thread.messages[thread.messages.length - 1]!,
    ...(lifetime ? { lifetime } : {}),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  }
}
