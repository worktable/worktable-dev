import { documentPathKey } from "./document-views"
import type { TreeNode } from "./tree"

// Where things are in a Space, and what moving and renaming them means. The
// web app and the mobile app both go by these.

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

/**
 * What a refusal to use a taken name says, given what the server said. Null
 * when it refused for something else.
 */
export function takenNameWords(
  message: string,
  newPath: string,
  kind: "doc" | "folder"
): string | null {
  if (!message.startsWith("Target path already exists")) return null
  // The server names the path that's taken: for a folder, it can be a Doc
  // inside it rather than the folder.
  const held =
    /^Target path already exists: (.+?)(?:\. An archived document has it\b.*)?$/s.exec(
      message
    )?.[1] ?? newPath
  const name = held.split("/").at(-1)
  // An archived Doc is out of sight, so say that's what holds the name.
  if (message.includes("An archived document has it")) {
    return `An archived doc named ${name} is already here.`
  }
  return `A ${held === newPath ? kind : "doc"} named ${name} already exists here.`
}
