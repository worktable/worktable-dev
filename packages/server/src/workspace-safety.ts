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
 * Whether this server has its workspace open and is serving it: "ready"
 * unless workspace requests are refused or held because it is not. Every
 * start-up task the request path awaits is tracked here as pending work.
 *
 * A short pause in writes while a snapshot is captured is ordinary service,
 * not a closed workspace: reads go on and writers are told to retry. It does
 * not change readiness, or every backup would report the Worktable as down.
 */
export type WorkspaceReadiness =
  | "ready"
  | "starting"
  | "recovery-required"
  | WorkspaceClosedReason

type WorkspaceStartupState = {
  opened: boolean
  closedReason: WorkspaceClosedReason | null
  pending: Set<Promise<unknown>>
}

/** What one server start reports about its workspace. */
export interface WorkspaceStartup {
  opened(): void
  /** The first reason stands: later failures follow from it. */
  closed(reason: WorkspaceClosedReason): void
  /** Requests wait on this work, so the workspace is not ready until it settles. */
  track<T>(work: Promise<T>): Promise<T>
}

const newStartupState = (): WorkspaceStartupState => ({
  opened: false,
  closedReason: null,
  pending: new Set(),
})
let currentStartup = newStartupState()

/**
 * A server start begins from nothing known about its workspace. Each start
 * reports through its own handle, so work left over from a start that was
 * abandoned cannot change what the next one reports.
 */
export function beginWorkspaceStartup(): WorkspaceStartup {
  const state = newStartupState()
  currentStartup = state
  return {
    opened() {
      state.opened = true
    },
    closed(reason) {
      state.closedReason ??= reason
    },
    track(work) {
      state.pending.add(work)
      const settle = () => {
        state.pending.delete(work)
      }
      work.then(settle, settle)
      return work
    },
  }
}

export function workspaceReadiness(): WorkspaceReadiness {
  if (currentStartup.closedReason) return currentStartup.closedReason
  if (recoveryRequiredReason) return "recovery-required"
  if (!currentStartup.opened || currentStartup.pending.size > 0)
    return "starting"
  return "ready"
}

export function resetWorkspaceSafetyForTests(): void {
  recoveryRequiredReason = null
  recoveryRequiredListeners.clear()
  beginWorkspaceStartup()
}
