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
 * latest reading of them, and open asks the latest thread revision's. A read
 * written into the cache after a socket event, from a detail fetch, a page
 * or an earlier message, can then carry older state, and it never wins.
 */
interface LiveChat {
  places: Map<string, number>
  turns?: { at: number; value: ThreadHeldTurn[] }
  openAsks?: { revision: number; value: ThreadOpenAsk[] }
}

interface ChatUpdate {
  places?: ThreadPlace[]
  turns?: ThreadHeldTurn[]
  turnsAt?: number
  openAsks?: ThreadOpenAsk[]
  /** The thread revision `openAsks` is from. */
  revision?: number
  /** From the socket: at an equal revision, its asks win over a read's. */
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
  const turnsAt = update.turnsAt ?? 0
  if (update.turns && turnsAt >= (chat.turns?.at ?? 0))
    chat.turns = { at: turnsAt, value: update.turns }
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
    turnsAt: data.turnsAt,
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
    turnsAt: chat.turns?.at ?? data.turnsAt,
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
    turnsAt?: number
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
        ? { turns: message.turns, turnsAt: message.turnsAt }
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
