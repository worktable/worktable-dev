// ============================================================
// What follows a Doc to another Space, after the move commits
// ============================================================
//
// The lifecycle journal moves a Doc's file, history and data between Spaces.
// Stores outside the workspace name the Doc by its Space as well: share
// links, visitor comments, derived contents, the pruned-history record,
// comment deliveries and the skill library. This brings them along once the
// move has committed, and runs again after a crash until it has finished, so
// every step is safe to repeat.

import type { DocumentId } from "@worktable/types"
import { logError } from "./debug-log.ts"
import { derivedStore } from "./derived-store.ts"
import { invalidateLinkGraph } from "./link-graph.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { creatorMayRead } from "./share-policy.ts"
import {
  moveDocumentShareLinks,
  type StoredShareLink,
} from "./share-links-store.ts"
import { moveLibraryDoc } from "./skill-libraries.ts"
import { moveCommentGroups } from "./pending-list.ts"
import { movePrunedItem } from "./storage-pruned.ts"
import { moveCommentDeliveries } from "./thread-delivery-store.ts"
import { moveVisitorComments } from "./visitor-comment-store.ts"
import { runWithoutTeamIdentity } from "./team-policy.ts"

export interface SpaceMoveEndpoint {
  spaceId: string
  path: string
}

/**
 * Whether a share link ends when its Doc moves: one that opens Records
 * names collections of the old Space, and one whose maker can't open the
 * new Space would show them what they can't see.
 */
export function shareLinkEndsOnMove(
  link: Pick<StoredShareLink, "grant" | "createdById">,
  toSpaceId: string
): boolean {
  return (
    Object.keys(link.grant?.collections ?? {}).length > 0 ||
    !creatorMayRead(link.createdById, toSpaceId)
  )
}

export async function followSpaceMove(move: {
  documentId: DocumentId
  from: SpaceMoveEndpoint
  to: SpaceMoveEndpoint
}): Promise<void> {
  const { documentId, from, to } = move
  // Upkeep for the whole Worktable, whoever moved it.
  await runWithoutTeamIdentity(async () => {
    moveDocumentShareLinks(from.spaceId, to.spaceId, documentId, (link) =>
      shareLinkEndsOnMove(link, to.spaceId)
    )
    if (!moveVisitorComments(from.spaceId, to.spaceId, documentId)) {
      throw new Error("visitor comments are held; the move finishes on retry")
    }
    try {
      derivedStore().moveItem(from.spaceId, to.spaceId, documentId)
    } catch (error) {
      // Derived output is rebuilt from the file when it is missing.
      console.warn("[space-move] derived output stays behind:", logError(error))
    }
    await movePrunedItem(from.spaceId, to.spaceId, documentId)
    // Pending first, so neither Space's rescan closes what is still asked.
    await moveCommentGroups(from.spaceId, to.spaceId, documentId)
    await moveCommentDeliveries(from.spaceId, to.spaceId, documentId)
    await moveLibraryDoc(documentId, from.spaceId, to.spaceId)
  })
  invalidateSearchIndex({ spaceId: from.spaceId, path: from.path })
  invalidateSearchIndex({ spaceId: to.spaceId, path: to.path })
  invalidateLinkGraph()
}
