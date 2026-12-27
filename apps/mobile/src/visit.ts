import { useSyncExternalStore } from "react"
import { File, Paths } from "expo-file-system"
import { visitAt, type Visit } from "../../web/src/lib/latest-docs"

// What is new to someone on Home, kept on this phone as the web app keeps it
// in the browser: work others did since they were last here that they haven't
// opened. Coming back later starts it afresh, so nothing piles up to clear.
type Saved = { visit?: Visit; opened: Record<string, number> }
const file = new File(Paths.document, "visit-v1.json")
const limit = 200
const listeners = new Set<() => void>()
let saved: Saved = { opened: {} }
try {
  if (file.exists) saved = JSON.parse(file.textSync()) as Saved
} catch {}

function save(next: Saved) {
  saved = next
  listeners.forEach((listener) => listener())
  try {
    file.writeSync(JSON.stringify(saved))
  } catch {
    // Without it, a day's work counts as new again.
  }
}

/** Someone is looking at Home. */
export function visitHome() {
  save({ ...saved, visit: visitAt(Date.now(), saved.visit ?? null) })
}

/** Someone opened the page at this path. */
export function noteOpened(path: string) {
  const page = path.replace(/[?#].*/, "")
  const opened = Object.entries({ ...saved.opened, [page]: Date.now() })
    .sort(([, a], [, b]) => b - a)
    .slice(0, limit)
  save({ ...saved, opened: Object.fromEntries(opened) })
}

export function forgetVisits() {
  save({ opened: {} })
}

/** Whether a change at this path, at this time, is one they haven't seen. */
export function useUnseen() {
  const { visit, opened } = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => saved
  )
  return (path: string, at: number) =>
    !!visit && at > visit.since && (opened[path] ?? 0) < at
}
