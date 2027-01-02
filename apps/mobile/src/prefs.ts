import { useSyncExternalStore } from "react"
import { Appearance, Platform } from "react-native"
import { File, Paths } from "expo-file-system"
import { device } from "./device"

// How this person likes the app to look, kept on this phone only.
type Prefs = {
  threads?: "people" | "agents" | "all"
  /** Long lines of code wrap. */
  wrap?: boolean
  /** Whether what this person makes archives itself. */
  lifetime?: "durable" | "temporary"
  /** The button at the bottom, beside the tab bar. The other is at the top. */
  corner?: "create" | "search"
  /** Light or dark, whatever the phone is. */
  look?: "light" | "dark"
}
const file = new File(Paths.document, "prefs-v1.json")
const listeners = new Set<() => void>()
let prefs: Prefs = {}
try {
  if (file.exists) prefs = JSON.parse(file.textSync()) as Prefs
  // Up to 0.9 the list could open on Archived.
  if ((prefs.threads as string) === "archived") delete prefs.threads
} catch {}
// Before anything is drawn, and for Android's own dialogs too.
if (prefs.look) Appearance.setColorScheme(prefs.look)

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
      if (key === "look") {
        const look = prefs.look ?? "auto"
        Appearance.setColorScheme(look)
        if (Platform.OS === "android") void device.startIn(look).catch(() => {})
      }
      listeners.forEach((listener) => listener())
      try {
        file.writeSync(JSON.stringify(prefs))
      } catch {}
    },
  ] as const
}
