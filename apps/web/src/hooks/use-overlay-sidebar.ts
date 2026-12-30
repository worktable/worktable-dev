import { useMemo, useSyncExternalStore } from "react"
import { useRouterState } from "@tanstack/react-router"
import { getSharedSizeStore } from "@worktable/ui/hooks/use-resizable"
import {
  useFolderColumnFits,
  useListBeside,
  useRecentListed,
} from "@/lib/list-beside"
import { mediaQueryStore } from "./use-mobile"

export const threadListSize = {
  storageKey: "worktable-thread-list-width",
  defaultSize: 360,
  minSize: 280,
  maxSize: 480,
}
export const conversationMin = 360
export const readingMin = 600
const desktop = mediaQueryStore("(min-width: 1280px)")

/** Leave enough space for the active page before docking navigation. */
export function useOverlaySidebar(sidebar: number, panel: number) {
  const section = useRouterState({
    select: (s) =>
      /^\/(?:spaces\/[^/]+\/)?threads(?:\/|$)/.test(s.location.pathname)
        ? "threads"
        : s.location.pathname === "/inbox"
          ? "inbox"
          : "page",
  })
  const list = getSharedSizeStore(threadListSize.storageKey, threadListSize)
  const width = useSyncExternalStore(
    list.subscribe,
    list.get,
    () => threadListSize.defaultSize
  )
  const recent = useRecentListed()
  const fits = useFolderColumnFits()
  const space = useRouterState({
    select: (s) => s.location.pathname.match(/^\/spaces\/([^/]+)/)?.[1] ?? "",
  })
  const folder = useListBeside(space)
  const beside = useSyncExternalStore(
    desktop.subscribe,
    desktop.getSnapshot,
    () => false
  )
  const extra =
    (fits && (recent || folder !== null) ? 288 : 0) + (beside ? panel : 0)
  const content =
    section === "threads"
      ? width + conversationMin
      : section === "inbox"
        ? 320 + conversationMin
        : readingMin
  const query = useMemo(
    () => mediaQueryStore(`(min-width: ${sidebar + content + extra}px)`),
    [sidebar, content, extra]
  )
  return !useSyncExternalStore(query.subscribe, query.getSnapshot, () => false)
}
