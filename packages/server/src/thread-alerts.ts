import { AsyncLocalStorage } from "node:async_hooks"
import {
  bodyMentions,
  markdownPlainText,
  mentionAsksByMessage,
  messageAsks,
  threadQuestions,
  threadLocationKey,
  type Thread,
  type ThreadLocation,
} from "@worktable/types"
import { ownerIdentity } from "./auth.ts"
import { logError } from "./debug-log.ts"
import { participantKey, resolveParticipant } from "./participant-store.ts"
import {
  forgetPhones,
  hasPhones,
  listPhones,
  loadPhones,
  notePhoneCleared,
  notePhoneShows,
  pushKeys,
  removePhones,
  type Phone,
} from "./phone-store.ts"
import { ownerSignIn } from "./session-store.ts"
import { currentTeamWorktable, onTeamPolicyChange } from "./team-database.ts"
import { identityForTeamMember } from "./team-identity.ts"
import { findTeamMemberById } from "./team-members.ts"
import {
  canAccessSpace,
  canAccessWorktableThreads,
  runWithoutTeamIdentity,
  teamMemberForIdentity,
} from "./team-policy.ts"
import { getThreadActivity } from "./thread-delivery-store.ts"
import { guestMessageForReader } from "./thread-guest-message.ts"
import { readThread, repliedIdentity, ThreadError } from "./thread-store.ts"
import type { TokenIdentity } from "./token-store.ts"
import { pushTopic, sendPush } from "./web-push.ts"
import {
  onWorkspaceChange,
  threadEventLocation,
  type ThreadActivityChangeEvent,
} from "./workspace-events.ts"
import { wsManager } from "./ws.ts"

// Notifications on a person's phone about their threads. This listens to what
// changes, decides whose attention it needs, and sends each of them a message
// only their phone can read. Nothing here runs while nobody has a phone, and
// a post never waits for it.

/** A phone that was off for longer than this has the Inbox to catch up on. */
const ALERT_SECONDS = 3 * 24 * 60 * 60
/**
 * How long an alert waits for someone who has Worktable open: an open thread
 * says it was read a second after a message shows (thread-place-mark.ts).
 */
const READING_WAIT_MS = 2_500
/** With one message after another, an alert goes out by then all the same. */
const READING_WAIT_LIMIT_MS = 10_000
const EXCERPT_LENGTH = 240
const NAME_LENGTH = 120

export type AlertKind = "message" | "reply" | "question" | "failed" | "review"

/** What a phone is told. It writes its own label for each kind. */
export interface ThreadAlert {
  kind: AlertKind
  /** The message to open; a guest review opens the thread. */
  message?: string
  author?: string
  excerpt?: string
}

type Message = Thread["messages"][number]

/**
 * What a message is to this member, or nothing when it is between others: it
 * asks, names or answers them, or it is to everyone in the thread.
 */
function kindFor(
  thread: Thread,
  message: Message,
  viewer: string,
  mentions: ReturnType<typeof mentionAsksByMessage>
): AlertKind | undefined {
  if (message.guestDelivery) return "message"
  const people = new Map(
    thread.identities.map((identity) => [identity.id, identity.memberId])
  )
  const asks = messageAsks(thread, message, mentions)
  if (
    asks.some(
      (ask) => ask.status === "open" && people.get(ask.identityId) === viewer
    )
  )
    return "question"
  const repliedTo = repliedIdentity(thread, message, mentions)
  const answered = thread.messages
    .filter(
      (earlier) =>
        earlier.id === message.inReplyTo ||
        messageAsks(thread, earlier, mentions).some(
          (ask) => ask.respondedBy === message.id
        )
    )
    .map((earlier) => earlier.authorMemberId)
  if (repliedTo) answered.push(people.get(repliedTo) ?? "")
  if (answered.includes(viewer)) return "reply"
  const named = bodyMentions(
    message.body,
    thread.identities,
    message.authorMemberId
  )
  const to = [
    ...named,
    ...message.notifyIdentityIds,
    ...asks.map((ask) => ask.identityId),
  ].map((identityId) => people.get(identityId))
  if (to.includes(viewer)) return "message"
  // Naming nobody else and answering nobody else, it is to everyone.
  return [...to, ...answered].every(
    (member) => !member || member === message.authorMemberId
  )
    ? "message"
    : undefined
}

function isOwn(message: Message, viewer: string): boolean {
  return !message.guestDelivery && message.authorMemberId === viewer
}

/**
 * The newest message after `since` that is for this member, unless they have
 * written in the thread after it.
 */
export function newestForMember(
  thread: Thread,
  viewer: string,
  since: number
): { message: Message; alert: ThreadAlert } | undefined {
  if (!thread.members.some((member) => member.id === viewer)) return undefined
  const mentions = mentionAsksByMessage(thread)
  for (const message of [...thread.messages].reverse()) {
    if (message.sequence <= since || isOwn(message, viewer)) return undefined
    const kind = kindFor(thread, message, viewer, mentions)
    if (!kind) continue
    const author =
      message.guestDelivery?.name ??
      thread.members.find((member) => member.id === message.authorMemberId)
        ?.name
    return {
      message,
      alert: {
        kind,
        message: message.id,
        author,
        excerpt:
          threadQuestions(thread)[message.id]?.questions[0]!.question ??
          markdownPlainText(guestMessageForReader(message).body.slice(0, 2_000)),
      },
    }
  }
  return undefined
}

function line(text: string, length: number): string {
  // By character, so an emoji at the end isn't cut in half.
  return [...text.replace(/\s+/g, " ").trim()].slice(0, length).join("")
}

function threadPath(location: ThreadLocation, threadId: string): string {
  const id = encodeURIComponent(threadId)
  return location.kind === "space"
    ? `/spaces/${encodeURIComponent(location.spaceId)}/threads/${id}`
    : `/threads/worktable/${id}`
}

function threadKey(location: ThreadLocation, threadId: string): string {
  return `${threadLocationKey(location)}\0${threadId}`
}

// ------------------------------------------------------------
// Whose phones, checked again each time
// ------------------------------------------------------------

/** The person signed in on this phone, or null once that sign-in has ended. */
async function phoneIdentity(phone: Phone): Promise<TokenIdentity | null> {
  if (currentTeamWorktable()) {
    const member = phone.member && findTeamMemberById(phone.member.id)
    if (!member) return null
    const identity = {
      ...identityForTeamMember(member),
      sessionId: phone.member!.sessionId,
    }
    return teamMemberForIdentity(identity) ? identity : null
  }
  return phone.signIn && phone.signIn === (await ownerSignIn())
    ? ownerIdentity()
    : null
}

/** Every person with a phone, letting go of phones whose sign-in has ended. */
async function peopleWithPhones(): Promise<Map<string, TokenIdentity>> {
  const people = new Map<string, TokenIdentity>()
  const ended = new Set<string>()
  for (const phone of await listPhones()) {
    const identity = await phoneIdentity(phone)
    if (identity) people.set(phone.person, identity)
    else ended.add(phone.id)
  }
  if (ended.size) await removePhones((phone) => ended.has(phone.id))
  return people
}

function canRead(location: ThreadLocation, identity: TokenIdentity): boolean {
  return location.kind === "space"
    ? canAccessSpace(location.spaceId, "read", identity)
    : canAccessWorktableThreads("read", identity)
}

// ------------------------------------------------------------
// Sending
// ------------------------------------------------------------

interface Outgoing {
  location: ThreadLocation
  threadId: string
  /** The newest message it covers. */
  sequence: number
  body: Record<string, unknown>
  read: boolean
}

/** What each phone is still to be sent: the latest for each thread. */
const outboxes = new Map<string, Map<string, Outgoing>>()

function queue(phone: Phone, outgoing: Outgoing): void {
  const key = threadKey(outgoing.location, outgoing.threadId)
  const outbox = outboxes.get(phone.id)
  if (outbox) {
    outbox.set(key, outgoing)
    return
  }
  outboxes.set(phone.id, new Map([[key, outgoing]]))
  void drain(phone.id).catch((error: unknown) => {
    console.error("[phone-alerts] could not send:", logError(error))
  })
}

async function drain(phoneId: string): Promise<void> {
  const outbox = outboxes.get(phoneId)!
  try {
    while (outbox.size) {
      const phone = (await listPhones()).find(({ id }) => id === phoneId)
      if (!phone) return
      const identity = await phoneIdentity(phone)
      if (!identity) {
        await removePhones(({ id }) => id === phoneId)
        return
      }
      const next = outbox.entries().next()
      if (next.done) return
      const [key, outgoing] = next.value
      outbox.delete(key)
      if (outgoing.read) notePhoneCleared(phone, key)
      else if (!canRead(outgoing.location, identity)) continue
      else notePhoneShows(phone, key, outgoing.sequence)
      const outcome = await sendPush(
        await pushKeys(),
        phone,
        JSON.stringify(outgoing.body),
        {
          ttlSeconds: ALERT_SECONDS,
          urgency: outgoing.read ? "low" : "high",
          topic: pushTopic(key),
        }
      )
      if (outcome === "gone") {
        await removePhones(({ endpoint }) => endpoint === phone.endpoint)
        return
      }
    }
  } finally {
    outboxes.delete(phoneId)
  }
}

interface Waiting {
  send: () => void
  sequence: number
  since: number
  timer: ReturnType<typeof setTimeout>
}

/** Alerts held for a moment, by person and thread, in case they are reading. */
const waiting = new Map<string, Waiting>()

function alertPerson(
  person: string,
  location: ThreadLocation,
  thread: { id: string; title: string },
  sequence: number,
  alert: ThreadAlert,
  /** When what it tells of happened; a phone added later isn't told. */
  happenedAt: number
): void {
  const path = threadPath(location, thread.id)
  const body = {
    kind: alert.kind,
    title: line(thread.title, NAME_LENGTH),
    author: line(alert.author ?? "", NAME_LENGTH),
    excerpt: line(alert.excerpt ?? "", EXCERPT_LENGTH),
    thread: path,
    target: alert.message
      ? `${path}?message=${encodeURIComponent(alert.message)}`
      : path,
    // A phone puts what arrives in order by these: how far in the thread it
    // goes, then when it was sent.
    sequence,
    at: Date.now(),
  }
  const send = () =>
    detached(async () => {
      for (const phone of await listPhones())
        if (phone.person === person && phone.addedAt <= happenedAt)
          queue(phone, {
            location,
            threadId: thread.id,
            sequence,
            body,
            read: false,
          })
    })
  const key = `${person}\0${threadKey(location, thread.id)}`
  const held = waiting.get(key)
  if (held) clearTimeout(held.timer)
  else if (!wsManager.hasPerson(person)) {
    send()
    return
  }
  const since = held?.since ?? Date.now()
  const wait = Math.min(
    READING_WAIT_MS,
    Math.max(0, since + READING_WAIT_LIMIT_MS - Date.now())
  )
  const timer = setTimeout(() => {
    waiting.delete(key)
    send()
  }, wait)
  timer.unref?.()
  waiting.set(key, { send, sequence, since, timer })
}

/**
 * This person has read a thread up to here: an alert about it waits no more,
 * and one their phone shows goes away.
 */
export function noteThreadRead(
  person: string,
  location: ThreadLocation,
  threadId: string,
  sequence: number
): void {
  if (!hasPhones(person)) return
  const key = threadKey(location, threadId)
  const held = waiting.get(`${person}\0${key}`)
  if (held && held.sequence <= sequence) {
    clearTimeout(held.timer)
    waiting.delete(`${person}\0${key}`)
  }
  detached(async () => {
    for (const phone of await listPhones()) {
      if (phone.person !== person) continue
      const outbox = outboxes.get(phone.id)
      const queued = outbox?.get(key)
      if (queued && !queued.read && queued.sequence <= sequence)
        outbox!.delete(key)
      const shown = phone.shown[key]
      if (shown === undefined || shown > sequence) continue
      if (outbox?.has(key)) continue
      queue(phone, {
        location,
        threadId,
        sequence,
        body: {
          kind: "read",
          thread: threadPath(location, threadId),
          // A deleted thread is read to its end.
          sequence: Math.min(sequence, Number.MAX_SAFE_INTEGER),
          at: Date.now(),
        },
        read: true,
      })
    }
  })
}

// ------------------------------------------------------------
// What changed
// ------------------------------------------------------------

/** Changes are looked at one after another, never in the request that made one. */
let work: Promise<void> = Promise.resolve()
let detached: (action: () => Promise<void>) => void = () => {}
let startedAt = 0
/** The newest message looked at in each thread that changed since the start. */
const looked = new Map<string, number>()
/** Failures already told of. An ask that is tried again can fail again. */
const failed = new Set<string>()

function newestSequence(
  thread: Thread,
  matches: (message: Message) => boolean
): number {
  return thread.messages.reduce(
    (newest, message) => (matches(message) ? message.sequence : newest),
    0
  )
}

async function threadChanged(
  location: ThreadLocation,
  threadId: string
): Promise<void> {
  const key = threadKey(location, threadId)
  const people = await peopleWithPhones()
  let thread: Thread
  try {
    thread = await readThread(location, threadId)
  } catch (error) {
    if (!(error instanceof ThreadError) || error.code !== "THREAD_NOT_FOUND")
      throw error
    for (const person of people.keys())
      noteThreadRead(person, location, threadId, Infinity)
    return
  }
  const last = thread.messages.at(-1)!
  const since =
    looked.get(key) ??
    newestSequence(
      thread,
      (message) => Date.parse(message.createdAt) < startedAt
    )
  if (last.sequence <= since) return
  looked.set(key, last.sequence)
  for (const [person, identity] of people) {
    const { participant } = await resolveParticipant(identity)
    const own = newestSequence(thread, (message) =>
      isOwn(message, participant.id)
    )
    if (own > since) noteThreadRead(person, location, threadId, own)
    const found = newestForMember(thread, participant.id, since)
    if (found && canRead(location, identity))
      alertPerson(
        person,
        location,
        thread,
        found.message.sequence,
        found.alert,
        Date.parse(found.message.createdAt)
      )
  }
}

async function activityChanged(
  event: ThreadActivityChangeEvent
): Promise<void> {
  const location = threadEventLocation(event)
  const { threadId, messageId, identityId } = event
  const activity = await getThreadActivity(
    location,
    threadId,
    messageId,
    identityId
  )
  const key = [threadKey(location, threadId), messageId, identityId].join("\0")
  if (activity?.state !== "failed") {
    failed.delete(key)
    return
  }
  const happenedAt = Date.parse(activity.updatedAt)
  if (failed.has(key) || happenedAt < startedAt) return
  failed.add(key)
  const thread = await readThread(location, threadId)
  const message = thread.messages.find(({ id }) => id === messageId)
  if (!message) return
  const last = thread.messages.at(-1)!
  const stillWaits =
    message === last ||
    messageAsks(thread, message).some(
      (ask) => ask.status === "open" && ask.identityId === activity.identityId
    )
  if (!stillWaits) return
  for (const [person, identity] of await peopleWithPhones()) {
    const { participant } = await resolveParticipant(identity)
    if (!isOwn(message, participant.id) || !canRead(location, identity))
      continue
    alertPerson(
      person,
      location,
      thread,
      last.sequence,
      { kind: "failed", message: messageId },
      happenedAt
    )
  }
}

/** A guest's answer waits on this person's review. */
export function alertGuestReview(
  person: string,
  location: ThreadLocation,
  threadId: string
): void {
  if (!hasPhones(person)) return
  const happenedAt = Date.now()
  detached(async () => {
    const identity = (await peopleWithPhones()).get(person)
    if (!identity || !canRead(location, identity)) return
    const thread = await readThread(location, threadId)
    alertPerson(
      person,
      location,
      thread,
      thread.messages.at(-1)!.sequence,
      { kind: "review" },
      happenedAt
    )
  })
}

/** Start telling phones. Returns what stops it. */
export function startThreadAlerts(): () => void {
  startedAt = Date.now()
  // Work runs as this server, never as the request whose change woke it.
  const outside = AsyncLocalStorage.snapshot()
  detached = (action) => {
    work = outside(() =>
      work
        .then(() => runWithoutTeamIdentity(action))
        .catch((error: unknown) => {
          console.error("[phone-alerts] could not check:", logError(error))
        })
    )
  }
  detached(loadPhones)
  const stopListening = onWorkspaceChange((event) => {
    if (event.type === "workspaceReset") {
      looked.clear()
      failed.clear()
      startedAt = Date.now()
      forgetPhones()
      detached(loadPhones)
      return
    }
    if (event.type !== "thread" && event.type !== "threadActivity") return
    if (!hasPhones()) return
    detached(() =>
      event.type === "thread"
        ? threadChanged(threadEventLocation(event), event.threadId)
        : activityChanged(event)
    )
  })
  // A member who was removed, or signed out everywhere, is let go at once.
  const stopPolicy = onTeamPolicyChange(() => letGoOfEndedPhones())
  return () => {
    stopListening()
    stopPolicy()
    for (const { timer } of waiting.values()) clearTimeout(timer)
    waiting.clear()
    detached = () => {}
  }
}

/** Drop the phones of people who can no longer sign in, or just signed out. */
export function letGoOfEndedPhones(): void {
  if (!hasPhones()) return
  detached(async () => {
    await peopleWithPhones()
  })
}

/** Whether this person's own phone asks to be told what they read elsewhere. */
export function alertsPhoneOf(
  identity: Pick<TokenIdentity, "agent" | "principal">
): boolean {
  return hasPhones(participantKey(identity))
}
