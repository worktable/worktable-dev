import type { ThreadLocation } from "@worktable/types"
import { fetchJSON, lastingBody } from "./http"
import { threadBase } from "./threads-api"

// Calls only the chat look of an open thread makes (preview). They live
// apart from threads-api so they stay off the startup bundle.

/** Starts a failed ask over, or withdraws it. */
export function settleFailedThreadAsk(
  location: ThreadLocation,
  threadId: string,
  messageId: string,
  identityId: string,
  action: "retry" | "withdraw"
): Promise<{ ok: true }> {
  return fetchJSON(
    `${threadBase(location)}/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/${action}`,
    { method: "POST", ...lastingBody({ identityId }) }
  )
}

/** The person has read the open thread up to this message. */
export function markThreadPlace(
  location: ThreadLocation,
  threadId: string,
  sequence: number
): Promise<{ ok: true }> {
  return fetchJSON(
    `${threadBase(location)}/${encodeURIComponent(threadId)}/place`,
    { method: "PUT", body: JSON.stringify({ sequence }) }
  )
}
