// What a page asks of Desktop's own updates. Only Desktop's update control
// and Settings use these, and they load with them; every page's status
// polling stays in desktop-updates.ts.

import { invoke, type DesktopUpdateChannel } from "@/lib/desktop-updates"

/** The id of the check a request started or joined; null when none runs. */
function parseCheckId(value: unknown): number | null {
  const checkId = (value as { checkId?: unknown } | null)?.checkId
  return typeof checkId === "number" ? checkId : null
}

/**
 * Calls a Desktop update command. Desktop rejects with its message as a
 * plain string, so this makes it an Error that keeps the message, which is
 * what the update control and Settings show.
 */
async function call(command: string, args?: unknown): Promise<unknown> {
  const nativeInvoke = invoke()
  if (!nativeInvoke) throw new Error("Desktop updates are unavailable here.")
  try {
    return await nativeInvoke(command, args)
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error))
  }
}

/**
 * Starts a background check, or joins the one running, and returns its id;
 * its progress and result arrive through the status.
 */
export async function checkDesktopUpdates(): Promise<number | null> {
  return parseCheckId(await call("desktop_workspace_check_for_updates"))
}

/** Follows `channel` from now on; returns the id of the check that follows. */
export async function setDesktopUpdateChannel(
  channel: DesktopUpdateChannel
): Promise<number | null> {
  return parseCheckId(
    await call("desktop_workspace_set_update_channel", { channel })
  )
}

/** Installs the downloaded update and restarts Desktop. */
export async function restartDesktopToUpdate(): Promise<void> {
  await call("desktop_workspace_restart_to_update")
}

/**
 * Desktop dispatches this when someone chooses Check for Updates… in its
 * menu. The page starts the check, then reads the status `answering`, which
 * tells Desktop it took the request; otherwise Desktop shows a dialog.
 */
export const DESKTOP_UPDATE_CHECK_EVENT = "worktable:desktop-update-check"
/** Desktop dispatches this to show its update, such as a failed restart. */
export const DESKTOP_UPDATE_SHOW_EVENT = "worktable:desktop-update-show"

/** The release's page on GitHub, with its full notes. */
export function desktopReleaseUrl(version: string): string {
  // A beta's tag carries no build metadata.
  const tag = `v${version.split("+")[0]}`
  return `https://github.com/worktable/worktable-dev/releases/tag/${encodeURIComponent(tag)}`
}
