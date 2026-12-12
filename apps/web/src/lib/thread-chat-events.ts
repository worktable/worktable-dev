import type { QueryClient } from "@tanstack/react-query"
import {
  threadLocationKey,
  type ThreadHeldTurn,
  type ThreadLocation,
  type ThreadOpenAsk,
  type ThreadPlace,
  type ThreadReadResult,
} from "@worktable/types"
import { threadQueryKeys } from "./threads-queries"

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

/**
 * Patch an open thread's chat state from the socket: read places
 * (thread_places), held turns (thread_activity) and open asks
 * (thread_update). The thread stream carries every thread, and a thread ID
 * can repeat across Spaces, so an event counts only at the open thread's
 * location.
 */
export function applyThreadChatEvent(
  queryClient: QueryClient,
  location: ThreadLocation,
  message: {
    type: string
    threadId?: string
    location?: ThreadLocation
    data?: unknown
    turns?: ThreadHeldTurn[]
    turnsVersion?: number
    openAsks?: ThreadOpenAsk[]
  }
): void {
  if (
    !message.threadId ||
    !message.location ||
    threadLocationKey(message.location) !== threadLocationKey(location)
  )
    return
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
  if (!update) return
  note(location, message.threadId, update)
  queryClient.setQueryData<ThreadReadResult>(
    threadQueryKeys.detail(location, message.threadId),
    (current) => (current ? withLiveChat(location, current) : current)
  )
}
