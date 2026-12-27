import { threadLocationKey } from "./constants"
import type {
  ThreadActivity,
  ThreadHeldTurn,
  ThreadLocation,
  ThreadOpenAsk,
  ThreadPlace,
  ThreadReadResult,
} from "./threads"

// What a thread's chat look shows besides its messages: who has read it, who
// is working in it and what failed. The web app and the mobile app read it
// the same way from here.

/**
 * The newest chat state seen for each open thread (preview). Places only
 * move forward, so each member keeps the furthest seen; held turns keep the
 * latest reading of the delivery state, and open asks the latest thread
 * revision's, the socket's when a read is from the same one. A read
 * written into the cache after a socket event, from a detail fetch, a page
 * or an earlier message, can then carry older state, and it never wins.
 */
interface LiveChat {
  places: Map<string, number>
  turns?: { version: number; value: ThreadHeldTurn[] }
  openAsks?: { revision: number; value: ThreadOpenAsk[] }
}

interface ChatUpdate {
  places?: ThreadPlace[]
  turns?: ThreadHeldTurn[]
  /** Which reading of the delivery state `turns` is from. */
  turnsVersion?: number
  openAsks?: ThreadOpenAsk[]
  /** The thread revision `openAsks` is from. */
  revision?: number
  /** From the socket: at an equal version, it wins over a read. */
  live?: boolean
}

const live = new Map<string, LiveChat>()

function note(
  location: ThreadLocation,
  threadId: string,
  update: ChatUpdate
): LiveChat {
  const key = `${threadLocationKey(location)}\0${threadId}`
  let chat = live.get(key)
  if (!chat) live.set(key, (chat = { places: new Map() }))
  for (const { memberId, sequence } of update.places ?? [])
    if ((chat.places.get(memberId) ?? 0) < sequence)
      chat.places.set(memberId, sequence)
  const turnsVersion = update.turnsVersion ?? 0
  if (
    update.turns &&
    (!chat.turns ||
      turnsVersion > chat.turns.version ||
      (update.live && turnsVersion === chat.turns.version))
  )
    chat.turns = { version: turnsVersion, value: update.turns }
  const revision = update.revision ?? 0
  if (
    update.openAsks &&
    (!chat.openAsks ||
      revision > chat.openAsks.revision ||
      (update.live && revision === chat.openAsks.revision))
  )
    chat.openAsks = { revision, value: update.openAsks }
  return chat
}

/** A thread's read with the newest chat state seen for it. */
export function withLiveChat(
  location: ThreadLocation,
  data: ThreadReadResult
): ThreadReadResult {
  if (data.places === undefined) return data
  const chat = note(location, data.thread.id, {
    places: data.places,
    turns: data.turns,
    turnsVersion: data.turnsVersion,
    openAsks: data.openAsks,
    // Not the thread's revision: the socket moves that on in the cache
    // before the asks that come with it are applied here.
    revision: data.openAsksRevision,
  })
  const behind =
    chat.places.size !== data.places.length ||
    data.places.some(
      (place) => chat.places.get(place.memberId) !== place.sequence
    )
  if (
    !behind &&
    (chat.turns?.value ?? data.turns) === data.turns &&
    (chat.openAsks?.value ?? data.openAsks) === data.openAsks
  )
    return data
  return {
    ...data,
    places: [...chat.places].map(([memberId, sequence]) => ({
      memberId,
      sequence,
    })),
    turns: chat.turns?.value ?? data.turns,
    turnsVersion: chat.turns?.version ?? data.turnsVersion,
    openAsks: chat.openAsks?.value ?? data.openAsks,
    openAsksRevision: chat.openAsks?.revision ?? data.openAsksRevision,
  }
}

/** What an event on the thread stream says about a thread's chat state. */
export interface ThreadChatEvent {
  type: string
  threadId?: string
  location?: ThreadLocation
  data?: unknown
  turns?: ThreadHeldTurn[]
  turnsVersion?: number
  openAsks?: ThreadOpenAsk[]
}

/**
 * Keeps what an event says of read places (thread_places), held turns
 * (thread_activity) and open asks (thread_update). Returns whether it said
 * anything, for the caller to show with `withLiveChat`.
 */
export function noteThreadChatEvent(
  location: ThreadLocation,
  message: ThreadChatEvent
): boolean {
  const update: ChatUpdate | undefined =
    message.type === "thread_places"
      ? Array.isArray(message.data)
        ? { places: message.data as ThreadPlace[] }
        : undefined
      : message.type === "thread_activity" && message.turns
        ? {
            turns: message.turns,
            turnsVersion: message.turnsVersion,
            live: true,
          }
        : message.type === "thread_update" && message.openAsks
          ? {
              openAsks: message.openAsks,
              revision: (message.data as { revision?: number } | undefined)
                ?.revision,
              live: true,
            }
          : undefined
  if (!update || !message.threadId) return false
  note(location, message.threadId, update)
  return true
}

/**
 * The members holding a turn now. A hold with an end runs out then, even if
 * no update arrives; one without an end lasts until the server removes it.
 */
export function workingMembers(
  turns: readonly ThreadHeldTurn[],
  now: number
): ReadonlySet<string> {
  return new Set(
    turns
      .filter((turn) => !turn.until || Date.parse(turn.until) > now)
      .map((turn) => turn.memberId)
  )
}

/** When the next hold runs out, if any does. */
export function nextTurnEnd(
  turns: readonly ThreadHeldTurn[],
  now: number
): number | undefined {
  const ends = turns
    .map((turn) => (turn.until ? Date.parse(turn.until) : 0))
    .filter((end) => end > now)
  return ends.length ? Math.min(...ends) : undefined
}

/** The asks a thread still waits on, as `messageId:identityId` (preview). */
export function waitingAsks(
  openAsks: readonly ThreadOpenAsk[] | undefined
): ReadonlySet<string> | undefined {
  return (
    openAsks &&
    new Set(openAsks.map((ask) => `${ask.messageId}:${ask.identityId}`))
  )
}

/**
 * A failure still counts while its ask waits: one reassigned, answered or
 * withdrawn since is over. Without word on open asks, every failure counts.
 */
export function failureCounts(
  activity: ThreadActivity,
  waiting: ReadonlySet<string> | undefined
): boolean {
  return (
    activity.state === "failed" &&
    activity.error?.code !== "DELIVERY_RETIRED" &&
    (!waiting || waiting.has(`${activity.messageId}:${activity.identityId}`))
  )
}

export interface ThreadMentionSegment {
  text: string
  mention: boolean
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function threadMentionSegments(
  value: string,
  names: string[]
): ThreadMentionSegment[] {
  const alternatives = [...new Set(names)]
    .filter(Boolean)
    .sort((left, right) => right.length - left.length)
    .map(escapeRegExp)
  if (alternatives.length === 0) return [{ text: value, mention: false }]

  const pattern = new RegExp(
    `(^|[^\\p{L}\\p{N}_@])(@(?:${alternatives.join("|")}))(?=$|[^\\p{L}\\p{N}_])`,
    "giu"
  )
  const segments: ThreadMentionSegment[] = []
  let offset = 0
  for (const match of value.matchAll(pattern)) {
    const leading = match[1] ?? ""
    const token = match[2] ?? ""
    const matchIndex = match.index ?? 0
    const tokenIndex = matchIndex + leading.length
    if (tokenIndex > offset) {
      segments.push({ text: value.slice(offset, tokenIndex), mention: false })
    }
    segments.push({ text: token, mention: true })
    offset = tokenIndex + token.length
  }
  if (offset < value.length) {
    segments.push({ text: value.slice(offset), mention: false })
  }
  return segments.length > 0 ? segments : [{ text: value, mention: false }]
}
