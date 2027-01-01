import { useQueryClient } from "@tanstack/react-query"
import { threadQueryKeys } from "./threads-queries"
import { refreshLive } from "./live-refresh"
import { queryKeys } from "./queries"
import type { SpaceSharing } from "@worktable/types"
import { fetchJSON } from "./http"

export const sharingPath = (spaceId: string) =>
  `/api/spaces/${encodeURIComponent(spaceId)}/sharing`

type SharingChange =
  | { action: "create"; answers: string | null; name?: string }
  | { action: "update"; answers: string | null }
  | { action: "keep" }
  | { action: "stop" }
  | { action: "guest"; guestId: string; status: "joined" | "removed" }

function changeSharing(spaceId: string, change: SharingChange) {
  const path = sharingPath(spaceId)
  if (change.action === "stop")
    return fetchJSON<SpaceSharing>(path, { method: "DELETE", keepalive: true })
  if (change.action === "guest")
    return fetchJSON<SpaceSharing>(
      `${path}/guests/${encodeURIComponent(change.guestId)}`,
      {
        method: "POST",
        body: JSON.stringify({ status: change.status }),
        keepalive: true,
      }
    )
  const { action, ...fields } = change
  return fetchJSON<SpaceSharing>(path, {
    method: action === "create" ? "POST" : "PATCH",
    body: JSON.stringify(action === "keep" ? { keep: true } : fields),
    keepalive: action === "keep",
  })
}

export function useChangeSharing(spaceId: string) {
  const client = useQueryClient()
  return async (change: SharingChange) => {
    const result = await changeSharing(spaceId, change)
    const queryKey = queryKeys.spaceSharing(spaceId)
    if (client.getQueryState(queryKey)) client.setQueryData(queryKey, result)
    // Removing someone doesn't change their saved identity, so there is
    // no participants_update to refresh an open composer.
    if (change.action === "guest" || change.action === "stop") {
      refreshLive(client, [
        { queryKey: threadQueryKeys.spaceParticipants(spaceId), exact: true },
        {
          queryKey: threadQueryKeys.locationParticipants({
            kind: "space",
            spaceId,
          }),
          exact: true,
        },
      ])
    }
  }
}
