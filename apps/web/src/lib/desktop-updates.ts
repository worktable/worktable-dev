// Worktable Desktop's own updates, as seen from a workspace page. The commands
// exist only in Desktop and only for its active local or Worktable Cloud page,
// so every call resolves to null anywhere else (a browser, a self-hosted
// server, which Desktop reports in its own dialogs). A page that asks before
// its connection is ready gets an error instead, and may ask again.

export type DesktopUpdateState =
  | "idle"
  | "checking"
  | "downloading"
  | "ready"
  | "installing"
  | "current"
  | "error"
  | "recovery"

/** The release channel Desktop follows. */
export type DesktopUpdateChannel = "stable" | "beta"

export interface DesktopUpdateCheck {
  /** The check this came from, matching the id a request was given. */
  id: number | null
  checkedAt: number
  outcome: "current" | "available" | "failed"
  message: string | null
}

export interface DesktopUpdateStatus {
  currentVersion: string
  state: DesktopUpdateState
  availableVersion: string | null
  notes: string | null
  downloadedBytes: number
  totalBytes: number | null
  canRestart: boolean
  /** Whether quitting Desktop also installs the ready update. */
  installsOnQuit: boolean
  /** What went wrong, while `state` is `error` or `recovery`. */
  error: string | null
  lastCheck: DesktopUpdateCheck | null
  /** Null when this Desktop predates release channels. */
  channel: DesktopUpdateChannel | null
}

type NativeInvoke = (command: string, args?: unknown) => Promise<unknown>

interface DesktopGlobal {
  __TAURI__?: { core?: { invoke?: NativeInvoke } }
}

const STATES = new Set<DesktopUpdateState>([
  "idle",
  "checking",
  "downloading",
  "ready",
  "installing",
  "current",
  "error",
  "recovery",
])
const OUTCOMES = new Set(["current", "available", "failed"])

function invoke(): NativeInvoke | null {
  return (
    (globalThis as typeof globalThis & DesktopGlobal).__TAURI__?.core?.invoke ??
    null
  )
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Desktop refuses these commands outside the active local workspace. */
function unavailableError(error: unknown): boolean {
  const message = messageOf(error).toLowerCase()
  return (
    message.includes("native update command") ||
    (message.includes("desktop_workspace_") &&
      (message.includes("not found") ||
        message.includes("unknown command") ||
        message.includes("not allowed") ||
        message.includes("denied") ||
        message.includes("forbidden")))
  )
}

function optionalString(value: unknown): value is string | null {
  return value === null || typeof value === "string"
}

function parseCheck(value: unknown): DesktopUpdateCheck | null {
  if (value === null) return null
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Desktop returned an invalid update check.")
  }
  const check = value as Record<string, unknown>
  if (
    (check.id !== undefined && typeof check.id !== "number") ||
    typeof check.checkedAt !== "number" ||
    typeof check.outcome !== "string" ||
    !OUTCOMES.has(check.outcome) ||
    !optionalString(check.message)
  ) {
    throw new Error("Desktop returned an invalid update check.")
  }
  return {
    id: (check.id as number | undefined) ?? null,
    checkedAt: check.checkedAt,
    outcome: check.outcome as DesktopUpdateCheck["outcome"],
    message: check.message,
  }
}

export function parseDesktopUpdateStatus(value: unknown): DesktopUpdateStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Desktop returned an invalid update status.")
  }
  const status = value as Record<string, unknown>
  if (
    status.schemaVersion !== 1 ||
    typeof status.currentVersion !== "string" ||
    typeof status.state !== "string" ||
    !STATES.has(status.state as DesktopUpdateState) ||
    !optionalString(status.availableVersion) ||
    !optionalString(status.notes) ||
    typeof status.downloadedBytes !== "number" ||
    (status.totalBytes !== null && typeof status.totalBytes !== "number") ||
    typeof status.canRestart !== "boolean" ||
    (status.installsOnQuit !== undefined &&
      typeof status.installsOnQuit !== "boolean") ||
    (status.error !== undefined && !optionalString(status.error)) ||
    (status.channel !== undefined &&
      status.channel !== "stable" &&
      status.channel !== "beta")
  ) {
    throw new Error("Desktop returned an invalid update status.")
  }
  return {
    currentVersion: status.currentVersion,
    state: status.state as DesktopUpdateState,
    availableVersion: status.availableVersion,
    notes: status.notes,
    downloadedBytes: status.downloadedBytes,
    totalBytes: status.totalBytes as number | null,
    canRestart: status.canRestart,
    installsOnQuit: (status.installsOnQuit as boolean | undefined) ?? false,
    error: (status.error as string | null | undefined) ?? null,
    lastCheck: parseCheck(status.lastCheck ?? null),
    channel: (status.channel as DesktopUpdateChannel | undefined) ?? null,
  }
}

/**
 * Desktop's update status, or null when this page is not a Desktop workspace.
 * `answering` tells Desktop the page is reading it to show Desktop's request
 * (Check for Updates…, a failed restart), so Desktop shows no dialog.
 */
export async function getDesktopUpdateStatus({
  answering = false,
}: { answering?: boolean } = {}): Promise<DesktopUpdateStatus | null> {
  const nativeInvoke = invoke()
  if (!nativeInvoke) return null
  try {
    return parseDesktopUpdateStatus(
      await nativeInvoke(
        "desktop_workspace_update_status",
        answering ? { answering } : undefined
      )
    )
  } catch (error) {
    if (unavailableError(error)) return null
    throw new Error(messageOf(error))
  }
}

/** The id of the check a request started or joined; null when none runs. */
function parseCheckId(value: unknown): number | null {
  const checkId = (value as { checkId?: unknown } | null)?.checkId
  return typeof checkId === "number" ? checkId : null
}

/**
 * Starts a background check, or joins the one running, and returns its id;
 * its progress and result arrive through the status.
 */
export async function checkDesktopUpdates(): Promise<number | null> {
  const nativeInvoke = invoke()
  if (!nativeInvoke) throw new Error("Desktop updates are unavailable here.")
  return parseCheckId(await nativeInvoke("desktop_workspace_check_for_updates"))
}

/** Follows `channel` from now on; returns the id of the check that follows. */
export async function setDesktopUpdateChannel(
  channel: DesktopUpdateChannel
): Promise<number | null> {
  const nativeInvoke = invoke()
  if (!nativeInvoke) throw new Error("Desktop updates are unavailable here.")
  return parseCheckId(
    await nativeInvoke("desktop_workspace_set_update_channel", { channel })
  )
}

/** Installs the downloaded update and restarts Desktop. */
export async function restartDesktopToUpdate(): Promise<void> {
  const nativeInvoke = invoke()
  if (!nativeInvoke) throw new Error("Desktop updates are unavailable here.")
  await nativeInvoke("desktop_workspace_restart_to_update")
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

/** Whether a Desktop bridge may exist at all, without asking it. */
export function mayHaveDesktopUpdates(): boolean {
  return invoke() !== null
}
