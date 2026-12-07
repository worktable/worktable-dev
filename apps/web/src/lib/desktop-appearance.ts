type NativeInvoke = (
  command: string,
  args?: Record<string, unknown>
) => Promise<unknown>

/**
 * Tells Worktable Desktop which appearance this Worktable uses, so its window
 * and start-up screens match. Outside Desktop this does nothing. Desktop
 * builds without the command, and pages that aren't the active connection,
 * are refused; the page's own theme is unaffected either way.
 */
export function reportDesktopAppearance(
  appearance: "light" | "dark" | "system"
): void {
  const invoke = (
    globalThis as typeof globalThis & {
      __TAURI__?: { core?: { invoke?: NativeInvoke } }
    }
  ).__TAURI__?.core?.invoke
  if (!invoke) return
  invoke("desktop_workspace_set_appearance", { appearance }).catch(() => {
    /* Only the window's appearance is at stake. */
  })
}
