import { Database } from "bun:sqlite"
import { join } from "node:path"
import { readBoundedRegularFile } from "./bounded-file.ts"
import { shareLinkOpens } from "./share-link-views.ts"
import {
  accessSnapshot,
  accessSnapshotOf,
  teamCredentialAccepted,
} from "./team-access.ts"
import { inspectTeamBackupState } from "./team-backup.ts"
import { backupCredentialAccepted } from "./token-store.ts"
import {
  WorkspaceSnapshotManifestSchema,
  type WorkspaceSnapshotManifest,
} from "./workspace-snapshot.ts"
import { WORKSPACE_EXPORT_V2_MAX_MANIFEST_BYTES } from "./workspace-transfer-v2.ts"
import {
  backupCredentialTokens,
  backupLiveShareLinkIds,
} from "./worktable-store-backup.ts"

// A rebuilt copy, checked against the backup it was made from
//
// Right after a rebuild, with the backup's copy still on disk: every link
// that was live in the backup opens here, every agent credential it held is
// accepted here, and everyone who could sign in still can. Each is asked of
// this server's own rules, by id or hash, since a backup holds no secrets.
// A link or credential the owner closed since then would count against it,
// so this is for the copy as the rebuild left it.

export interface RestoredCopyResult {
  /** How many the backup held that should still work. */
  checked: number
  /** Why some don't, as counts by reason, or null when all do. */
  failed: string | null
}

export async function readBackupManifest(
  root: string
): Promise<WorkspaceSnapshotManifest> {
  return WorkspaceSnapshotManifestSchema.parse(
    JSON.parse(
      await readBoundedRegularFile(
        join(root, "snapshot.json"),
        WORKSPACE_EXPORT_V2_MAX_MANIFEST_BYTES
      )
    )
  )
}

function result(checked: number, failures: Record<string, number>) {
  const failed = Object.entries(failures)
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => `${reason}:${count}`)
    .join(",")
  return { checked, failed: failed || null }
}

/** Every link live in the backup opens here, unless the policy closes it. */
export async function checkRestoredLinks(
  root: string,
  manifest: WorkspaceSnapshotManifest
): Promise<RestoredCopyResult> {
  if (!manifest.shareLinks) return { checked: 0, failed: null }
  const ids = await backupLiveShareLinkIds(root, manifest.shareLinks)
  const failures = { missing: 0, stale: 0 }
  for (const id of ids) {
    // A link the restored policy or a deleted document closes was closed in
    // the backup too: the rebuild restored both as they were.
    const outcome = await shareLinkOpens(id)
    if (outcome === "missing" || outcome === "stale") failures[outcome] += 1
  }
  return result(ids.length, failures)
}

function teamSnapshots(root: string, manifest: WorkspaceSnapshotManifest) {
  const state = manifest.teamState!
  const db = new Database(join(root, "team", "auth.sqlite"), {
    readonly: true,
    strict: true,
  })
  try {
    const live = accessSnapshot()
    return {
      backup: accessSnapshotOf(db, state.worktableId),
      live: live?.worktable.id === state.worktableId ? live : null,
    }
  } finally {
    db.close()
  }
}

/** Every agent credential the backup accepted is accepted here. */
export async function checkRestoredAgents(
  root: string,
  manifest: WorkspaceSnapshotManifest
): Promise<RestoredCopyResult> {
  const failures = { credential: 0, team: 0 }
  let checked = 0
  if (manifest.credentials)
    for (const token of await backupCredentialTokens(
      root,
      manifest.credentials
    )) {
      const accepted = await backupCredentialAccepted(token)
      if (accepted === null) continue
      checked += 1
      if (!accepted) failures.credential += 1
    }
  if (manifest.teamState) {
    await inspectTeamBackupState(root, manifest.teamState)
    const { backup, live } = teamSnapshots(root, manifest)
    // Any credential issued now: one issued before a revocation is refused
    // in both.
    const now = Date.now()
    for (const key of backup?.credentials.keys() ?? []) {
      if (!teamCredentialAccepted(backup!, key, now)) continue
      checked += 1
      if (!live || !teamCredentialAccepted(live, key, now)) failures.team += 1
    }
  }
  return result(checked, failures)
}

/**
 * Everyone who could sign in to the backup still can: on Cloud, a person is
 * a member found through their signed-in identity.
 */
export async function checkRestoredPeople(
  root: string,
  manifest: WorkspaceSnapshotManifest
): Promise<RestoredCopyResult> {
  if (!manifest.teamState) return { checked: 0, failed: null }
  await inspectTeamBackupState(root, manifest.teamState)
  const { backup, live } = teamSnapshots(root, manifest)
  let checked = 0
  let signedOut = 0
  for (const [identity, binding] of backup?.bindings ?? []) {
    if (!backup!.byUser.has(binding.userId)) continue
    checked += 1
    if (
      live?.bindings.get(identity)?.userId !== binding.userId ||
      !live.byUser.has(binding.userId)
    )
      signedOut += 1
  }
  return result(checked, { "signed-out": signedOut })
}
