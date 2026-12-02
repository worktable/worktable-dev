import type { BootstrapStatus } from "./native"
import type { ShellState } from "./use-shell-state"

export type View =
  | "initializing"
  | "progress"
  | "update"
  | "providers"
  | "local"
  | "remote"
  | "cloud"
  | "recovery"
  | "ready"

const PROGRESS_STATES = new Set([
  "configuringLocal",
  "preparingWorkspace",
  "startingHost",
  "checkingRemote",
  "authenticatingRemote",
  "verifyingConnection",
  "authenticatingCloud",
  "restoringCloud",
  "provisioningCloud",
])

/** Cloud work the person can still back out of from the progress screen. */
export const CANCELLABLE_CLOUD_STATES = new Set([
  "authenticatingCloud",
  "restoringCloud",
  "provisioningCloud",
])

export function viewFor({ bootstrap, updater, loadError }: ShellState): View {
  if (loadError) return "recovery"
  if (updater?.surfaceVisible) return "update"
  if (!bootstrap || bootstrap.state === "initializing") return "initializing"
  if (bootstrap.state === "ready") return "ready"
  if (PROGRESS_STATES.has(bootstrap.state)) return "progress"
  if (bootstrap.state === "needsSelection") {
    if (bootstrap.provider === "local") return "local"
    if (bootstrap.provider === "selfHosted") return "remote"
    if (bootstrap.provider === "cloud") return "cloud"
    return "providers"
  }
  return "recovery"
}

const CHOICES: View[] = ["local", "remote", "cloud"]

/** Moving into a connection choice reads as forward, leaving it as back. */
export function directionBetween(
  from: View | null,
  to: View
): "forward" | "back" | "replace" {
  if (from === "providers" && CHOICES.includes(to)) return "forward"
  if (to === "providers" && from && CHOICES.includes(from)) return "back"
  return "replace"
}

export type RecoveryAction =
  | "checkForUpdates"
  | "retry"
  | "signIn"
  | "restart"
  | "repair"
  | "changeConnection"
  | "chooseAnother"
  | "resetSetup"
  | "openLogs"
  | "locate"
  | "remove"

export interface RecoveryPlan {
  primary: RecoveryAction | null
  secondary: RecoveryAction[]
  /** Utilities kept behind "More options". */
  utilities: RecoveryAction[]
}

const SIGN_IN_ERRORS = new Set([
  "AUTHENTICATION_REQUIRED",
  "AUTH_REFRESH_FAILED",
  "UNAUTHORIZED",
  "CREDENTIAL_STORE_FAILED",
])

/** The actions a recovery state offers, ranked for the path most people need. */
export function recoveryPlan(status: BootstrapStatus): RecoveryPlan {
  if (status.provider === "selfHosted" || status.provider === "cloud") {
    const retry =
      status.provider === "cloud" && SIGN_IN_ERRORS.has(status.errorCode ?? "")
        ? "signIn"
        : "retry"
    const plan: RecoveryPlan = status.canRetry
      ? { primary: retry, secondary: ["changeConnection"], utilities: [] }
      : { primary: "changeConnection", secondary: [], utilities: [] }
    if (status.canRemoveConnection) plan.secondary.push("remove")
    return plan
  }

  const corruptConnections = status.errorCode === "CORRUPT_CONNECTIONS"
  const unsupportedSchema = [
    "LOCAL_RUNTIME_SCHEMA_UNSUPPORTED",
    "LOCAL_REGISTRY_SCHEMA_UNSUPPORTED",
  ].includes(status.errorCode ?? "")
  const corruptConfig = status.errorCode === "CONFIG_CORRUPT"

  let primary: RecoveryAction | null = null
  if (unsupportedSchema) primary = "checkForUpdates"
  else if (corruptConnections && status.canRemoveConnection)
    primary = "resetSetup"
  else if (status.canRepair) primary = "repair"
  else if (status.canRetry) primary = "retry"
  else if (status.canRestart) primary = "restart"

  const secondary: RecoveryAction[] = []
  const canChoose = !corruptConnections && !corruptConfig && !unsupportedSchema
  if (canChoose) {
    if (primary) secondary.push("chooseAnother")
    else primary = "chooseAnother"
  }

  const utilities: RecoveryAction[] = []
  if (status.canRestart && primary !== "restart") utilities.push("restart")
  if (status.canOpenLogs) utilities.push("openLogs")
  if (status.canLocateWorkspace) utilities.push("locate")
  if (status.canRemoveConnection && primary !== "resetSetup")
    utilities.push("remove")
  return { primary, secondary, utilities }
}
