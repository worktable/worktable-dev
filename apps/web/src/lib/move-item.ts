import { HttpError } from "@/lib/http"
import { DrawingUnsavedError } from "@/lib/drawing-drafts"
import { documentPathKey } from "@/lib/document-views"
import type { TreeNode } from "@/lib/tree"
import {
  moveDocumentFolder,
  moveDocumentToSpace,
  mutateDocument,
} from "@/lib/documents-api"
import { moveWidget } from "@/lib/widgets-api"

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

/** The folder a path is in; "" at the top of its Space. */
export function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash === -1 ? "" : path.slice(0, slash)
}

/** Where an item lands in a folder: the same name, in that folder. */
export function pathInFolder(path: string, folder: string): string {
  const name = path.split("/").at(-1) ?? path
  return folder ? `${folder}/${name}` : name
}

/**
 * A typed folder name as a path segment, the way the server names folders
 * ("Team Notes" becomes "team-notes"; the sidebar shows it as "Team Notes").
 * Empty when nothing in the name can make one.
 */
export function folderSegment(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64)
    .replace(/-+$/, "")
}

/** A folder Move can put the item in, in the order the sidebar lists it. */
export interface DestinationFolder {
  node: TreeNode
  depth: number
}

/**
 * The folders an item can move into: every folder in the Space's live tree,
 * a Doc that holds others included, except the item and what's inside it.
 */
export function destinationFolders(
  tree: readonly TreeNode[],
  itemPath: string
): DestinationFolder[] {
  const item = documentPathKey(itemPath)
  const folders: DestinationFolder[] = []
  const walk = (nodes: readonly TreeNode[], depth: number) => {
    for (const node of nodes) {
      if (!node.isFolder) continue
      const key = documentPathKey(node.path)
      if (key === item || key.startsWith(`${item}/`)) continue
      folders.push({ node, depth })
      walk(node.children, depth + 1)
    }
  }
  walk(tree, 0)
  return folders
}

/** Where a moved route goes: a path at or below the item follows it. */
export function followMove(
  routePath: string,
  from: string,
  to: string
): string | null {
  const route = documentPathKey(routePath)
  const item = documentPathKey(from)
  if (route === item) return to
  if (!route.startsWith(`${item}/`)) return null
  // What's below keeps its segments as the route spells them; the moved
  // part may be spelled in another case or Unicode form.
  const below = routePath.split("/").slice(from.split("/").length)
  return [to, ...below].join("/")
}

/** How the server moves this item. */
export type MoveKind =
  /** A folder, or a Doc with things under it: they move together. */
  | "folder"
  | "html"
  | "document"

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
  if (
    !(error instanceof HttpError) ||
    error.status !== 409 ||
    !error.message.startsWith("Target path already exists")
  ) {
    return null
  }
  // The server names the path that's taken: for a folder, it can be a Doc
  // inside it rather than the folder.
  const held =
    /^Target path already exists: (.+?)(?:\. An archived document has it\b.*)?$/s.exec(
      error.message
    )?.[1] ?? newPath
  const name = held.split("/").at(-1)
  // An archived Doc is out of sight, so say that's what holds the name.
  if (error.message.includes("An archived document has it")) {
    return `An archived doc named ${name} is already here.`
  }
  return `A ${held === newPath ? kind : "doc"} named ${name} already exists here.`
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
