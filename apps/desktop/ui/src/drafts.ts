import type { Tone } from "./components"
import type { BootstrapStatus, WorkspaceInspection } from "./native"

export interface Feedback {
  message: string
  tone: Tone
}

export const NO_FEEDBACK: Feedback = { message: "", tone: "neutral" }

/** The folder "Create Worktable" will use, and what Desktop found there. */
export interface CreateCandidate {
  path: string
  intent: "create" | "open"
  valid: boolean
  feedback: Feedback
}

export function createCandidate(
  path: string,
  inspection: WorkspaceInspection | null
): CreateCandidate {
  if (inspection?.outcome === "valid")
    return {
      path,
      intent: "open",
      valid: true,
      feedback: {
        message: `This is already “${inspection.workspace.name}”. Worktable will open it without changing it.`,
        tone: "success",
      },
    }
  if (inspection?.outcome === "reject")
    return {
      path,
      intent: "create",
      valid: false,
      feedback: { message: inspection.message, tone: "warning" },
    }
  return { path, intent: "create", valid: true, feedback: NO_FEEDBACK }
}

/** The default location, as native reports it before the person picks one. */
export function defaultCandidate(status: BootstrapStatus): CreateCandidate {
  return createCandidate(
    status.defaultPath ?? "",
    status.workspace
      ? { outcome: "valid", workspace: status.workspace }
      : status.errorCode
        ? { outcome: "reject", message: status.message ?? "" }
        : null
  )
}

/** What the self-hosted form holds while the person types. */
export interface RemoteDraft {
  address: string
  confirmedInsecure: boolean
  /** A failure Desktop reported for the last attempt. */
  error: string
}

export const EMPTY_REMOTE_DRAFT: RemoteDraft = {
  address: "",
  confirmedInsecure: false,
  error: "",
}

export type OriginCheck =
  | { origin: string; insecure: boolean; message?: undefined }
  | { message: string; origin?: undefined; insecure?: undefined }

/** Checks an address before Desktop is asked to connect to it. */
export function checkRemoteOrigin(value: string): OriginCheck {
  const input = value.trim()
  if (!/^https?:\/\//i.test(input))
    return {
      message: "Enter a complete address beginning with https:// or http://.",
    }

  let url: URL
  try {
    url = new URL(input)
  } catch {
    return { message: "Enter a valid Worktable address." }
  }

  if (!url.hostname) return { message: "The address must include a host." }
  if (url.username || url.password)
    return { message: "The address cannot include a username or password." }
  if (url.pathname !== "/" || url.search || url.hash)
    return {
      message: "Enter the main server address without anything after it.",
    }
  const hostname = url.hostname.toLowerCase()
  if (hostname.includes("*") || ["0.0.0.0", "[::]", "::"].includes(hostname))
    return { message: "Enter a specific server address." }
  if (url.origin === "https://app.worktable.cloud")
    return {
      message: "Use the Worktable Cloud option to connect to this address.",
    }

  return { origin: url.origin, insecure: url.protocol === "http:" }
}

export const ADDRESS_INPUT_ID = "remote-origin"
