import type {
  ActivityActor,
  DocumentListItem,
  DocumentSummary,
  HomeEditors,
  HomeFeed,
} from "@worktable/types"
import { isEmbeddedFile } from "./space-document-tree"
import { datedSegment } from "./tree"

// What a Space holds, folder by folder, from its one documents list.

/** A folder's docs, those in the folders inside it included. */
export interface FolderFacts {
  count: number
  newest: DocumentSummary
}

/** A Space's current docs, without the images other docs show. */
export function currentDocuments(
  items: readonly DocumentListItem[] | undefined
): DocumentSummary[] {
  return (items ?? []).filter(
    (item): item is DocumentSummary =>
      item.kind === "document" && !item.archived && !isEmbeddedFile(item)
  )
}

const changedAt = (document: DocumentSummary) =>
  document.updatedAt ? Date.parse(document.updatedAt) : 0

export function newestDocuments(
  documents: readonly DocumentSummary[]
): DocumentSummary[] {
  return [...documents].sort((a, b) => changedAt(b) - changedAt(a))
}

/** Every folder in the Space by its path, with how much it holds. */
export function folderFacts(
  documents: readonly DocumentSummary[]
): Map<string, FolderFacts> {
  const facts = new Map<string, FolderFacts>()
  for (const document of documents) {
    for (
      let slash = document.path.indexOf("/");
      slash !== -1;
      slash = document.path.indexOf("/", slash + 1)
    ) {
      const folder = document.path.slice(0, slash)
      const known = facts.get(folder)
      if (!known) {
        facts.set(folder, { count: 1, newest: document })
        continue
      }
      known.count += 1
      if (changedAt(document) > changedAt(known.newest)) known.newest = document
    }
  }
  return facts
}

/** Who last changed a doc, where the Space's history says. */
export function editorOf(
  editors: HomeEditors | undefined,
  path: string
): ActivityActor | undefined {
  const index =
    editors && Object.hasOwn(editors.byPath, path)
      ? editors.byPath[path]
      : undefined
  return index === undefined ? undefined : editors!.actors[index]
}

/** The top-level folder a doc is in, if any. */
export function topFolder(path: string): string | null {
  const slash = path.indexOf("/")
  return slash === -1 ? null : path.slice(0, slash)
}

export const folderLabel = (path: string) =>
  datedSegment(path.split("/").at(-1) ?? path).label

/** A folder or doc at the top of a Space, as its file list shows it. */
export interface SpaceFile {
  path: string
  name: string
  /** Set for a folder: how many docs it holds. */
  count?: number
  /** Set for a doc. */
  document?: DocumentSummary
  /** What changed last, for a folder. */
  lastTitle?: string
  actors: ActivityActor[]
  /** When it last changed, in ms; 0 when unknown. */
  at: number
}

/** Everything at the top of a Space: its folders, then its loose docs. */
export function spaceFiles(
  documents: readonly DocumentSummary[],
  facts: ReadonlyMap<string, FolderFacts>,
  feed: HomeFeed | undefined
): SpaceFile[] {
  const places = new Map((feed?.places ?? []).map((place) => [place.id, place]))
  const files: SpaceFile[] = []
  for (const [path, { count, newest }] of facts) {
    if (path.includes("/")) continue
    const place = places.get(path)
    // The phone app can be talking to a server that doesn't send these yet.
    const last = place?.runs?.[0]?.docs[0]
    const editor = editorOf(feed?.editors, newest.path)
    files.push({
      path,
      name: folderLabel(path),
      count,
      lastTitle: last?.title ?? newest.title,
      actors: place?.actors ?? (editor ? [editor] : []),
      at: last ? Date.parse(last.at) : changedAt(newest),
    })
  }
  for (const document of documents) {
    if (document.path.includes("/")) continue
    const editor = editorOf(feed?.editors, document.path)
    files.push({
      path: document.path,
      name: document.title,
      document,
      actors: editor ? [editor] : [],
      at: changedAt(document),
    })
  }
  return files
}

export type FileSort = "name" | "when"

export function sortFiles(
  files: readonly SpaceFile[],
  sort: FileSort
): SpaceFile[] {
  return [...files].sort((a, b) =>
    sort === "when"
      ? b.at - a.at || a.name.localeCompare(b.name)
      : Number(Boolean(a.document)) - Number(Boolean(b.document)) ||
        a.name.localeCompare(b.name, undefined, { numeric: true })
  )
}
