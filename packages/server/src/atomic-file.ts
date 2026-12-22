import { randomBytes } from "node:crypto"
import { constants } from "node:fs"
import { link, lstat, open, rename, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { copyStagedFileInto, type StagedFile } from "./staged-file.ts"
import { noteStorageChange } from "./storage-usage.ts"

const ATOMIC_WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_EXCL |
  (constants.O_NOFOLLOW ?? 0)

const ATOMIC_WRITE_TEMPORARY_FILE_PATTERN =
  /^\.worktable-write-\d+-[0-9a-f]{32}\.tmp$/

export function isAtomicWriteTemporaryFileName(name: string): boolean {
  return ATOMIC_WRITE_TEMPORARY_FILE_PATTERN.test(name)
}

/** Bytes in memory, or a staged file copied a chunk at a time. */
async function writeContent(
  handle: Awaited<ReturnType<typeof open>>,
  content: Uint8Array | StagedFile
): Promise<void> {
  if (content instanceof Uint8Array) await handle.writeFile(content)
  else await copyStagedFileInto(content, handle)
}

/**
 * Publishes text through a fresh sibling file without ever opening an
 * attacker-provided temporary symlink.
 */
export async function atomicWriteText(
  filePath: string,
  text: string
): Promise<void> {
  await atomicWriteBytes(filePath, new TextEncoder().encode(text))
}

/**
 * Publishes bytes through a fresh sibling file without ever opening an
 * attacker-provided temporary symlink.
 */
export async function atomicWriteBytes(
  filePath: string,
  bytes: Uint8Array
): Promise<void> {
  await atomicWriteBytesAfterValidation(filePath, bytes, async () => true)
}

/**
 * Publishes bytes only if the caller's source fence still holds after the
 * complete replacement has been staged beside its destination.
 */
export async function atomicWriteBytesAfterValidation(
  filePath: string,
  bytes: Uint8Array | StagedFile,
  validate: () => boolean | Promise<boolean>
): Promise<boolean> {
  const temporaryPath = join(
    dirname(filePath),
    `.worktable-write-${process.pid}-${randomBytes(16).toString("hex")}.tmp`
  )
  let published = false
  try {
    const handle = await open(temporaryPath, ATOMIC_WRITE_FLAGS, 0o666)
    try {
      await writeContent(handle, bytes)
    } finally {
      await handle.close()
    }
    if (!(await validate())) return false
    await rename(temporaryPath, filePath)
    published = true
    noteStorageChange(filePath)
    return true
  } finally {
    if (!published) {
      await rm(temporaryPath, { force: true }).catch(() => undefined)
    }
  }
}

/**
 * Put a closed upload on the workspace volume before taking a Space lock.
 * Usually the stage is already there. A cross-volume copy uses the same
 * private temporary name that watchers and exports ignore.
 */
export async function withLocalStagedFile<T>(
  directory: string,
  file: StagedFile,
  publish: (local: StagedFile) => Promise<T>
): Promise<T> {
  const source = await lstat(file.path)
  if (!source.isFile() || source.size !== file.byteLength)
    throw new Error("Staged file changed before publication")
  if (source.dev === (await lstat(directory)).dev) return publish(file)
  const path = join(
    directory,
    `.worktable-write-${process.pid}-${randomBytes(16).toString("hex")}.tmp`
  )
  const handle = await open(path, ATOMIC_WRITE_FLAGS, 0o600)
  try {
    try {
      await copyStagedFileInto(file, handle)
    } finally {
      await handle.close()
    }
    return await publish({ ...file, path })
  } finally {
    await rm(path, { force: true }).catch(() => undefined)
  }
}

/** Publish a new file without replacing a source created by another writer. */
export async function atomicCreateBytes(
  filePath: string,
  bytes: Uint8Array | StagedFile
): Promise<void> {
  const temporaryPath = join(
    dirname(filePath),
    `.worktable-write-${process.pid}-${randomBytes(16).toString("hex")}.tmp`
  )
  try {
    const handle = await open(temporaryPath, ATOMIC_WRITE_FLAGS, 0o666)
    try {
      await writeContent(handle, bytes)
    } finally {
      await handle.close()
    }
    await link(temporaryPath, filePath)
    noteStorageChange(filePath)
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
  }
}
