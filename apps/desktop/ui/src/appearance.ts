// Native sets the window's appearance from the person's Worktable setting
// (light, dark or system), so this media query already reflects their choice
// rather than only the system's.
export function followAppearance(): void {
  const dark = window.matchMedia("(prefers-color-scheme: dark)")
  const apply = () => {
    const theme = dark.matches ? "dark" : "light"
    const root = document.documentElement
    root.classList.toggle("dark", theme === "dark")
    root.classList.toggle("light", theme === "light")
    root.dataset.theme = theme
  }
  apply()
  dark.addEventListener("change", apply)
}
