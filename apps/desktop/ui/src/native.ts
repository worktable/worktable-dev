// The trusted shell's only route to native code: Tauri's global bridge, which
// `capabilities/trusted-shell.json` limits to the commands listed there.

export type Provider = "local" | "selfHosted" | "cloud"

export interface WorkspaceSummary {
  id: string
  name: string
  path?: string | null
}

export interface SavedConnection {
  id: string
  provider: Provider
  displayName: string
  origin: string
  verified: boolean
  requiresInsecureHttpConfirmation: boolean
}

export interface ExistingInstallation {
  workspace: WorkspaceSummary
}

export interface BootstrapStatus {
  state: string
  message?: string
  origin?: string | null
  provider?: Provider | null
  defaultPath?: string | null
  selectedPath?: string | null
  workspace?: WorkspaceSummary | null
  existingInstallation?: ExistingInstallation | null
  errorCode?: string | null
  canRetry?: boolean
  canRestart?: boolean
  canRepair?: boolean
  canOpenLogs?: boolean
  canLocateWorkspace?: boolean
  canRemoveConnection?: boolean
  connectionProfileId?: string | null
  savedConnections?: SavedConnection[]
}

export interface UpdaterStatus {
  state: string
  surfaceVisible?: boolean
  currentVersion: string
  availableVersion?: string | null
  notes?: string | null
  downloadedBytes?: number
  totalBytes?: number | null
  message?: string
  canCheck?: boolean
  canInstall?: boolean
  canDismiss?: boolean
  recovery?: { fromVersion: string; toVersion: string } | null
}

export type WorkspaceInspection =
  | { outcome: "valid"; workspace: WorkspaceSummary }
  | { outcome: "reject"; message: string }
  | { outcome: "missing" | "empty" }

/** Native pushes this, without a payload, whenever either status changes. */
export const SHELL_STATE_EVENT = "desktop://shell-state"

interface TauriGlobal {
  core?: { invoke?: (command: string, args?: unknown) => Promise<unknown> }
  event?: {
    listen?: (event: string, handler: () => void) => Promise<() => void>
  }
}

function tauri(): TauriGlobal | undefined {
  return (window as typeof window & { __TAURI__?: TauriGlobal }).__TAURI__
}

export async function invoke<T = unknown>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  const call = tauri()?.core?.invoke
  if (!call) throw new Error("Tauri bridge unavailable in trusted shell")
  return (await call(command, args)) as T
}

export async function listenForShellState(
  onChange: () => void
): Promise<() => void> {
  const listen = tauri()?.event?.listen
  if (!listen) throw new Error("Tauri events unavailable in trusted shell")
  return listen(SHELL_STATE_EVENT, onChange)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
