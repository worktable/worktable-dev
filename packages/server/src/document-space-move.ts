// ============================================================
// Move one Doc or file to another Space
// ============================================================
//
// Who may move it, what is refused, and what the move reports. The lifecycle
// journal does the move itself (`moveDurableDocumentToSpaceLocked`), and
// `document-space-move-records.ts` brings along what other stores keep.
//
// The first version moves one Doc, HTML Doc, drawing or file at a time.
// Links don't follow: nothing can link from one Space into another, so the
// move says which links, Record fields and images stay behind.

import { existsSync } from "node:fs"
import { join } from "node:path"
import {
  CanonicalIdSchema,
  type DocumentFormatClaim,
  type DocumentId,
} from "@worktable/types"
import { recordActivity } from "./activity-log.ts"
import { BUILTIN_DOCUMENT_FORMATS } from "./document-format-registry.ts"
import { documentEntryIsArchived } from "./document-occupant.ts"
import { noteDocumentActivity } from "./document-activity.ts"
import { formatsWritableWith } from "./document-folder-move.ts"
import {
  didDocumentLifecyclePreserveGeneration,
  moveDurableDocumentToSpaceLocked,
  type DurableSpaceMoveOutcome,
} from "./document-lifecycle-journal.ts"
import {
  analyzeDocumentPath,
  documentPathKeyIsBelow,
  newPathRefusal,
} from "./document-path.ts"
import {
  readDocumentCatalogSnapshot,
  readDocumentIdentities,
} from "./document-query.ts"
import {
  DocumentWriteError,
  readRegisteredDocumentSource,
  refusedPathError,
} from "./document-write-service.ts"
import { peekDocReferrers, settleDocReferrers } from "./doc-referrers.ts"
import { withDocGenerationLocks } from "./doc-generation-lock.ts"
import { withDocPathLock } from "./doc-path-lock.ts"
import { getDocLinks } from "./link-graph.ts"
import { listDocumentShareLinks } from "./share-links-store.ts"
import { shareLinkEndsOnMove } from "./document-space-move-records.ts"
import { assertSpaceAccess } from "./team-policy.ts"
import { hasScope } from "./token-store.ts"
import { inferWidgetRecordPermissions } from "./widget-authoring.ts"
import {
  readWidgetDocument,
  withWidgetTopologyLock,
  withWidgetWriteLock,
} from "./widget-store.ts"
import { getSpacesDir } from "./workspace.ts"
import { yjsManager } from "./yjs-manager.ts"
import { logError } from "./debug-log.ts"

/** How many paths a report names of each kind; counts are whole. */
const REPORT_PATHS = 10

/** Some of what stays behind, counted whole. */
export interface LeftBehind {
  count: number
  /** Up to ten of them: paths, or `collection/record` for Records. */
  items: string[]
}

/** What doesn't follow a Doc to another Space. */
export interface SpaceMoveLeftBehind {
  /** Docs and HTML Docs in the old Space that link to it or open it. */
  links: LeftBehind
  /**
   * Records in the old Space whose Doc fields point at it. Only for a caller
   * that may read Records.
   */
  records?: LeftBehind
  /** What it links to or shows from the old Space: Docs, images, files. */
  ownLinks: LeftBehind
}

export interface DocumentSpaceMoveResult {
  documentId: DocumentId
  fromSpaceId: string
  from: string
  spaceId: string
  to: string
  path: string
  format: DocumentFormatClaim
  sourceRevision?: string
  leftBehind: SpaceMoveLeftBehind
  /** Share links that work at the new place, and those that ended. */
  shareLinks: { kept: number; ended: number }
}

function leftBehind(items: readonly string[]): LeftBehind {
  const unique = [...new Set(items)].sort()
  return { count: unique.length, items: unique.slice(0, REPORT_PATHS) }
}

function sameKey(left: string, right: string): boolean {
  const key = analyzeDocumentPath(left).comparisonKey
  return key !== null && key === analyzeDocumentPath(right).comparisonKey
}

async function whatStaysBehind(
  spaceId: string,
  path: string,
  recordsReadable: boolean
): Promise<SpaceMoveLeftBehind> {
  const { links, backlinks } = await getDocLinks(spaceId, path)
  let referrers = peekDocReferrers(spaceId, path)
  if (!referrers) {
    await settleDocReferrers(spaceId)
    referrers = peekDocReferrers(spaceId, path) ?? []
  }
  return {
    links: leftBehind([
      ...backlinks.filter((source) => !sameKey(source, path)),
      ...referrers.flatMap((referrer) =>
        referrer.kind === "html" ? [referrer.path] : []
      ),
    ]),
    ...(recordsReadable
      ? {
          records: leftBehind(
            referrers.flatMap((referrer) =>
              referrer.kind === "record"
                ? [`${referrer.collectionId}/${referrer.recordId}`]
                : []
            )
          ),
        }
      : {}),
    ownLinks: leftBehind(
      links.flatMap((link) =>
        link.resolved && !sameKey(link.resolvedPath, path)
          ? [link.resolvedPath]
          : []
      )
    ),
  }
}

/** Whether an HTML Doc reads or writes Records, which stay in its Space. */
async function usesRecords(spaceId: string, path: string): Promise<boolean> {
  const { data } = await readWidgetDocument(spaceId, path)
  if (!data) return false
  return (
    Object.keys(data.widget.permissions.records).length > 0 ||
    Object.keys(inferWidgetRecordPermissions(data.html)).length > 0
  )
}

/** The revision a moved Doc or file has at its new place. */
async function revisionAt(
  spaceId: string,
  path: string,
  format: DocumentFormatClaim
): Promise<string | undefined> {
  try {
    if (format.id === BUILTIN_DOCUMENT_FORMATS.file) {
      // Loaded here: that module reads through the write service.
      const { readCurrentFileSource } = await import("./current-file-source.ts")
      return (await readCurrentFileSource({ spaceId, path }))?.sourceRevision
    }
    return (await readRegisteredDocumentSource({ spaceId, path })).sourceRevision
  } catch {
    // The move stands; the next read names its revision.
    return undefined
  }
}

/**
 * Move a Doc or file to another Space, by the same path unless `to` names
 * another. Needs edit on both Spaces, and for an agent narrowed by scopes,
 * the scope its format needs.
 */
export async function moveRegisteredDocumentToSpace(options: {
  spaceId: string
  path: string
  toSpaceId: string
  to?: string
  scopes?: readonly string[]
}): Promise<DocumentSpaceMoveResult> {
  const { spaceId, toSpaceId } = options
  assertSpaceAccess(spaceId, "edit")
  assertSpaceAccess(toSpaceId, "edit")
  if (spaceId === toSpaceId) {
    throw new DocumentWriteError("invalid", "Choose another Space to move it to")
  }
  if (
    !CanonicalIdSchema.safeParse(toSpaceId).success ||
    !existsSync(join(getSpacesDir(), toSpaceId, "space.json"))
  ) {
    throw new DocumentWriteError("not-found", "Space not found")
  }
  const target = await readDocumentIdentities(toSpaceId)
  if (target.identities.spaceArchived) {
    throw new DocumentWriteError(
      "conflict",
      "Restore that Space before moving anything into it"
    )
  }

  const catalog = await readDocumentCatalogSnapshot(spaceId)
  const entry = catalog.entries.find(
    (candidate) =>
      candidate.kind === "document" &&
      sameKey(candidate.descriptor.path, options.path)
  )
  if (!entry || entry.kind !== "document") {
    throw new DocumentWriteError("not-found", "Document not found")
  }
  const path = entry.descriptor.path
  if (path !== options.path) {
    throw new DocumentWriteError(
      "conflict",
      "Document mutations require the current document path"
    )
  }
  const format = entry.descriptor.format
  const formats = formatsWritableWith(options.scopes)
  if (formats && !formats.has(format.id)) {
    throw new DocumentWriteError(
      "forbidden",
      "This connection can't move this kind of document"
    )
  }
  if (await documentEntryIsArchived(spaceId, entry)) {
    throw new DocumentWriteError(
      "conflict",
      "Restore this document before moving it to another Space"
    )
  }
  const key = analyzeDocumentPath(path).comparisonKey
  if (
    key &&
    catalog.entries.some((candidate) => {
      const candidateKey =
        candidate.kind === "conflict"
          ? candidate.pathKey
          : analyzeDocumentPath(candidate.descriptor.path).comparisonKey
      return candidateKey !== null && documentPathKeyIsBelow(candidateKey, key)
    })
  ) {
    throw new DocumentWriteError(
      "conflict",
      "Move what is in this document's folder first: a document moves to another Space on its own"
    )
  }
  const usesRecordsRefusal =
    "This HTML Doc uses Records, which stay in their Space, so it can't move to another Space"
  if (
    format.id === BUILTIN_DOCUMENT_FORMATS.html &&
    (await usesRecords(spaceId, path))
  ) {
    throw new DocumentWriteError("conflict", usesRecordsRefusal)
  }
  const to = options.to ?? path
  // Nothing moves to a hidden path; the refusal says why.
  const refusal = newPathRefusal(to, {
    fileName: format.id === BUILTIN_DOCUMENT_FORMATS.file,
  })
  if (refusal) throw refusedPathError(refusal)
  const documentId = entry.handle.documentId

  // Read before the move: afterwards nothing in the old Space points here.
  // Which Records point at it is Records data, as a Doc's page treats it.
  const staying = await whatStaysBehind(
    spaceId,
    path,
    !options.scopes || hasScope([...options.scopes], "records:read")
  )
  const links = listDocumentShareLinks(spaceId, documentId)
  const ending = links.filter((link) => shareLinkEndsOnMove(link, toSpaceId))
  const shareLinks = { kept: links.length - ending.length, ended: ending.length }

  const [first, second] = [spaceId, toSpaceId].sort() as [string, string]
  const journaled = () =>
    moveDurableDocumentToSpaceLocked({
      fromSpaceId: spaceId,
      toSpaceId,
      from: path,
      to,
    })
  // An HTML Doc saves its state under its own lock, not the path lock: hold
  // it at both ends, so a save lands wholly before the move or after it.
  const html = format.id === BUILTIN_DOCUMENT_FORMATS.html
  const withHtmlLocks = (
    operation: typeof journaled
  ): Promise<DurableSpaceMoveOutcome> =>
    html
      ? withWidgetTopologyLock(first, () =>
          withWidgetTopologyLock(second, () =>
            withWidgetWriteLock(spaceId, path, () =>
              withWidgetWriteLock(toSpaceId, to, async () =>
                // Asked again under its lock: a save may have added Records.
                (await usesRecords(spaceId, path))
                  ? { handled: true, error: usesRecordsRefusal }
                  : operation()
              )
            )
          )
        )
      : operation()
  const locked = async () => {
    try {
      const moved = await withDocPathLock(first, () =>
        withDocPathLock(second, () => withHtmlLocks(journaled))
      )
      if (moved.error) {
        return { ok: false as const, error: new DocumentWriteError("conflict", moved.error) }
      }
      if (!moved.handled || !moved.documentId) {
        return {
          ok: false as const,
          error: new DocumentWriteError("not-found", "Document not found"),
        }
      }
      return { ok: true as const, documentId: moved.documentId }
    } catch (error) {
      if (error instanceof DocumentWriteError) return { ok: false as const, error }
      throw error
    }
  }
  // A Doc open for editing has a live room. The move lets its editors go,
  // after keeping what they typed, and retires the room once it commits.
  const outcome = await withDocGenerationLocks([{ spaceId, docPath: path }], () =>
    yjsManager.withDocGenerationTransitions(
      spaceId,
      [path],
      locked,
      (result) => result.ok,
      didDocumentLifecyclePreserveGeneration
    )
  )
  if (!outcome.ok) throw outcome.error

  try {
    recordActivity({
      spaceId,
      action: "doc.moved",
      target: { kind: "doc", path, documentId },
      from: path,
      to,
      toSpaceId,
    })
    recordActivity({
      spaceId: toSpaceId,
      action: "doc.moved",
      target: { kind: "doc", path: to, documentId },
      from: path,
      to,
      fromSpaceId: spaceId,
    })
  } catch (error) {
    console.error("[space-move] could not note the move:", logError(error))
  }
  await noteDocumentActivity(toSpaceId, [to])
  const sourceRevision = await revisionAt(toSpaceId, to, format)
  return {
    documentId: outcome.documentId,
    fromSpaceId: spaceId,
    from: path,
    spaceId: toSpaceId,
    to,
    path: to,
    format,
    ...(sourceRevision !== undefined ? { sourceRevision } : {}),
    leftBehind: staying,
    shareLinks,
  }
}
