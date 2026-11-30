// ============================================================
// Document rename lifecycle
// ============================================================
//
// A rename is one lifecycle operation regardless of transport. REST and MCP
// both come through here so the portable file/history/meta move cannot drift
// from live Yjs state, annotations, derived indexes, or events.
//
// This module deliberately does not inspect or rewrite document content.
// Rename-stable links are provided by the portable aliases recorded here;
// document content itself remains untouched.

import { noteDocsMoved, noteDocumentActivity } from "./document-activity.ts"
import {
  docExists,
  docStat,
  getDocArchiveInfo,
  listDocsByPrefix,
  renameDoc,
  sanitizeDocPath,
} from "./store.ts"
import { DocPathMoveConflictError, yjsManager } from "./yjs-manager.ts"
import {
  AnnotationPathMoveConflictError,
  renameAnnotationDocPath,
  validateAnnotationDocPathMoves,
} from "./annotation-store.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { wsManager } from "./ws.ts"
import { recordDocAlias } from "./doc-aliases.ts"
import { withDocPathLock } from "./doc-path-lock.ts"
import { invalidateHostedDocumentShares } from "./share-lifecycle.ts"
import {
  moveDurableDocumentExactlyLocked,
  moveDurableDocumentsByPrefixLocked,
  type DurablePrefixRenameMove,
} from "./document-lifecycle-journal.ts"
import { notifyDocContentChanged } from "./content-events.ts"
import { notifyWorkspaceChangeAndWait } from "./workspace-events.ts"
import { DOCUMENT_STORAGE_PROFILE_IDS } from "./document-storage-profile.ts"
import {
  catalogHasDocumentsBelow,
  formatsWritableWith,
  hasDocumentsBelow,
  moveDocumentFolder,
} from "./document-folder-move.ts"
import { readDocumentCatalogSnapshot } from "./document-query.ts"
import { rewriteLinksAfterMove } from "./link-rewrite.ts"
import { targetTakenMessage } from "./document-path.ts"
import {
  FOLDER_OPERATION_MAX_ENTRIES,
  folderTooLargeMessage,
} from "./folder-operation-limit.ts"

export interface RenameOutcome {
  renamed: Array<{ from: string; to: string }>
  /** The caller's credential can't move what the Doc's folder holds. */
  forbidden?: true
  error: string | null
}

/** Rename one document and apply every path-keyed lifecycle update. */
export async function renameDocAndSync(
  spaceId: string,
  fromPath: string,
  toPath: string,
  /** A credential's scopes; without them the caller may move anything. */
  options: { scopes?: readonly string[] } = {}
): Promise<RenameOutcome> {
  const from = sanitizeDocPath(fromPath)
  const to = sanitizeDocPath(toPath)
  if (from === to) return renameOneDoc(spaceId, from, to, false)
  // A Doc's folder belongs to it: sub-Docs and files under it move with it,
  // as one move. A first child created while this decides is seen under the
  // lock, and the move starts again as a folder move.
  for (let pass = 0; pass < 2; pass += 1) {
    if (await hasDocumentsBelow(spaceId, from)) {
      // A credential moves only what it may write.
      const formats = formatsWritableWith(options.scopes)
      const moved = await moveDocumentFolder(spaceId, from, to, {
        ...(formats ? { formats } : {}),
      })
      if (!moved.ok && moved.kind === "forbidden") {
        return { renamed: [], forbidden: true, error: moved.error }
      }
      return moved.ok
        ? { renamed: moved.renamed, error: null }
        : { renamed: [], error: moved.error }
    }
    const outcome = await renameOneDoc(spaceId, from, to, true)
    if (outcome !== FOLDER_APPEARED) return outcome
  }
  return FOLDER_APPEARED
}

/** Rename one document alone, leaving anything under its path in place. */
export async function renameDocExactlyAndSync(
  spaceId: string,
  fromPath: string,
  toPath: string
): Promise<RenameOutcome> {
  return renameOneDoc(
    spaceId,
    sanitizeDocPath(fromPath),
    sanitizeDocPath(toPath),
    false
  )
}

/** A Doc gained a folder of its own while a move of it alone was deciding. */
const FOLDER_APPEARED: RenameOutcome = {
  renamed: [],
  error: "The Doc's folder changed during the move. Try again.",
}

/** Rename one Doc, and say so in Activity. */
async function renameOneDoc(
  spaceId: string,
  from: string,
  to: string,
  alone: boolean
): Promise<RenameOutcome> {
  const outcome = await renameOneDocUnnoted(spaceId, from, to, alone)
  if (!outcome.error) noteDocsMoved(spaceId, from, to, outcome.renamed)
  return outcome
}

async function renameOneDocUnnoted(
  spaceId: string,
  from: string,
  to: string,
  alone: boolean
): Promise<RenameOutcome> {
  if (from === to) {
    return withDocPathLock(spaceId, () =>
      renameDocAndSyncLocked(spaceId, from, to)
    )
  }
  // Answer a taken name before fencing live rooms. The fence refuses a
  // destination someone has open, which would hide the reason.
  if ((await docExists(spaceId, from)) && (await docExists(spaceId, to))) {
    return { renamed: [], error: await targetExistsError(spaceId, to) }
  }
  const outcome = await refuseBusyMove(() =>
    yjsManager.withDocPathMoveTransition(spaceId, from, to, () =>
      withDocPathLock(spaceId, async () => {
        if (alone) {
          // A Space that can't be read here is refused by the move itself,
          // with its own reason.
          const catalog = await readDocumentCatalogSnapshot(spaceId, {
            lockHeld: true,
          }).catch(() => null)
          if (catalog && catalogHasDocumentsBelow(catalog, from)) {
            return FOLDER_APPEARED
          }
        }
        return renameDocAndSyncLocked(spaceId, from, to)
      })
    )
  )
  // Outside the locks: rewriting links writes the Docs that hold them.
  if (!outcome.error) await rewriteLinksAfterMove(spaceId, outcome.renamed)
  return outcome
}

/** Why a rename can't take a path a Doc holds; an archived one is named so. */
async function targetExistsError(spaceId: string, path: string): Promise<string> {
  return targetTakenMessage(
    path,
    (await getDocArchiveInfo(spaceId, path)) !== undefined
  )
}

/** A move the live-room fence refused moved nothing; answer it as a conflict. */
async function refuseBusyMove(
  move: () => Promise<RenameOutcome>
): Promise<RenameOutcome> {
  try {
    return await move()
  } catch (error) {
    if (error instanceof DocPathMoveConflictError) {
      return { renamed: [], error: error.message }
    }
    throw error
  }
}

async function renameDocAndSyncLocked(
  spaceId: string,
  fromPath: string,
  toPath: string
): Promise<RenameOutcome> {
  const from = sanitizeDocPath(fromPath)
  const to = sanitizeDocPath(toPath)

  // The MCP tool is idempotent. Treat caller-shaped equivalents such as
  // "/notes" and "notes" as one path, but do not turn a missing source into a
  // fake success.
  if (from === to) {
    if (!(await docExists(spaceId, from))) {
      return { renamed: [], error: `Doc not found: ${from}` }
    }
    return { renamed: [{ from, to }], error: null }
  }

  const durable = await moveDurableDocumentExactlyLocked(spaceId, from, to)
  if (durable.error) return { renamed: [], error: durable.error }
  if (durable.handled) {
    const renamed = [{ from, to }]
    notifyDocContentChanged(spaceId, from)
    notifyDocContentChanged(spaceId, to)
    await notifyWorkspaceChangeAndWait({
      type: "documentCorpus",
      spaceId,
    })
    await publishRenameSignals(spaceId, renamed)
    return { renamed, error: null }
  }

  try {
    await validateAnnotationDocPathMoves(spaceId, [{ from, to }])
  } catch (error) {
    if (error instanceof AnnotationPathMoveConflictError) {
      return { renamed: [], error: error.message }
    }
    throw error
  }

  const result = await renameDoc(spaceId, from, to)
  if (result.error) return { renamed: [], error: result.error }

  const renamed = [{ from, to }]
  await invalidateRenamedShares(spaceId, renamed)
  await finalizeRenames(spaceId, renamed)
  try {
    await recordDocAlias(spaceId, from, to, "exact")
  } catch (error) {
    await rollbackRenames(spaceId, renamed)
    throw error
  }
  return { renamed, error: null }
}

/** Rename one bounded Doc subtree as an all-or-nothing lifecycle generation. */
export async function renameDocsByPrefixAndSync(
  spaceId: string,
  fromPrefix: string,
  toPrefix: string
): Promise<RenameOutcome> {
  const from = sanitizeDocPath(fromPrefix)
  const to = sanitizeDocPath(toPrefix)
  const sourcePaths = (await listDocsByPrefix(spaceId, from)).sort((a, b) => {
    const depth = a.split("/").length - b.split("/").length
    return depth || a.localeCompare(b)
  })
  if (sourcePaths.length === 0) {
    return { renamed: [], error: `Doc not found: ${from}` }
  }
  if (from === to) return { renamed: [], error: null }
  // This route moves Docs only. A folder that also holds files moves as a
  // folder, through the documents tools.
  const catalog = await readDocumentCatalogSnapshot(spaceId)
  if (
    catalog.entries.some(
      (entry) =>
        entry.kind === "document" &&
        entry.descriptor.path.startsWith(`${from}/`) &&
        entry.descriptor.format.id === "worktable.file"
    )
  ) {
    return {
      renamed: [],
      error:
        "This folder holds files as well as Docs. Move it as a folder with move_folder, which needs documents:write.",
    }
  }
  if (sourcePaths.length > FOLDER_OPERATION_MAX_ENTRIES) {
    return {
      renamed: [],
      error: folderTooLargeMessage("move", sourcePaths.length),
    }
  }
  const planned = sourcePaths.map((path) => ({
    from: path,
    to: path === from ? to : `${to}${path.slice(from.length)}`,
    storageProfileId: DOCUMENT_STORAGE_PROFILE_IDS.legacyDocFile,
  }))
  const sources = new Set(sourcePaths)
  for (const move of planned) {
    if (!sources.has(move.to) && (await docExists(spaceId, move.to))) {
      return { renamed: [], error: await targetExistsError(spaceId, move.to) }
    }
  }
  const outcome = await refuseBusyMove(() =>
    yjsManager.withDocPathMoveTransitions(spaceId, planned, () =>
      withDocPathLock(spaceId, () =>
        renameDocsByPrefixAndSyncLocked(spaceId, from, to, planned)
      )
    )
  )
  // Outside the locks: rewriting links writes the Docs that hold them.
  if (!outcome.error) {
    await rewriteLinksAfterMove(spaceId, outcome.renamed)
    noteDocsMoved(spaceId, from, to, outcome.renamed)
  }
  return outcome
}

async function renameDocsByPrefixAndSyncLocked(
  spaceId: string,
  from: string,
  to: string,
  planned: readonly DurablePrefixRenameMove[]
): Promise<RenameOutcome> {
  const durable = await moveDurableDocumentsByPrefixLocked(
    spaceId,
    from,
    to,
    planned
  )
  if (durable.error) return { renamed: [], error: durable.error }
  if (!durable.handled || !durable.renamed) {
    return { renamed: [], error: `Doc not found: ${from}` }
  }
  const renamed = durable.renamed.map(({ from: oldPath, to: newPath }) => ({
    from: oldPath,
    to: newPath,
  }))
  for (const move of renamed) {
    notifyDocContentChanged(spaceId, move.from)
    notifyDocContentChanged(spaceId, move.to)
  }
  await notifyWorkspaceChangeAndWait({ type: "documentCorpus", spaceId })
  await publishRenameSignals(spaceId, renamed)
  return { renamed, error: null }
}

function invalidateRenamedShares(
  spaceId: string,
  moves: Array<{ from: string; to: string }>
): Promise<void> {
  return invalidateHostedDocumentShares(
    moves.flatMap(({ from, to }) =>
      [from, to].map((artifactKey) => ({
        kind: "doc" as const,
        spaceId,
        artifactKey,
      }))
    ),
    "renamed"
  )
}

async function rollbackRenames(
  spaceId: string,
  moves: Array<{ from: string; to: string }>
): Promise<void> {
  const reversed = [...moves].reverse().map(({ from, to }) => ({
    from: to,
    to: from,
  }))
  for (const move of reversed) {
    const result = await renameDoc(spaceId, move.from, move.to, {
      skipAliasChecks: true,
    })
    if (result.error) {
      throw new Error(
        `Alias persistence failed and rename rollback failed: ${result.error}`
      )
    }
  }
  await finalizeRenames(spaceId, reversed)
}

async function finalizeRenames(
  spaceId: string,
  moves: Array<{ from: string; to: string }>
): Promise<void> {
  for (const { from, to } of moves) {
    await yjsManager.renameState(spaceId, from, to)
    await renameAnnotationDocPath(spaceId, from, to)
  }

  await publishRenameSignals(spaceId, moves)
}

async function publishRenameSignals(
  spaceId: string,
  moves: Array<{ from: string; to: string }>
): Promise<void> {
  await noteDocumentActivity(
    spaceId,
    moves.map(({ to }) => to)
  )
  invalidateSearchIndex({ spaceId })

  for (const { from, to } of moves) {
    wsManager.broadcast(spaceId, {
      type: "doc_deleted",
      spaceId,
      docPath: from,
    })
    const statResult = await docStat(spaceId, to)
    wsManager.broadcast(spaceId, {
      type: "doc_update",
      spaceId,
      docPath: to,
      data: {
        path: to,
        updatedAt: statResult?.updatedAt ?? Date.now(),
        archived: await getDocArchiveInfo(spaceId, to),
      },
    })
  }
}
