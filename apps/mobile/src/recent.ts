import { useSyncExternalStore } from "react"
import { File, Paths } from "expo-file-system"
import {
  isRecentOpen,
  withMovedOpens,
  withRecentOpen,
  type RecentOpen,
  type RecentOpenRole,
} from "../../web/src/lib/recent-list"
import { documentPath } from "./model.ts"

// What someone opened on this phone, newest first, as the web app keeps it in
// the browser.
const file = new File(Paths.document, "recent-v1.json")
const listeners = new Set<() => void>()
let opens: RecentOpen[] = []
try {
  const saved: unknown = file.exists ? JSON.parse(file.textSync()) : []
  if (Array.isArray(saved)) opens = saved.filter(isRecentOpen)
} catch {}

function save(next: RecentOpen[]) {
  opens = next
  listeners.forEach((listener) => listener())
  try {
    file.writeSync(JSON.stringify(opens))
  } catch {
    // Without it, the list starts again the next time the app does.
  }
}

/** What a page is, by its address. Settings and lists aren't remembered. */
function roleOf(path: string): RecentOpenRole | undefined {
  if (/^\/spaces\/[^/]+\/documents\/./.test(path)) return "document"
  if (/^\/spaces\/[^/]+\/records\/./.test(path))
    return path.includes("?record=") ? "record" : "collection"
  if (/^\/(?:threads\/worktable|spaces\/[^/]+\/threads)\/./.test(path))
    return "thread"
  if (/^\/library\/[^/]+\/./.test(path)) return "skill"
}

/** The same page however it was opened: at a message, at a comment. */
function pageOf(path: string) {
  const [page = "", query = ""] = path.replace(/#.*/, "").split("?")
  const record = /(?:^|&)record=([^&]+)/.exec(query)?.[1]
  return record ? page + "?record=" + record : page
}

/** Someone opened a page, which has this name now. */
export function noteRecent(path: string, title?: string, formatId?: string) {
  const page = pageOf(path)
  const role = roleOf(page)
  if (!title || !role) return
  const last = opens[0]
  if (
    last?.path === page &&
    last.title === title &&
    (!formatId || last.formatId === formatId)
  )
    return
  save(
    withRecentOpen(opens, {
      path: page,
      title,
      role,
      formatId: formatId ?? opens.find((o) => o.path === page)?.formatId,
      at: Date.now(),
    })
  )
}

/** Something is somewhere else now, and so is what is in it. */
export function moveRecent(
  from: { spaceId: string; path: string },
  to: { spaceId: string; path: string },
  title?: string
) {
  const moved = withMovedOpens(
    opens,
    from.spaceId,
    from.path,
    to.path,
    to.spaceId
  )
  const page = documentPath(to.spaceId, to.path)
  save(
    title
      ? moved.map((open) => (open.path === page ? { ...open, title } : open))
      : moved
  )
}

/** The open page has another address, such as after a new name. */
export function readdressRecent(from: string, to: string) {
  const [old, next] = [pageOf(from), pageOf(to)]
  if (old !== next && opens.some((open) => open.path === old))
    save(
      opens.map((open) => (open.path === old ? { ...open, path: next } : open))
    )
}

export function dropRecent(path: string) {
  if (opens.some((open) => open.path === path))
    save(opens.filter((open) => open.path !== path))
}

export function forgetRecent() {
  save([])
}

export const recentOpens = () => opens

export const useRecent = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, recentOpens)
