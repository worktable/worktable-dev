import { THEME_SHELL_COLORS } from "@worktable/ui/theme"

export const DEFAULT_THEME = "system" as const
export const THEME_STORAGE_KEY = "theme"

// Runs in the static shell before React and before the first body paint.
// Storage can be unavailable in private/embedded contexts.
// This script owns the meta tag so hydration cannot duplicate a changed color.
export const themeBootstrapScript = `(() => {
  let theme = "${DEFAULT_THEME}";
  try {
    const saved = localStorage.getItem("${THEME_STORAGE_KEY}");
    if (saved === "light" || saved === "dark") theme = saved;
  } catch {}
  if (theme === "system") {
    theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(theme);
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]') || document.createElement("meta");
  meta.name = "theme-color";
  meta.content = theme === "dark" ? "${THEME_SHELL_COLORS.dark}" : "${THEME_SHELL_COLORS.light}";
  if (!meta.isConnected) document.head.appendChild(meta);
})();`
