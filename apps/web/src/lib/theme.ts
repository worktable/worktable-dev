import { THEME_SHELL_COLORS } from "@worktable/ui/theme"

export const DEFAULT_THEME = "system" as const
export const THEME_STORAGE_KEY = "theme"

// Runs in the static shell before React and before the first body paint.
// Storage can be unavailable in private/embedded contexts.
// This script owns the meta tag so hydration cannot duplicate a changed color.
export const themeBootstrapScript = `(()=>{let t;try{t=localStorage.getItem("${THEME_STORAGE_KEY}")}catch{}t=t==="light"||t==="dark"?t:matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";const r=document.documentElement;r.classList.remove("light","dark");r.classList.add(t);r.style.colorScheme=t;const m=document.querySelector('meta[name="theme-color"]')||document.head.appendChild(document.createElement("meta"));m.name="theme-color";m.content=t==="dark"?"${THEME_SHELL_COLORS.dark}":"${THEME_SHELL_COLORS.light}"})();`
