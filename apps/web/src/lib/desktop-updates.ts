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

/** Desktop's command bridge, or null outside Desktop. */
export function invoke(): NativeInvoke | null {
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

/** Whether a Desktop bridge may exist at all, without asking it. */
export function mayHaveDesktopUpdates(): boolean {
  return invoke() !== null
}
