import type { NavigatorScreenParams } from "@react-navigation/native"
import type { NativeStackScreenProps } from "@react-navigation/native-stack"
import type { Destinations } from "./tabs"
import { Alert } from "./alert"
import { openLink } from "./links"
import { threadList, useSession, type Conversation, type Item } from "./session"
import type { Page, Note, Row } from "./model"

/** The views of one Space. */
export type SpaceTab = "latest" | "files" | "threads"
export type Routes = {
  /** The places in the tab bar. Everything else opens over them. */
  Start: NavigatorScreenParams<Destinations> | undefined
  /** One thing in the Inbox, and from there the ones after it. */
  Item: { id: string; jump?: number }
  /** No id yet: a thread whose first message, `job`, is on its way. */
  Conversation: Conversation & { note?: Note; job?: string; jump?: number }
  /**
   * `inbox` is the Inbox item it was opened from, finished from here too.
   * `created` starts a Doc that was just made in its title.
   */
  Web: { path: string; title?: string; inbox?: string; created?: boolean }
  Capture: { item: Note | null }
  Notes: undefined
  Activity: { space?: string } | undefined
  Space: { row: Row; folder?: string; tab?: SpaceTab }
  /** What was put away in a Space, or the Spaces that were. */
  Archived: { space?: Row; folder?: string } | undefined
  Search: { thread?: Conversation; space?: string; threads?: boolean }
  New: { space?: string; note?: Note; to?: string } | undefined
  Destination: { note: Note }
}
export type Screen<P extends keyof Routes> = NativeStackScreenProps<Routes, P>
export type Nav = Screen<"Start">["navigation"]
export function open(nav: Pick<Nav, "push">, item: Item) {
  if (item.kind === "thread") nav.push("Conversation", item.value)
  else nav.push("Web", { path: item.path })
}

/** Opens a Space or a folder, or goes back to it when that is where Back goes. */
export function toSpace(
  nav: Pick<Nav, "getState" | "goBack" | "push">,
  row: Row,
  folder = ""
) {
  const { routes } = nav.getState()
  const last = routes.at(-2)
  const params = last?.params as Routes["Space"] | undefined
  if (
    last?.name === "Space" &&
    params?.row.spaceId === row.spaceId &&
    (params?.folder ?? "") === folder
  )
    nav.goBack()
  else nav.push("Space", { row, folder: folder || undefined })
}

import { destination, tabPopCount } from "./model"
import type { ThreadListItem } from "../../../packages/types/src/threads"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import type { HomeFeed } from "../../../packages/types/src/activity"
import type { DocumentListItem } from "../../../packages/types/src/documents"
import { spaceRows } from "./model"
import { recentOpens } from "./recent"
import { homeFeed, spaceFeed } from "./routes"

/** What a Doc is called, if the app has read or opened it before. */
export function nameOf(cache: QueryClient, path: string) {
  const [page = "", space, name] =
    /^\/spaces\/([\w-]+)\/documents\/([^?#]+)/.exec(path) ?? []
  if (!space || !name) return
  let decoded = name
  try {
    decoded = decodeURIComponent(name)
  } catch {}
  const all = cache.getQueryData<{ documents: DocumentListItem[] }>([
    "spaces/" + space + "/documents",
  ])
  const newest = [spaceFeed(space), homeFeed].flatMap(
    (feed) => cache.getQueryData<HomeFeed>([feed])?.runs ?? []
  )
  const docs = [
    ...(all?.documents ?? []).filter((item) => item.kind === "document"),
    ...newest.flatMap((run) => (run.spaceId === space ? run.docs : [])),
  ]
  return (
    docs.find((doc) => doc.path === decoded)?.title ??
    recentOpens().find((open) => open.path === page)?.title
  )
}

/** Goes back to the places and opens one, or stops at a note being written. */
export function openTab(
  nav: Pick<Nav, "pop" | "popTo" | "getState">,
  page: Exclude<Page, "Notes">
) {
  const { routes } = nav.getState()
  const count = tabPopCount(routes)
  if (count < routes.length - 1) {
    if (count) nav.pop(count)
  } else nav.popTo("Start", { screen: page })
}

export type LinkNav = Pick<
  Nav,
  "push" | "pop" | "popTo" | "getState" | "goBack"
>

export function useDestination(nav: LinkNav) {
  const cache = useQueryClient()
  return (path: string, title?: string) => {
    const dest = destination(path)
    if (!dest) return false
    switch (dest.kind) {
      case "thread": {
        const item = cache
          .getQueryData<{ threads: ThreadListItem[] }>([threadList])
          ?.threads.find(
            (item: ThreadListItem) =>
              item.id === dest.id &&
              (item.location.kind === "space"
                ? item.location.spaceId
                : undefined) === dest.space
          )
        const thread = {
          id: dest.id,
          space: dest.space,
          target: dest.target,
          title: item?.title || title || "Thread",
        }
        // Reuse a nearby thread unless that would close the private note above it.
        const { routes } = nav.getState()
        const near = routes
          .slice(-2)
          .findLast(({ name }) => name === "Conversation")
        const params = near?.params as Routes["Conversation"] | undefined
        if (params?.id === dest.id && routes.at(-1)?.name !== "Capture")
          nav.popTo("Conversation", { ...thread, jump: Date.now() })
        else nav.push("Conversation", thread)
        break
      }
      case "tab":
        openTab(nav, dest.page)
        break
      case "space": {
        const spaces = cache.getQueryData(["spaces"])
        const row = spaces
          ? spaceRows(spaces).find((s) => s.spaceId === dest.id)
          : undefined
        // A cold launch can precede the Space list. Space hydrates this row
        // from the same list when it arrives.
        nav.push("Space", {
          row: row ?? {
            kind: "space",
            spaceId: dest.id,
            path: "/spaces/" + dest.id,
            title: title || "Space",
            detail: "",
          },
          folder: dest.folder,
          tab: dest.tab,
        })
        break
      }
      case "activity":
        nav.push("Activity", { space: dest.space })
        break
      case "page":
        // A link's own words are seldom what the page is called.
        nav.push("Web", { path, title: nameOf(cache, path) ?? title })
        break
    }
    return true
  }
}

/** Opens what a message or a question links to. */
export function useFollow(nav: LinkNav & Pick<Nav, "isFocused">) {
  const { origin } = useSession()
  const visit = useDestination(nav)
  return (path: string, title?: string) => {
    if (/^https?:[/][/]/.test(path))
      void openLink(path, origin, visit, () => nav.isFocused(), title)
    else if (!visit(path, title)) {
      if (/^[/]spaces[/][\w-]+[/]?$/.test(path))
        nav.push("Web", { path, title })
      else Alert.alert("This link isn’t available.")
    }
  }
}
