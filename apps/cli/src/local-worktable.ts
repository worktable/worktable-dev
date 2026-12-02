import {
  classifyWorkspaceTarget,
  findLocalWorkspaceByPath,
  inspectLocalRuntimeDetailed,
} from "@worktable/server/local"
import type { LocalRuntimeInspection } from "@worktable/server/runtime"
import { realpathSync } from "node:fs"
import { resolve } from "node:path"

// Finding the host that serves a Worktable folder on this computer. Kept apart
// from index.ts so the routing bridge can use it without loading the CLI.

/**
 * The portable id of a Worktable folder: its manifest's, or the registry's
 * when the folder cannot be read. Leases are published per id.
 */
export function localWorkspaceIdForPath(workspacePath: string): string | null {
  const classification = classifyWorkspaceTarget(workspacePath)
  if (classification.outcome === "valid") return classification.manifest.id
  try {
    return findLocalWorkspaceByPath(workspacePath)?.workspaceId ?? null
  } catch {
    return null
  }
}

/** Inspect the host serving one Worktable folder, if one published a lease. */
export async function inspectWorkspaceRuntime(
  workspacePath: string,
  timeoutMs?: number
): Promise<LocalRuntimeInspection | null> {
  const workspaceId = localWorkspaceIdForPath(workspacePath)
  return workspaceId
    ? inspectLocalRuntimeDetailed(workspaceId, timeoutMs)
    : null
}

export function samePath(left: string, right: string): boolean {
  const canonical = (path: string) => {
    try {
      return realpathSync(path)
    } catch {
      return resolve(path)
    }
  }
  return canonical(left) === canonical(right)
}
