import {
  captureCredentials,
  CredentialsBackupSchema,
  inspectCredentialsBackup,
  type CredentialsBackupState,
  captureShareLinks,
  captureWorktableStores,
  inspectShareLinksBackup,
  inspectWorktableStoreBackup,
  ShareLinksBackupSchema,
  WorktableStoreBackupSchema,
  type ShareLinksBackup,
  type WorktableStoreBackup,
} from "./worktable-store-backup.ts"
import {
  captureTeamBackupState,
  inspectTeamBackupState,
  TeamBackupStateSchema,
} from "./team-backup.ts"
import { mapWithConcurrency } from "./bounded-concurrency.ts"
import { sharingPolicyForBackup } from "./share-links-store.ts"
import {
  captureVisitorCommentBackup,
  inspectVisitorCommentBackup,
  VisitorCommentBackupStateSchema,
  type VisitorCommentBackupState,
} from "./visitor-comment-backup.ts"
import { createHash, randomBytes } from "node:crypto"
import { lstat, mkdir, open, realpath, rename } from "node:fs/promises"
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path"
import { z } from "zod"
import { IsoTimestampSchema } from "@worktable/types"
import { readBoundedRegularFile } from "./bounded-file.ts"
import { removeWorkspaceTree } from "./workspace-tree-cleanup.ts"
import {
  getWorkspaceRoot,
  isWorkspaceManifest,
  prepareWorkspaceTarget,
} from "./workspace.ts"
import {
  inspectPortableWorkspaceTree,
  portableContentIdentity,
  portableWorkspaceCheckpoint,
  validateWorkspaceExportV2Path,
  withPortableWorkspaceCapture,
  WORKSPACE_EXPORT_V2_MAX_EXPANDED_BYTES,
  WORKSPACE_EXPORT_V2_MAX_MANIFEST_BYTES,
  WORKSPACE_EXPORT_V2_MAX_WORKSPACE_ENTRIES,
  WORKSPACE_EXPORT_V2_MAX_WORKSPACE_MANIFEST_BYTES,
  type PortableContentHashCache,
  type PortableWorkspaceInventory,
} from "./workspace-transfer-v2.ts"

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const path = z.string().refine((value) => {
  try {
    return validateWorkspaceExportV2Path(value) === value
  } catch {
    return false
  }
})
const metadata = {
  path,
  mode: z.number().int().min(0).max(0o777),
  mtime: IsoTimestampSchema,
}
export const WorkspaceSnapshotManifestSchema = z.object({
  type: z.literal("worktable.workspace-snapshot"),
  backupFormatVersion: z.literal(1),
  snapshotId: z.string().regex(/^snap_[A-Za-z0-9_-]{22}$/),
  capturedAt: IsoTimestampSchema,
  workspaceId: z.string().min(1).max(1024),
  workspaceStorageVersion: z.union([z.literal(1), z.literal(2)]),
  sourceRelease: z.string().min(1).max(128),
  sourceCheckpoint: digest,
  contentCheckpoint: digest,
  files: z
    .array(
      z.object({
        ...metadata,
        size: z.number().int().nonnegative(),
        sha256: digest,
      })
    )
    .max(WORKSPACE_EXPORT_V2_MAX_WORKSPACE_ENTRIES),
  teamState: TeamBackupStateSchema.optional(),
  /**
   * The owner policy for share links, as saved. Links are never backed up.
   * Older runtimes ignore it.
   */
  sharingPolicy: z.record(z.string(), z.unknown()).optional(),
  visitorComments: VisitorCommentBackupStateSchema.optional(),
  /** The Worktable's own app-folder stores. Older runtimes ignore them. */
  worktableStores: WorktableStoreBackupSchema.optional(),
  /** Share links, as one copy of their store. Older runtimes ignore it. */
  shareLinks: ShareLinksBackupSchema.optional(),
  /**
   * Credentials, agent connections, the owner's sign-in and the Worktable's
   * own settings, for a rebuild to keep. Older runtimes ignore them.
   */
  credentials: CredentialsBackupSchema.optional(),
  directories: z
    .array(z.object(metadata))
    .max(WORKSPACE_EXPORT_V2_MAX_WORKSPACE_ENTRIES),
})
export type WorkspaceSnapshotManifest = z.infer<
  typeof WorkspaceSnapshotManifestSchema
>

/**
 * Beside a fresh capture, never uploaded: the identity each captured file had
 * once its bytes were hashed and settled. A write, chmod or replacement
 * changes that identity, and any copy or restore of the snapshot has new
 * inodes and change times, so it can only vouch for these files.
 */
const CAPTURE_IDENTITIES = "capture-identities.json"
const CaptureIdentitiesSchema = z.object({
  version: z.literal(1),
  snapshotId: z.string(),
  files: z.record(z.string(), z.string()),
})

function contained(root: string, target: string): boolean {
  const rel = relative(root, target)
  return (
    !rel || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
  )
}

async function sync(path: string): Promise<void> {
  const handle = await open(path, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

/** Snapshot publication is separate from the short live-writer capture barrier. */
export async function writeWorkspaceSnapshot(
  destination: string,
  options: Parameters<typeof withPortableWorkspaceCapture>[1] & {
    /** Operator backups: team state and the share link policy too. */
    captureTeamState?: boolean
  } = {}
): Promise<WorkspaceSnapshotManifest> {
  const sourceRoot = await realpath(options.workspaceRoot ?? getWorkspaceRoot())
  const output = resolve(destination)
  // Reject before creating any destination directory within the workspace.
  if (contained(sourceRoot, output))
    throw new Error("snapshot destination must be outside the workspace")
  const parent = await realpath(dirname(output))
  if (contained(sourceRoot, parent))
    throw new Error("snapshot destination must be outside the workspace")
  const parentInfo = await lstat(parent)
  const target = join(parent, basename(output))
  try {
    await lstat(target)
    throw new Error("snapshot destination already exists")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const temporary = join(
    parent,
    `.worktable-snapshot-${randomBytes(16).toString("hex")}`
  )
  await mkdir(temporary, { mode: 0o700 })
  let published = false
  try {
    let teamState: Awaited<ReturnType<typeof captureTeamBackupState>>
    let sharingPolicy: Record<string, unknown> | null = null
    let visitorComments: VisitorCommentBackupState | undefined
    let worktableStores: WorktableStoreBackup | undefined
    let shareLinks: ShareLinksBackup | undefined
    let credentials: CredentialsBackupState | undefined
    const manifest = await withPortableWorkspaceCapture(
      async (capture) => {
        const inventory: PortableWorkspaceInventory = {
          files: capture.files,
          directories: capture.directories,
        }
        const result: WorkspaceSnapshotManifest = {
          ...(teamState ? { teamState } : {}),
          ...(sharingPolicy ? { sharingPolicy } : {}),
          ...(visitorComments ? { visitorComments } : {}),
          ...(worktableStores ? { worktableStores } : {}),
          ...(shareLinks ? { shareLinks } : {}),
          ...(credentials ? { credentials } : {}),
          type: "worktable.workspace-snapshot",
          backupFormatVersion: 1,
          snapshotId: `snap_${randomBytes(16).toString("base64url")}`,
          capturedAt: new Date().toISOString(),
          workspaceId: capture.manifest.id,
          workspaceStorageVersion: capture.manifest.version,
          sourceRelease:
            process.env["WORKTABLE_VERSION"]?.trim() || "development",
          sourceCheckpoint: portableWorkspaceCheckpoint(inventory),
          contentCheckpoint: portableWorkspaceCheckpoint({
            ...inventory,
            files: inventory.files.filter(
              (file) => file.path !== "worktable.workspace.json"
            ),
          }),
          ...inventory,
        }
        const bytes = JSON.stringify(result)
        WorkspaceSnapshotManifestSchema.parse(result)
        if (Buffer.byteLength(bytes) > WORKSPACE_EXPORT_V2_MAX_MANIFEST_BYTES)
          throw new Error("snapshot manifest exceeds the supported size")
        // Both roots are app-owned staging on the same filesystem. Moving gives
        // the job custody before export scratch cleanup can reclaim the capture.
        await rename(capture.root, join(temporary, "workspace"))
        const handle = await open(join(temporary, "snapshot.json"), "wx", 0o600)
        try {
          await handle.writeFile(bytes)
          await handle.sync()
        } finally {
          await handle.close()
        }
        return result
      },
      {
        ...options,
        withCaptureBarrier: async (work) => {
          const capture = async () => {
            const result = await work()
            if (options.captureTeamState) {
              teamState = await captureTeamBackupState(temporary)
              // Operator backups also keep the owner's share link policy, for
          // releases that do not read the links.
              sharingPolicy = sharingPolicyForBackup()
              if (sourceRoot !== (await realpath(getWorkspaceRoot())))
                throw new Error("Private state belongs to the active Worktable")
              visitorComments = await captureVisitorCommentBackup(
                temporary,
                prepareWorkspaceTarget(sourceRoot, "open").manifest.id,
                options.signal
              )
              worktableStores = await captureWorktableStores(
                temporary,
                options.signal
              )
              shareLinks = await captureShareLinks(temporary, options.signal)
              credentials = await captureCredentials(temporary)
            }
            return result
          }
          return options.withCaptureBarrier
            ? options.withCaptureBarrier(capture)
            : capture()
        },
      }
    )
    await mapWithConcurrency(manifest.files, 8, (file) =>
      sync(join(temporary, "workspace", file.path))
    )
    if (manifest.visitorComments)
      await sync(join(temporary, "app", "visitor-comments.sqlite"))
    for (const file of manifest.worktableStores?.files ?? [])
      await sync(join(temporary, "app", "stores", ...file.path.split("/")))
    if (manifest.shareLinks) await sync(join(temporary, "app", "sharing.sqlite"))
    if (manifest.credentials)
      await sync(join(temporary, "app", "credentials.json"))
    if (
      manifest.visitorComments ||
      manifest.worktableStores ||
      manifest.shareLinks ||
      manifest.credentials
    )
      await sync(join(temporary, "app"))
    for (const directory of [...manifest.directories].sort(
      (a, b) => b.path.split("/").length - a.path.split("/").length
    )) {
      await sync(join(temporary, "workspace", directory.path))
    }
    await sync(join(temporary, "workspace"))
    // Recorded after the last change to each file: everything above only reads.
    const identities: Record<string, string> = {}
    await mapWithConcurrency(manifest.files, 8, async (file) => {
      identities[file.path] = portableContentIdentity(
        await lstat(join(temporary, "workspace", file.path))
      )
    })
    const handle = await open(join(temporary, CAPTURE_IDENTITIES), "wx", 0o600)
    try {
      await handle.writeFile(
        JSON.stringify({
          version: 1,
          snapshotId: manifest.snapshotId,
          files: identities,
        })
      )
      await handle.sync()
    } finally {
      await handle.close()
    }
    await sync(temporary)
    const current = await lstat(parent)
    if (
      current.dev !== parentInfo.dev ||
      current.ino !== parentInfo.ino ||
      (await realpath(dirname(output))) !== parent
    )
      throw new Error("snapshot parent changed during capture")
    // An existing non-empty snapshot cannot be replaced by directory rename.
    // The caller also serializes each job destination through its job lease.
    await rename(temporary, target)
    published = true
    await sync(parent)
    return manifest
  } finally {
    if (!published) await removeWorkspaceTree(temporary)
  }
}

/** Hashes the capture vouches for, or none when it cannot. */
async function capturedHashes(
  root: string,
  manifest: WorkspaceSnapshotManifest
): Promise<PortableContentHashCache> {
  const hashes: PortableContentHashCache = new Map()
  try {
    const recorded = CaptureIdentitiesSchema.parse(
      JSON.parse(
        await readBoundedRegularFile(
          join(root, CAPTURE_IDENTITIES),
          WORKSPACE_EXPORT_V2_MAX_MANIFEST_BYTES
        )
      )
    )
    if (recorded.snapshotId !== manifest.snapshotId) return hashes
    for (const file of manifest.files) {
      const identity = recorded.files[file.path]
      if (identity) hashes.set(file.path, { identity, sha256: file.sha256 })
    }
  } catch {
    // Missing or unreadable: every file is hashed.
  }
  return hashes
}

/**
 * Validate snapshot bytes before they are uploaded or become a workspace.
 * Every file is hashed, unless `byCaptureIdentity` asks to trust a fresh
 * capture's own record for files whose identity it still matches. Restores
 * never ask: their bytes always come from elsewhere.
 */
export async function inspectWorkspaceSnapshot(
  directory: string,
  expected?: { workspaceId: string; sourceCheckpoint?: string },
  options: {
    byCaptureIdentity?: boolean
    report?: { hashedFiles: number; hashedBytes: number }
  } = {}
): Promise<WorkspaceSnapshotManifest> {
  const root = resolve(directory)
  const info = await lstat(root)
  if (!info.isDirectory() || info.isSymbolicLink())
    throw new Error("snapshot must be a real directory")
  const raw = await readBoundedRegularFile(
    join(root, "snapshot.json"),
    WORKSPACE_EXPORT_V2_MAX_MANIFEST_BYTES
  )
  const manifest = WorkspaceSnapshotManifestSchema.parse(JSON.parse(raw))
  if (manifest.teamState) {
    if (manifest.teamState.worktableId !== manifest.workspaceId)
      throw new Error("Team state belongs to another snapshot")
    await inspectTeamBackupState(root, manifest.teamState)
  }
  if (manifest.visitorComments) {
    if (manifest.visitorComments.worktableId !== manifest.workspaceId)
      throw new Error("Visitor comments belong to another snapshot")
    await inspectVisitorCommentBackup(root, manifest.visitorComments)
  }
  if (manifest.worktableStores)
    await inspectWorktableStoreBackup(root, manifest.worktableStores)
  if (manifest.shareLinks) await inspectShareLinksBackup(root, manifest.shareLinks)
  if (manifest.credentials)
    await inspectCredentialsBackup(root, manifest.credentials)
  if (
    expected &&
    (manifest.workspaceId !== expected.workspaceId ||
      (expected.sourceCheckpoint &&
        manifest.sourceCheckpoint !== expected.sourceCheckpoint))
  )
    throw new Error("snapshot identity does not match the requested checkpoint")
  if (
    manifest.files.length + manifest.directories.length >
      WORKSPACE_EXPORT_V2_MAX_WORKSPACE_ENTRIES ||
    manifest.files.reduce((sum, file) => sum + file.size, 0) >
      WORKSPACE_EXPORT_V2_MAX_EXPANDED_BYTES
  )
    throw new Error("snapshot exceeds the supported workspace limits")
  if (
    portableWorkspaceCheckpoint(manifest) !== manifest.sourceCheckpoint ||
    portableWorkspaceCheckpoint({
      ...manifest,
      files: manifest.files.filter(
        (file) => file.path !== "worktable.workspace.json"
      ),
    }) !== manifest.contentCheckpoint
  )
    throw new Error("snapshot manifest integrity failed")
  const actual = await inspectPortableWorkspaceTree(join(root, "workspace"), {
    hashCache: options.byCaptureIdentity
      ? await capturedHashes(root, manifest)
      : undefined,
    report: options.report,
  })
  if (portableWorkspaceCheckpoint(actual) !== manifest.sourceCheckpoint)
    throw new Error("snapshot workspace integrity failed")
  const actualModes = new Map(
    [...actual.files, ...actual.directories].map((entry) => [
      entry.path,
      entry.mode,
    ])
  )
  if (
    [...manifest.files, ...manifest.directories].some(
      (entry) => actualModes.get(entry.path) !== entry.mode
    )
  )
    throw new Error("snapshot workspace permissions changed")
  const headerBytes = await readBoundedRegularFile(
    join(root, "workspace", "worktable.workspace.json"),
    WORKSPACE_EXPORT_V2_MAX_WORKSPACE_MANIFEST_BYTES
  )
  if (
    createHash("sha256").update(headerBytes).digest("hex") !==
    manifest.files.find((file) => file.path === "worktable.workspace.json")
      ?.sha256
  )
    throw new Error("snapshot workspace manifest changed during validation")
  const header: unknown = JSON.parse(headerBytes)
  if (
    !isWorkspaceManifest(header) ||
    header.id !== manifest.workspaceId ||
    header.version !== manifest.workspaceStorageVersion
  )
    throw new Error("snapshot workspace manifest does not match its metadata")
  return manifest
}
