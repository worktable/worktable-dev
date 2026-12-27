import type { QueryClient } from "@tanstack/react-query"
import {
  noteThreadChatEvent,
  threadLocationKey,
  withLiveChat,
  type ThreadChatEvent,
  type ThreadLocation,
  type ThreadReadResult,
} from "@worktable/types"
import { threadQueryKeys } from "./threads-queries"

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
  message: ThreadChatEvent
): void {
  if (
    !message.threadId ||
    !message.location ||
    threadLocationKey(message.location) !== threadLocationKey(location) ||
    !noteThreadChatEvent(location, message)
  )
    return
  queryClient.setQueryData<ThreadReadResult>(
    threadQueryKeys.detail(location, message.threadId),
    (current) => (current ? withLiveChat(location, current) : current)
  )
}
