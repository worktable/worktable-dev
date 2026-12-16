import { toast } from "@worktable/ui/components/sonner"
import type { QueryClient } from "@tanstack/react-query"
import type { ThreadReadResult } from "@worktable/types"
import type { WsMessage } from "./ws"
import { RUNTIME_BASE_PATH } from "./runtime-path"
import { activityQueryKeys } from "./activity"
import { threadQueryKeys, threadListKeys } from "./threads-queries"
import { refreshLive } from "./live-refresh"

/** The notice carries a decision target, never the text or an invitation. */
export function guestChanged(queryClient: QueryClient, message: WsMessage) {
  const { threadId, location, data } = message
  if (!threadId) return
  if (location) {
    queryClient.setQueryData<ThreadReadResult>(
      threadQueryKeys.detail(location, threadId),
      (read) => (read && !read.hasGuests ? { ...read, hasGuests: true } : read)
    )
    if (typeof data === "string") {
      const base =
        location.kind === "space"
          ? "/spaces/" + encodeURIComponent(location.spaceId) + "/threads/"
          : "/threads/worktable/"
      const url = RUNTIME_BASE_PATH + base + encodeURIComponent(threadId)
      if (window.location.pathname !== url)
        toast("A guest review is waiting", {
          id: "guest:" + threadId,
          action: {
            label: "Review",
            onClick: () =>
              window.location.assign(
                url + "?message=" + encodeURIComponent(data)
              ),
          },
        })
    }
  }
  refreshLive(queryClient, [
    { queryKey: ["thread-guests", threadId] },
    { queryKey: activityQueryKeys.pending },
    ...threadListKeys(message.location ?? { kind: "worktable" }).map(
      (queryKey) => ({ queryKey, exact: true })
    ),
  ])
}
