import { AsyncLocalStorage } from "node:async_hooks"

let recoveryRequiredReason: string | null = null
const startupRecovery = new AsyncLocalStorage<{ active: boolean }>()
const recoveryRequiredListeners = new Set<() => void>()

export class WorkspaceUnavailableError extends Error {
  readonly code = "WORKSPACE_RECOVERY_REQUIRED"
}

/** Fail closed after a live operation leaves durable recovery state active. */
export function requireWorkspaceRecovery(reason: string): void {
  if (recoveryRequiredReason) return
  recoveryRequiredReason = reason
  for (const listener of recoveryRequiredListeners) listener()
}

export function workspaceRecoveryRequired(): boolean {
  return recoveryRequiredReason !== null
}

export function assertWorkspaceAvailable(): void {
  if (!recoveryRequiredReason || startupRecovery.getStore()?.active) return
  throw new WorkspaceUnavailableError(
    "Workspace unavailable: restart Worktable to finish recovering a document move."
  )
}

/** Permit only startup repair to write while public/background writers stay fenced. */
export async function runWorkspaceStartupRecovery(work: () => Promise<void>): Promise<void> {
  const scope = { active: true }
  try {
    await startupRecovery.run(scope, work)
  } finally {
    scope.active = false
  }
}

/** Clear only after startup recovery has completed successfully. */
export function clearWorkspaceRecoveryRequirement(): void {
  recoveryRequiredReason = null
}

export function onWorkspaceRecoveryRequired(listener: () => void): () => void {
  recoveryRequiredListeners.add(listener)
  return () => recoveryRequiredListeners.delete(listener)
}

/** Why startup left the workspace closed. A code, never a path or a message. */
export type WorkspaceClosedReason =
  | "not-adopted"
  | "setup-failed"
  | "recovery-failed"

/**
 * Whether this server is serving its workspace: "ready" exactly when a
 * workspace request would be answered rather than refused or held. Every
 * start-up task the request path awaits is tracked here as pending work.
 */
export type WorkspaceReadiness =
  | "ready"
  | "starting"
  | "recovery-required"
  | WorkspaceClosedReason

let workspaceOpened = false
let workspaceClosedReason: WorkspaceClosedReason | null = null
let pendingStartupWork = 0

/** A server start begins from nothing known about its workspace. */
export function beginWorkspaceStartup(): void {
  workspaceOpened = false
  workspaceClosedReason = null
  pendingStartupWork = 0
}

export function markWorkspaceOpened(): void {
  workspaceOpened = true
}

/** The first reason stands: later failures follow from it. */
export function markWorkspaceClosed(reason: WorkspaceClosedReason): void {
  workspaceClosedReason ??= reason
}

/** Requests wait on this work, so the workspace is not ready until it settles. */
export function trackWorkspaceStartupWork<T>(work: Promise<T>): Promise<T> {
  pendingStartupWork += 1
  const settle = () => {
    pendingStartupWork -= 1
  }
  work.then(settle, settle)
  return work
}

export function workspaceReadiness(): WorkspaceReadiness {
  if (workspaceClosedReason) return workspaceClosedReason
  if (recoveryRequiredReason) return "recovery-required"
  if (!workspaceOpened || pendingStartupWork > 0) return "starting"
  return "ready"
}

export function resetWorkspaceSafetyForTests(): void {
  recoveryRequiredReason = null
  recoveryRequiredListeners.clear()
  beginWorkspaceStartup()
}
