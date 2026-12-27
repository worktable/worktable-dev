import { useSyncExternalStore } from "react"
import { THEME_SHELL_COLORS } from "@worktable/ui/theme"

export const DEFAULT_THEME = "system" as const
export const THEME_STORAGE_KEY = "theme"

// Runs in the static shell before React and before the first body paint.
// Storage can be unavailable in private/embedded contexts.
// The mobile app's theme comes before the person's own choice here.
// This script owns the meta tag so hydration cannot duplicate a changed color.
export const themeBootstrapScript = `(()=>{let t;try{t=localStorage.getItem("${THEME_STORAGE_KEY}")}catch{}const a=document.documentElement.dataset.worktableEmbed&&window.__worktableApp?.theme;t=a==="light"||a==="dark"?a:t==="light"||t==="dark"?t:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";const r=document.documentElement;r.classList.remove("light","dark");r.classList.add(t);r.style.colorScheme=t;const m=document.querySelector('meta[name="theme-color"]')||document.head.appendChild(document.createElement("meta"));m.name="theme-color";m.content=t==="dark"?"${THEME_SHELL_COLORS.dark}":"${THEME_SHELL_COLORS.light}"})();`

type ShownTheme = "light" | "dark"

let shown: ShownTheme | undefined
const listeners = new Set<() => void>()

/**
 * Show the theme of the app around this page. The person's own choice for
 * the web app stays as it is, and comes back where nothing asks for another.
 */
export function showTheme(theme: ShownTheme): void {
  shown = theme
  for (const listener of listeners) listener()
}

export function useThemeShown(): ShownTheme | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => shown,
    () => undefined
  )
}
