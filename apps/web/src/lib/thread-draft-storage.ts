import { browserTeamCacheKey } from "./team-context"
import { currentWorkspaceContentEpoch } from "./workspace-content-state"

// Workspace reset needs to clear drafts at startup without loading the
// composer or the schemas that validate draft contents.
export const THREAD_DRAFTS_STORAGE_KEY = "worktable:thread-drafts:v1"
const THREAD_DRAFTS_CLEARED_EVENT = "worktable:thread-drafts-cleared"

export interface SessionStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function threadDraftsStorageKey(workspaceId: string): string {
  const epoch = currentWorkspaceContentEpoch()
  return `${THREAD_DRAFTS_STORAGE_KEY}:${encodeURIComponent(workspaceId)}${browserTeamCacheKey() ? `:member:${browserTeamCacheKey()}` : ""}${epoch ? `:${epoch}` : ""}`
}

export function clearPersistedThreadDrafts(
  workspaceId: string,
  storage?: SessionStorageLike
): void {
  try {
    const target =
      storage ??
      (typeof window === "undefined" ? undefined : window.sessionStorage)
    target?.removeItem(threadDraftsStorageKey(workspaceId))
    const legacy = `${THREAD_DRAFTS_STORAGE_KEY}:${encodeURIComponent(workspaceId)}`
    target?.removeItem(legacy)
    if (!storage && typeof window !== "undefined") {
      for (const key of Object.keys(window.sessionStorage))
        if (key.startsWith(`${legacy}:`)) window.sessionStorage.removeItem(key)
    }
  } catch {
    // Replacement still proceeds when storage is blocked or unavailable.
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent(THREAD_DRAFTS_CLEARED_EVENT, {
        detail: { workspaceId },
      })
    )
  }
}

export function onThreadDraftsCleared(
  workspaceId: string,
  listener: () => void
): () => void {
  if (typeof window === "undefined") return () => undefined
  const handle = (event: Event) => {
    const detail = (event as CustomEvent<{ workspaceId?: string }>).detail
    if (detail?.workspaceId === workspaceId) listener()
  }
  window.addEventListener(THREAD_DRAFTS_CLEARED_EVENT, handle)
  return () => window.removeEventListener(THREAD_DRAFTS_CLEARED_EVENT, handle)
}
