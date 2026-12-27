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
  teamContext?: object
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

/** A Doc changed: everything that lists it, on Home and in its Space. */
export function refreshWork(client: QueryClient, space?: string) {
  const at = space && "spaces/" + encodeURIComponent(space)
  refresh(
    client,
    homeFeed,
    ...(space ? [spaceFeed(space), at + "/documents", at!] : [])
  )
}
