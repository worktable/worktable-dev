// ============================================================
// What a live connection may see and change
// ============================================================
//
// Shared by the browser's sockets (index.ts) and the panel's, which run over
// an agent's connection instead (mcp/panel/sockets.ts).

import { docStat, getDocCollaborationCacheEpoch } from "./store.ts"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import {
  assertCurrentTeamIdentity,
  canAccessSpace,
  canAccessWorktableThreads,
} from "./team-policy.ts"
import { hasScope, type TokenIdentity } from "./token-store.ts"

export function realtimeWorktableThreads(
  identity: TokenIdentity
): () => boolean {
  return () => {
    try {
      assertCurrentTeamIdentity(identity)
      return canAccessWorktableThreads("read", identity)
    } catch {
      return false
    }
  }
}

export function realtimePolicy(
  identity: TokenIdentity
): (spaceId?: string, edit?: boolean) => boolean {
  return (spaceId, edit = false) => {
    try {
      assertCurrentTeamIdentity(identity)
      return (
        !spaceId || canAccessSpace(spaceId, edit ? "edit" : "read", identity)
      )
    } catch {
      return false
    }
  }
}

export interface RealtimeAccess {
  canReadDocs: boolean
  canReadWidgets: boolean
  canReadRecords: boolean
  canReadAnnotations: boolean
  canReadThreads: boolean
  canReadAny: boolean
}

export function realtimeAccess(identity: TokenIdentity): RealtimeAccess {
  const canReadDocs = hasScope(identity.scopes, "docs:read")
  const canReadWidgets = hasScope(identity.scopes, "widgets:read")
  const canReadRecords = hasScope(identity.scopes, "records:read")
  const canReadAnnotations = hasScope(identity.scopes, "annotations:read")
  const canReadThreads = hasScope(identity.scopes, "threads:read")
  return {
    canReadDocs,
    canReadWidgets,
    canReadRecords,
    canReadAnnotations,
    canReadThreads,
    canReadAny:
      canReadDocs ||
      canReadWidgets ||
      canReadRecords ||
      canReadAnnotations ||
      canReadThreads,
  }
}

/**
 * Why a person can't type in a Doc's live room, or null when they can. Rooms
 * record what they are sent as the person's own edits, so only a person's
 * identity is let in; agents write through REST and MCP.
 */
export async function docRoomRefusal(
  identity: TokenIdentity,
  spaceId: string,
  docPath: string,
  params: URLSearchParams
): Promise<{ status: 403 | 404 | 409; message: string } | null> {
  if (
    identity.principal.type !== "human" ||
    !hasScope(identity.scopes, "docs:write") ||
    !realtimePolicy(identity)(spaceId, true)
  )
    return { status: 403, message: "Forbidden" }
  // Existence and format only: opening the room reads the content, and
  // a live room already holds it.
  const doc = await docStat(spaceId, docPath)
  if (!doc) return { status: 404, message: "Document not found" }
  if (doc.format === "md")
    return { status: 409, message: "Markdown documents are read-only" }
  const epoch = params.get("collaborationEpoch")
  const cacheEpoch = params.get("collaborationCacheEpoch")
  const expectedCacheEpoch = await getDocCollaborationCacheEpoch(
    spaceId,
    docPath
  )
  if (
    !epoch ||
    epoch !== (await getWorkspaceCollaborationEpoch()) ||
    (cacheEpoch
      ? cacheEpoch !== expectedCacheEpoch
      : expectedCacheEpoch !== "legacy")
  )
    return {
      status: 409,
      message: "Collaboration session expired; reload the document",
    }
  // Access can change while the checks above read the disk.
  return realtimePolicy(identity)(spaceId, true)
    ? null
    : { status: 403, message: "Forbidden" }
}
