import { HttpError } from "@/lib/http"
import { DrawingUnsavedError } from "@/lib/drawing-drafts"
import { takenNameWords } from "@/lib/item-paths"
import {
  moveDocumentFolder,
  moveDocumentToSpace,
  mutateDocument,
} from "@/lib/documents-api"
import { moveWidget } from "@/lib/widgets-api"

export * from "@/lib/item-paths"

/** Something in a Space that Move can take somewhere else. */
export interface MoveTarget {
  spaceId: string
  path: string
}

// Any row or page menu opens the one Move dialog, wherever it's mounted: a
// tiny signal rather than shared state, as Settings opens the welcome.
const listeners = new Set<(target: MoveTarget) => void>()

/** Open the Move dialog for this item. */
export function openMove(target: MoveTarget): void {
  for (const listener of listeners) listener(target)
}

/** The Move dialog listens for items to move; returns the unsubscribe. */
export function onOpenMove(listener: (target: MoveTarget) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** How the server moves this item. */
export type MoveKind =
  /** A folder, or a Doc with things under it: they move together. */
  "folder" | "html" | "document"

/** Where a move left an item, and what of its links didn't follow it. */
export interface MovedItem {
  spaceId: string
  to: string
  renamed: Array<{ from: string; to: string }>
  /** Docs and Records in the old Space whose links to it no longer reach it. */
  linksLeft?: number
}

/**
 * Move an item to a new path, in its Space or, one Doc or file at a time,
 * in another; and answer where it is now. The server may adjust the path it
 * was given, so callers follow the answer.
 */
export async function moveItem(
  spaceId: string,
  kind: MoveKind,
  path: string,
  to: string,
  toSpaceId: string = spaceId
): Promise<MovedItem> {
  if (toSpaceId !== spaceId) {
    const result = await moveDocumentToSpace(spaceId, path, toSpaceId, to)
    const { links, records } = result.leftBehind
    return {
      spaceId: result.spaceId,
      to: result.path,
      renamed: [{ from: path, to: result.path }],
      linksLeft: links.count + (records?.count ?? 0),
    }
  }
  return { spaceId, ...(await moveInSpace(spaceId, kind, path, to)) }
}

async function moveInSpace(
  spaceId: string,
  kind: MoveKind,
  path: string,
  to: string
): Promise<{ to: string; renamed: Array<{ from: string; to: string }> }> {
  if (kind === "folder") {
    const result = await moveDocumentFolder(spaceId, path, to, true)
    return { to: result.newPath, renamed: result.renamed }
  }
  if (kind === "html") {
    const result = await moveWidget(spaceId, path, to)
    return { to: result.to, renamed: [{ from: path, to: result.to }] }
  }
  const result = await mutateDocument(spaceId, "move", path, to)
  const moved = result.to ?? to
  return { to: moved, renamed: [{ from: path, to: moved }] }
}

/** Why a move or rename refused a hidden name, as the server says it. */
export function hiddenNameError(error: unknown): string | null {
  return error instanceof HttpError &&
    (error.body as { code?: unknown } | null)?.code === "HIDDEN_NAME"
    ? error.message
    : null
}

/** Why a move or rename failed when the name is already taken there. */
export function takenNameError(
  error: unknown,
  newPath: string,
  kind: "doc" | "folder"
): string | null {
  return error instanceof HttpError && error.status === 409
    ? takenNameWords(error.message, newPath, kind)
    : null
}

/** Why a move was refused, in words the person can act on, if there are any. */
export function moveRefusal(
  error: unknown,
  newPath: string,
  kind: "doc" | "folder"
): string | null {
  return (
    hiddenNameError(error) ??
    takenNameError(error, newPath, kind) ??
    (error instanceof DrawingUnsavedError ? error.message : null)
  )
}
