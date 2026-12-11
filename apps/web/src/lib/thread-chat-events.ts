import type { QueryClient } from "@tanstack/react-query"
import type {
  ThreadHeldTurn,
  ThreadLocation,
  ThreadPlace,
  ThreadReadResult,
} from "@worktable/types"
import { threadQueryKeys } from "./threads-queries"

/**
 * Patch an open thread's read places (thread_places) or held turns (on
 * thread_activity) from the socket. Only a thread read on the preview
 * surface has them, so others are left alone.
 */
export function applyThreadChatEvent(
  queryClient: QueryClient,
  location: ThreadLocation,
  message: {
    type: string
    threadId?: string
    data?: unknown
    turns?: ThreadHeldTurn[]
  }
): void {
  if (!message.threadId) return
  const patch =
    message.type === "thread_places"
      ? Array.isArray(message.data)
        ? { places: message.data as ThreadPlace[] }
        : undefined
      : message.turns
        ? { turns: message.turns }
        : undefined
  if (!patch) return
  queryClient.setQueryData<ThreadReadResult>(
    threadQueryKeys.detail(location, message.threadId),
    (current) =>
      current?.places === undefined ? current : { ...current, ...patch }
  )
}
