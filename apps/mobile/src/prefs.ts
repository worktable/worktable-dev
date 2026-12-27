import { useSyncExternalStore } from "react"
import { File, Paths } from "expo-file-system"

// How this person likes the app to look, kept on this phone only.
type Prefs = {
  threads?: "people" | "agents" | "all" | "archived"
  /** Long lines of code wrap. */
  wrap?: boolean
}
const file = new File(Paths.document, "prefs-v1.json")
const listeners = new Set<() => void>()
let prefs: Prefs = {}
try {
  if (file.exists) prefs = JSON.parse(file.textSync()) as Prefs
} catch {}

export function usePref<K extends keyof Prefs>(key: K) {
  const value = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => prefs[key]
  )
  return [
    value,
    (next: Prefs[K]) => {
      prefs = { ...prefs, [key]: next }
      listeners.forEach((listener) => listener())
      try {
        file.writeSync(JSON.stringify(prefs))
      } catch {}
    },
  ] as const
}
