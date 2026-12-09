import { createHash } from "node:crypto"
import { chmod, lstat, mkdir, open, readdir, readFile, rm } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { z } from "zod"
import {
  APP_FOLDER_STORES,
  appFolderStorePath,
  type AppFolderStore,
} from "./app-folder-stores.ts"
import { getAppDir } from "./app-storage.ts"
import { atomicWriteBytes } from "./atomic-file.ts"
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import {
  discardUnpublishedLinksRestore,
  restoreShareLinksStore,
  restoreSharingPolicy,
  shareLinksDatabasePath,
} from "./share-links-store.ts"
import {
  agentConnectionsForBackup,
  restoreAgentConnectionsFromBackup,
} from "./agent-connection-store.ts"
import {
  mcpClientsForBackup,
  restoreMcpClientsFromBackup,
} from "./mcp-client-sightings.ts"
import {
  forgetOwnerSession,
  ownerSessionForBackup,
  restoreOwnerSessionFromBackup,
} from "./session-store.ts"
import { getServerSettings, updateServerSettings } from "./settings-store.ts"
import {
  credentialsForBackup,
  restoreCredentialsFromBackup,
} from "./token-store.ts"
import { getWorkspaceRoot, workspaceCacheKey } from "./workspace.ts"
import { runBackupCommand } from "./workspace-backup-worker.ts"

// The Worktable's own app-folder stores, in a Cloud backup and back on a
// rebuilt machine (docs/files.md rule 18). Each store files one Worktable's
// state under its cache key; a backup keeps it with the key written as `@`,
// so a rebuild files it under whatever key the new machine gives.
//
// Stores with their own backup are left to it: Team state and the participant
// list (team-backup.ts), visitor comments (visitor-comment-backup.ts) and the
// share links store, a database that needs a consistent copy. Credentials and
// settings sit in files shared by every Worktable on a machine and need their
// own rule.

const CARRIED_STORES: readonly AppFolderStore[] = APP_FOLDER_STORES.filter(
  (store) =>
    store.label === "worktable" &&
    store.filed === "worktable" &&
    !["teams", "sharing", "visitor-comments"].includes(store.name)
)
const CARRIED = CARRIED_STORES.map((store) => store.name)
const carried = (name: string) =>
  CARRIED_STORES.find((store) => store.name === name)!

const MAX_FILES = 20_000
const MAX_BYTES = 512 * 1024 * 1024
const DIGEST = /^[a-f0-9]{64}$/
const KEY = "@"

/** A carried file's path below `app/stores`: `<store>/@…`, never escaping. */
const StorePath = z
  .string()
  .max(1024)
  .refine((path) => {
    const parts = path.split("/")
    return (
      parts.length >= 2 &&
      CARRIED.includes(parts[0]!) &&
      (parts[1] === KEY || parts[1]!.startsWith(`${KEY}.`)) &&
      parts.every((part) => part && part !== "." && part !== "..")
    )
  }, "not a carried store path")

export const WorktableStoreBackupSchema = z.strictObject({
  version: z.literal(1),
  files: z
    .array(
      z.strictObject({
        path: StorePath,
        size: z.number().int().nonnegative().max(MAX_BYTES),
        sha256: z.string().regex(DIGEST),
      })
    )
    .max(MAX_FILES),
})
export type WorktableStoreBackup = z.infer<typeof WorktableStoreBackupSchema>

const digest = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex")

/**
 * A file a store's writer makes and removes while it writes: a lock, a lock
 * candidate or a temporary file. Never state, and gone at any moment.
 */
const WRITER_SIDECAR = /\.lock(?:$|\.)|\.tmp$|\.tmp-|\.partial$/

const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT"

/** This Worktable's entries in one store: `<key>` or `<key>.…`. */
async function ownEntries(store: string, key: string): Promise<string[]> {
  const names = await readdir(appFolderStorePath(carried(store))).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [] as string[]
      throw error
    }
  )
  return names.filter(
    (name) =>
      (name === key || name.startsWith(`${key}.`)) &&
      !WRITER_SIDECAR.test(name) &&
      // The participant list travels with Team state.
      !(store === "participants" && name === `${key}.json`)
  )
}

/**
 * Every regular file below `path`. Links, special files and writers' sidecars
 * are left out, and so is anything removed while it is being listed.
 */
async function regularFiles(path: string): Promise<string[]> {
  const info = await lstat(path).catch((error) => {
    if (missing(error)) return null
    throw error
  })
  if (!info) return []
  if (info.isFile()) return [path]
  if (!info.isDirectory()) return []
  const names = await readdir(path).catch((error) => {
    if (missing(error)) return [] as string[]
    throw error
  })
  const found: string[] = []
  for (const name of names)
    if (!WRITER_SIDECAR.test(name))
      found.push(...(await regularFiles(join(path, name))))
  return found
}

/**
 * Copy this Worktable's stores into `root/app/stores`, inside the capture
 * barrier. Each store writes its file whole and renames it into place, so a
 * read sees one complete version; an append-only log may end mid-line, which
 * its reader skips.
 */
export async function captureWorktableStores(
  root: string,
  signal?: AbortSignal
): Promise<WorktableStoreBackup | undefined> {
  const key = workspaceCacheKey()
  const files: WorktableStoreBackup["files"] = []
  let bytes = 0
  for (const store of CARRIED) {
    for (const entry of await ownEntries(store, key)) {
      const source = appFolderStorePath(carried(store), entry)
      for (const file of await regularFiles(source)) {
        signal?.throwIfAborted()
        // Removed since it was listed: it is not part of the Worktable now.
        const content = await readFile(file).catch((error) => {
          if (missing(error)) return null
          throw error
        })
        if (!content) continue
        bytes += content.byteLength
        if (files.length >= MAX_FILES || bytes > MAX_BYTES)
          throw new Error("Worktable stores exceed the backup limit")
        const path = [
          store,
          `${KEY}${entry.slice(key.length)}`,
          ...relative(source, file).split(sep).filter(Boolean),
        ].join("/")
        const target = join(root, "app", "stores", ...path.split("/"))
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        const handle = await open(target, "wx", 0o600)
        try {
          await handle.writeFile(content)
          await handle.sync()
        } finally {
          await handle.close()
        }
        files.push({ path, size: content.byteLength, sha256: digest(content) })
      }
    }
  }
  return files.length ? { version: 1, files } : undefined
}

/** Check every carried file in a downloaded snapshot against its manifest. */
export async function inspectWorktableStoreBackup(
  root: string,
  state: WorktableStoreBackup
): Promise<void> {
  for (const file of state.files) {
    const content = await readFile(join(root, "app", "stores", ...file.path.split("/")))
    if (content.byteLength !== file.size || digest(content) !== file.sha256)
      throw new Error("A carried store does not match its backup")
  }
}

/**
 * On a rebuilt machine, before its workspace goes live: put this Worktable's
 * stores back under the key the machine gives it. Only a rebuild does this;
 * an owner's restore in place keeps the stores it has.
 */
export async function restoreWorktableStores(
  root: string,
  state: WorktableStoreBackup | null
): Promise<void> {
  const key = workspaceCacheKey()
  // A recovery that wrote stores and then failed before its workspace went
  // live may be retried with another snapshot. What that attempt wrote goes
  // first, so nothing from the abandoned snapshot stays; what the machine
  // had before any attempt is left alone.
  const journal = join(
    getAppDir(),
    "workspace-transfers",
    `recovered-stores-${key}.json`
  )
  const earlier = await readFile(journal, "utf8").then(
    (text) => z.array(z.string()).parse(JSON.parse(text)),
    (error) => {
      if (missing(error)) return [] as string[]
      throw error
    }
  )
  for (const path of earlier) {
    const [store, entry, ...rest] = path.split("/")
    if (!StorePath.safeParse(path).success) continue
    await rm(
      appFolderStorePath(
        carried(store!),
        `${key}${entry!.slice(KEY.length)}`,
        ...rest
      ),
      { force: true }
    )
  }
  if (!state) {
    await rm(journal, { force: true })
    return
  }
  await inspectWorktableStoreBackup(root, state)
  await mkdir(dirname(journal), { recursive: true, mode: 0o700 })
  await atomicWriteBytes(
    journal,
    new TextEncoder().encode(JSON.stringify(state.files.map((file) => file.path)))
  )
  for (const file of state.files) {
    const [store, entry, ...rest] = file.path.split("/")
    const target = appFolderStorePath(
      carried(store!),
      `${key}${entry!.slice(KEY.length)}`,
      ...rest
    )
    await mkdir(dirname(target), { recursive: true, mode: 0o700 })
    await atomicWriteBytes(
      target,
      await readFile(join(root, "app", "stores", ...file.path.split("/")))
    )
  }
}

// ── Share links ─────────────────────────────────────────────

const SHARE_LINKS_FILE = ["app", "sharing.sqlite"]
const EPOCH = /^[A-Za-z0-9_-]{43}$/

export const ShareLinksBackupSchema = z.strictObject({
  version: z.literal(1),
  size: z.number().int().nonnegative().max(MAX_BYTES),
  sha256: z.string().regex(DIGEST),
  /** The collaboration epoch the store's live links belong to. */
  epoch: z.string().regex(EPOCH),
})
export type ShareLinksBackup = z.infer<typeof ShareLinksBackupSchema>

/** Internal maintenance child: one consistent copy of the store. */
export async function writeShareLinksCapture(
  source: string,
  target: string
): Promise<{ size: number; sha256: string }> {
  const db = new Database(source, { readonly: true })
  try {
    // One read transaction: the store at a single moment.
    db.query("VACUUM INTO ?").run(target)
  } finally {
    db.close()
  }
  await chmod(target, 0o600)
  const content = await readFile(target)
  return { size: content.byteLength, sha256: digest(content) }
}

/** Shared by the server and the CLI that can own a local server process. */
export async function runShareLinksCaptureCommand(
  argv: string[],
  writeResult: (value: string) => unknown
): Promise<boolean> {
  const index = argv.lastIndexOf("share-links-capture")
  if (index === -1) return false
  if (index !== argv.length - 3)
    throw new Error("Invalid private capture arguments")
  await writeResult(
    JSON.stringify(await writeShareLinksCapture(argv[index + 1]!, argv[index + 2]!))
  )
  return true
}

/**
 * The share links store, as one consistent copy, inside the capture barrier.
 * A child process does the copy, so a large store never stalls this server
 * and the capture's deadline can stop it.
 */
export async function captureShareLinks(
  root: string,
  signal?: AbortSignal
): Promise<ShareLinksBackup | undefined> {
  const source = shareLinksDatabasePath()
  if (!existsSync(source)) return undefined
  signal?.throwIfAborted()
  const target = join(root, ...SHARE_LINKS_FILE)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const epoch = await getWorkspaceCollaborationEpoch()
  const entry = import.meta.path.includes("$bunfs/")
    ? []
    : [fileURLToPath(new URL("./index.ts", import.meta.url))]
  try {
    const result = await runBackupCommand(
      [process.execPath, ...entry, "share-links-capture", source, target],
      {
        ...process.env,
        WORKTABLE_APP_DIR: getAppDir(),
        WORKTABLE_WORKSPACE: getWorkspaceRoot(),
      },
      dirname(target),
      AbortSignal.any([
        ...(signal ? [signal] : []),
        AbortSignal.timeout(120_000),
      ]),
      4096
    )
    if (result.code !== 0) throw new Error("Share links capture failed")
    const copied = z
      .strictObject({
        size: z.number().int().nonnegative().max(MAX_BYTES),
        sha256: z.string().regex(DIGEST),
      })
      .parse(JSON.parse(result.stdout))
    return ShareLinksBackupSchema.parse({ version: 1, ...copied, epoch })
  } catch (error) {
    await rm(target, { force: true })
    signal?.throwIfAborted()
    throw error
  }
}

export async function inspectShareLinksBackup(
  root: string,
  state: ShareLinksBackup
): Promise<void> {
  const content = await readFile(join(root, ...SHARE_LINKS_FILE))
  if (content.byteLength !== state.size || digest(content) !== state.sha256)
    throw new Error("Share links do not match their backup")
}

/** The links a backup holds that were live when it was taken, by id. */
export async function backupLiveShareLinkIds(
  root: string,
  state: ShareLinksBackup
): Promise<string[]> {
  await inspectShareLinksBackup(root, state)
  const db = new Database(join(root, ...SHARE_LINKS_FILE), { readonly: true })
  try {
    return db
      .query<{ id: string }, [string]>(
        "SELECT id FROM share_links WHERE revoked_at IS NULL AND workspace_epoch = ?"
      )
      .all(state.epoch)
      .map((row) => row.id)
  } finally {
    db.close()
  }
}

/**
 * On a rebuilt machine, before its workspace goes live: the links when the
 * backup has them, otherwise the owner's policy alone, as before.
 */
export async function restoreShareLinks(
  root: string,
  state: ShareLinksBackup | null,
  policy: Record<string, unknown> | null
): Promise<void> {
  if (!state) {
    await discardUnpublishedLinksRestore()
    await restoreSharingPolicy(policy)
    return
  }
  await inspectShareLinksBackup(root, state)
  await restoreShareLinksStore(join(root, ...SHARE_LINKS_FILE), {
    from: state.epoch,
    to: await getWorkspaceCollaborationEpoch(),
  })
}

// ── Credentials and settings ────────────────────────────────
//
// What machine-wide files hold for this Worktable: its agent credentials (as
// hashes) and when each was used, its agent connections, which app holds
// each credential, the owner's password and sign-in secret, and its own
// settings (spelling, history), never the machine's. One file, so a rebuild
// on another machine keeps agents connected and people signed in. An owner's
// restore in place leaves them as they are.

const CREDENTIALS_FILE = ["app", "credentials.json"]

export const CredentialsBackupSchema = z.strictObject({
  version: z.literal(1),
  size: z.number().int().nonnegative().max(MAX_BYTES),
  sha256: z.string().regex(DIGEST),
})
export type CredentialsBackupState = z.infer<typeof CredentialsBackupSchema>

const CredentialsContent = z.object({
  version: z.literal(1),
  tokens: z.object({
    tokens: z.array(z.unknown()),
    usage: z.record(z.string(), z.string()),
  }),
  agentConnections: z.object({
    connections: z.array(z.unknown()),
    linkedApps: z.array(z.unknown()),
    signIns: z.array(z.unknown()),
  }),
  mcpClients: z.record(z.string(), z.unknown()),
  ownerSession: z.unknown(),
  settings: z.object({
    editor: z.object({ spellcheck: z.unknown() }),
    history: z.object({ retention: z.unknown() }),
  }),
})

export async function captureCredentials(
  root: string
): Promise<CredentialsBackupState> {
  const settings = getServerSettings()
  const content = new TextEncoder().encode(
    JSON.stringify({
      version: 1,
      tokens: await credentialsForBackup(),
      agentConnections: await agentConnectionsForBackup(),
      mcpClients: await mcpClientsForBackup(),
      ownerSession: await ownerSessionForBackup(),
      settings: {
        editor: { spellcheck: settings.editor.spellcheck },
        history: { retention: settings.history.retention },
      },
    })
  )
  if (content.byteLength > MAX_BYTES)
    throw new Error("Credentials exceed the backup limit")
  const target = join(root, ...CREDENTIALS_FILE)
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const handle = await open(target, "wx", 0o600)
  try {
    await handle.writeFile(content)
    await handle.sync()
  } finally {
    await handle.close()
  }
  return { version: 1, size: content.byteLength, sha256: digest(content) }
}

export async function inspectCredentialsBackup(
  root: string,
  state: CredentialsBackupState
): Promise<void> {
  const content = await readFile(join(root, ...CREDENTIALS_FILE))
  if (content.byteLength !== state.size || digest(content) !== state.sha256)
    throw new Error("Credentials do not match their backup")
}

/** The agent credentials a backup holds, as stored. */
export async function backupCredentialTokens(
  root: string,
  state: CredentialsBackupState
): Promise<unknown[]> {
  await inspectCredentialsBackup(root, state)
  const content = CredentialsContent.parse(
    JSON.parse(await readFile(join(root, ...CREDENTIALS_FILE), "utf8"))
  )
  return content.tokens.tokens
}

/** Set while a recovery's credentials are in place but not yet live. */
function credentialsMarker(): string {
  return join(
    getAppDir(),
    "workspace-transfers",
    `recovered-credentials-${workspaceCacheKey()}`
  )
}

/**
 * On a rebuilt machine, before its workspace goes live. A backup without them
 * (an older release's) leaves none of an abandoned recovery's behind.
 */
/** What the machine had before a recovery replaced it, to undo an abandoned one. */
const Before = z.object({
  ownerSession: z.unknown(),
  settings: z.object({
    editor: z.object({ spellcheck: z.unknown() }),
    history: z.object({ retention: z.unknown() }),
  }),
})

export async function restoreCredentials(
  root: string,
  state: CredentialsBackupState | null
): Promise<void> {
  const marker = credentialsMarker()
  const earlier = existsSync(marker)
    ? Before.safeParse(JSON.parse(await readFile(marker, "utf8")))
    : null
  // An earlier recovery that never went live is undone first: its agent
  // credentials and connections go, and the owner's sign-in and settings
  // return to what the machine had before it.
  if (earlier) {
    await restoreCredentialsFromBackup({ tokens: [], usage: {} })
    await restoreAgentConnectionsFromBackup({
      connections: [],
      linkedApps: [],
      signIns: [],
    })
    if (earlier.success) {
      await restoreOwnerSessionFromBackup(earlier.data.ownerSession)
      if (!earlier.data.ownerSession) await forgetOwnerSession()
      await updateServerSettings(earlier.data.settings)
    }
    await rm(marker, { force: true })
  }
  if (!state) return
  await inspectCredentialsBackup(root, state)
  const content = CredentialsContent.parse(
    JSON.parse(await readFile(join(root, ...CREDENTIALS_FILE), "utf8"))
  )
  const settings = getServerSettings()
  await mkdir(dirname(marker), { recursive: true, mode: 0o700 })
  await atomicWriteBytes(
    marker,
    new TextEncoder().encode(
      JSON.stringify({
        ownerSession: await ownerSessionForBackup(),
        settings: {
          editor: { spellcheck: settings.editor.spellcheck },
          history: { retention: settings.history.retention },
        },
      })
    )
  )
  await restoreCredentialsFromBackup(content.tokens)
  await restoreAgentConnectionsFromBackup(content.agentConnections)
  await restoreMcpClientsFromBackup(content.mcpClients)
  await restoreOwnerSessionFromBackup(content.ownerSession)
  await updateServerSettings(content.settings)
}

/** The recovered Worktable went live: its credentials are its own now. */
export async function finishRestoredCredentials(): Promise<void> {
  await rm(credentialsMarker(), { force: true })
}
