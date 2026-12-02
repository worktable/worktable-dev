// Whether a document is archived, and what holds a path a move or rename
// wants, said so a person can act on it.

import type { DocumentCatalogEntry } from "./document-catalog.ts"
import { targetTakenMessage } from "./document-path.ts"
import { getDocArchiveInfo } from "./store.ts"

/**
 * Whether a catalog document is archived. A Doc keeps that in its Space's
 * Doc metadata, so its catalog entry doesn't say; other documents' do.
 */
export async function documentEntryIsArchived(
  spaceId: string,
  entry: DocumentCatalogEntry
): Promise<boolean> {
  if (entry.kind !== "document") return false
  if (entry.handle.archived) return true
  if (entry.handle.archiveProvider !== "legacy-doc-metadata") return false
  return (await getDocArchiveInfo(spaceId, entry.descriptor.path)) !== undefined
}

/** Why a move or rename can't take a path this document holds. */
export async function occupiedPathMessage(
  spaceId: string,
  path: string,
  entry: DocumentCatalogEntry
): Promise<string> {
  return targetTakenMessage(path, await documentEntryIsArchived(spaceId, entry))
}
