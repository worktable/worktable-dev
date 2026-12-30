import type { WorktableLogo } from "../../../packages/types/src/recognition"
import type { QueryClient } from "@tanstack/react-query"
import type { PersonalNavigation } from "../../../packages/types/src/personal-navigation"

// Where the app reads from. A route is also its answer's key in the cache.
export interface Workspace {
  id: string
  name: string
  color?: string | null
  logo?: WorktableLogo | null
  person?: {
    id: string
    name: string
    /** How Activity names them as its actor. */
    activityId?: string
  }
  contentEpoch?: string
  teamContext?: { memberId?: string }
  /** Current names, by participant and by Activity's actor. */
  presentations?: Record<
    string,
    {
      id?: string
      name?: string
      icon?: string | null
      platform?: string
      photo?: string | null
    }
  >
  /** How documents are kept: 2 has drawings. */
  storageVersion?: number
  /** Their groups and pins. Null until arranged; absent when they have none. */
  navigation?: PersonalNavigation | null
}
export type Conversation = {
  id: string
  space?: string
  title: string
  target?: string
}
/** Whose session this is. What's kept on the phone is kept per scope. */
export function scopeOf(workspace: Workspace) {
  return JSON.stringify({
    id: workspace.id,
    viewer: workspace.person?.id ?? "",
    epoch: workspace.contentEpoch ?? "",
  })
}
const zone = "timezoneOffset=" + new Date().getTimezoneOffset()
/** The newest work, a Space at a time, and this person's pins. */
export const homeFeed = "home?limit=6&" + zone
/** What everyone did, a page at a time, for whom and where it is asked. */
export const activityFeed = ({
  space,
  actor,
  id,
}: {
  space?: string
  actor?: string
  /** One actor, such as a single agent. */
  id?: string
}) =>
  "activity?limit=50&" +
  zone +
  (space ? "&spaceId=" + encodeURIComponent(space) : "") +
  (actor ? "&actor=" + actor : "") +
  (id ? "&actorId=" + encodeURIComponent(id) : "")

/** The newest work in one Space, and who last changed its Docs. */
export const spaceFeed = (space: string) =>
  "home?limit=14&" + zone + "&spaceId=" + encodeURIComponent(space)
export const threadList = "threads?archived=exclude"
export const archiveList = "threads?archived=only"
/** A change to a thread can take it from one list to the other. */
export const threadLists = [threadList, archiveList]
export const base = (space?: string) =>
  space ? "spaces/" + encodeURIComponent(space) + "/threads" : "threads"
export const detail = (t: Pick<Conversation, "id" | "space">) =>
  base(t.space) + "/" + t.id

/** What was shared in the thread at this path. */
export const sharedFiles = (path: string) => path + "/shared"

export function refresh(client: QueryClient, ...paths: string[]) {
  for (const path of paths)
    void client.invalidateQueries({ queryKey: [path], exact: true })
}

export const spaceAt = (space: string) => "spaces/" + encodeURIComponent(space)
export const documentsAt = (space: string) => spaceAt(space) + "/documents"
/** With the archived ones, which the usual list leaves out. */
export const allDocuments = (space: string) =>
  documentsAt(space) + "?includeArchived=true"
/** A Doc by its path, for what only Docs with a title can do. */
export const docAt = (space: string, path: string) =>
  spaceAt(space) + "/docs/" + path.split("/").map(encodeURIComponent).join("/")

const listsIn = (space: string) => [
  spaceFeed(space),
  documentsAt(space),
  allDocuments(space),
  spaceAt(space),
]
/** Everything that lists the Docs of these Spaces. */
export const workLists = (...spaces: string[]) => [
  homeFeed,
  ...spaces.flatMap(listsIn),
]
/** Everything that shows what is in a Space, its Records included. */
export const workIn = (space: string) => [
  ...workLists(space),
  spaceAt(space) + "/records",
]

/** A Doc changed: everything that lists it, on Home and in its Space. */
export function refreshWork(client: QueryClient, ...spaces: string[]) {
  refresh(client, ...workLists(...spaces))
  // What was found may have another name now, or be gone.
  void client.invalidateQueries({
    predicate: ({ queryKey }) => String(queryKey[0]).startsWith("search?"),
  })
}
