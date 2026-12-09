import { Database } from "bun:sqlite"
import { randomBytes } from "node:crypto"
import { copyFile, rm } from "node:fs/promises"
import { join } from "node:path"
import { readBoundedRegularFile } from "./bounded-file.ts"
import { shareLinkOpens } from "./share-link-views.ts"
import {
  accessSnapshot,
  accessSnapshotOf,
  teamCredentialAccepted,
} from "./team-access.ts"
import { inspectTeamBackupState } from "./team-backup.ts"
import { migrateTeamDatabase } from "./team-database.ts"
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
  const failures = { missing: 0, revoked: 0, stale: 0 }
  for (const id of ids) {
    // A link the restored policy or a deleted document closes was closed in
    // the backup too: the rebuild restored both as they were.
    const outcome = await shareLinkOpens(id)
    if (outcome !== "opens" && outcome !== "closed") failures[outcome] += 1
  }
  return result(ids.length, failures)
}

/**
 * The backup's Team state and this server's, read alike. The backup may
 * come from an older release, so a copy of it is brought to this release's
 * schema first, as this server's own database was; the backup is untouched.
 */
async function teamSnapshots(
  root: string,
  manifest: WorkspaceSnapshotManifest
) {
  const state = manifest.teamState!
  await inspectTeamBackupState(root, state)
  const copy = `${root}.team-check-${randomBytes(8).toString("hex")}.sqlite`
  await copyFile(join(root, "team", "auth.sqlite"), copy)
  try {
    const db = new Database(copy, { strict: true })
    try {
      migrateTeamDatabase(db)
      const live = accessSnapshot()
      return {
        backup: accessSnapshotOf(db, state.worktableId),
        live: live?.worktable.id === state.worktableId ? live : null,
      }
    } finally {
      db.close()
    }
  } finally {
    await rm(copy, { force: true })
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
    const { backup, live } = await teamSnapshots(root, manifest)
    for (const [key, credential] of backup?.credentials ?? []) {
      // The oldest credential the backup accepts for this key must still
      // be accepted: a fence moved on since would refuse it.
      const issuedAt = credential.minimumIssuedAt
      if (!teamCredentialAccepted(backup!, key, issuedAt)) continue
      checked += 1
      if (!live || !teamCredentialAccepted(live, key, issuedAt))
        failures.team += 1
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
  const { backup, live } = await teamSnapshots(root, manifest)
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
