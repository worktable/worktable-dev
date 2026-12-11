import type { QueryClient } from "@tanstack/react-query"
import type {
  ThreadHeldTurn,
  ThreadLocation,
  ThreadPlace,
  ThreadReadResult,
} from "@worktable/types"
import { threadQueryKeys } from "./threads-queries"

/**
 * Patch an open thread's read places or held turns from the socket. Only a
 * thread read on the preview surface has them, so others are left alone.
 */
export function patchThreadChat(
  queryClient: QueryClient,
  location: ThreadLocation,
  threadId: string,
  patch: { places?: ThreadPlace[]; turns?: ThreadHeldTurn[] }
): void {
  queryClient.setQueryData<ThreadReadResult>(
    threadQueryKeys.detail(location, threadId),
    (current) =>
      current?.places === undefined ? current : { ...current, ...patch }
  )
}
