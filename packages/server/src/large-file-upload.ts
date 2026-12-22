import { createHash } from "node:crypto"
import { statfs } from "node:fs/promises"
import type { Context } from "hono"
import {
  SPACE_FILE_PART_BYTES as PART_BYTES,
  SPACE_FILE_UPLOAD_MAX_BYTES as MAX_BYTES,
} from "@worktable/types"
import { FILE_VERSION_MAX_BYTES } from "./file-limits.ts"
import { withLocalStagedFile } from "./atomic-file.ts"
import { StagingFile } from "./staged-file.ts"
import { fileWriteFailure, withUploadName } from "./file-uploads.ts"
import {
  createLargeFile,
  DocumentWriteError,
} from "./document-write-service.ts"
import { storageFits, storageLimitBytes } from "./storage-limit.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import { onWorkspaceChange } from "./workspace-events.ts"
import { assertSpaceAccess } from "./team-policy.ts"
import { largeFileUploadsEnabled } from "./files-enabled.ts"

const IDLE_MS = 10 * 60_000

interface Transfer {
  owner: string
  total: number
  next: number
  file?: StagingFile
  last?: { offset: number; hash: string }
  saved?: string
  busy?: { offset: number; done: Promise<void>; waiting: boolean }
  timer: NodeJS.Timeout
}

// The browser retains the File and sends at most one part at a time. Only
// the last part can need replay, including a lost response to publication.
const uploads = new Map<string, Transfer>()

async function forget(id: string, item: Transfer) {
  clearTimeout(item.timer)
  if (uploads.get(id) === item) uploads.delete(id)
  await item.file?.discard()
}

onWorkspaceChange((event) => {
  if (event.type === "workspaceReset") {
    for (const [id, item] of uploads) {
      uploads.delete(id)
      if (!item.busy) void forget(id, item)
    }
  }
})

async function partBytes(request: Request, length: number) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const bytes = new Uint8Array(length)
  let filled = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return filled === length ? bytes : null
      if (filled + value.length > length) {
        await reader.cancel()
        return null
      }
      bytes.set(value, filled)
      filled += value.length
    }
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

export async function receiveFilePart(
  c: Context,
  spaceId: string,
  path: string
) {
  const identity = c.get("identity")
  assertSpaceAccess(spaceId, "edit", identity)
  const owner = JSON.stringify([
    getWorkspaceRoot(),
    spaceId,
    path,
    identity.principal.id,
    identity.team?.memberId,
  ])
  const id = c.req.query("upload") ?? ""
  const cancel = c.req.query("cancel") === "1"
  const offset = cancel ? 0 : Number(c.req.query("offset"))
  const total = Number(c.req.query("total"))
  const length = Math.min(PART_BYTES, total - offset)
  if (
    !/^[a-f0-9]{32}$/.test(id) ||
    !Number.isSafeInteger(total) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % PART_BYTES ||
    total <= FILE_VERSION_MAX_BYTES ||
    length <= 0
  )
    return c.json({ error: "Invalid file part." }, 400)
  if (total > MAX_BYTES)
    return c.json(
      { error: "Files can be up to 1 GiB.", code: "PAYLOAD_TOO_LARGE" },
      413
    )
  const expired = () =>
    c.json({ error: "This upload is no longer available." }, 410)
  const full = () =>
    c.json(
      { error: "There isn’t room for this upload.", code: "STORAGE_LIMIT" },
      413
    )
  let item = uploads.get(id)
  if (!item) {
    if (cancel || offset !== 0) return expired()
    let reserved = 0
    let active = 0
    for (const transfer of uploads.values()) {
      if (!transfer.saved) {
        reserved += transfer.total
        active++
      }
    }
    if (active >= 4 || uploads.size >= 512)
      return c.json(
        { error: "Other uploads are still in progress. Try again shortly." },
        503
      )
    if (
      reserved + total > storageLimitBytes() ||
      !storageFits(reserved + total)
    )
      return full()
    const timer = setTimeout(() => {
      if (!item!.busy) void forget(id, item!)
    }, IDLE_MS).unref()
    item = { owner, total, next: 0, timer }
    uploads.set(id, item)
  }
  if (item.owner !== owner || item.total !== total) return expired()
  if (cancel) {
    if (!item.saved && item.next < total) {
      uploads.delete(id)
      if (!item.busy) await forget(id, item)
    }
    return c.body(null, 204)
  }
  // A lost connection can leave the original request publishing a large
  // file on another disk. Let one retry wait for its receipt, then verify
  // the bytes as for any other replay. Don't queue additional bodies.
  if (item.busy && item.busy.offset === offset && !item.busy.waiting) {
    item.busy.waiting = true
    await item.busy.done
    if (uploads.get(id) !== item || !largeFileUploadsEnabled()) return expired()
    assertSpaceAccess(spaceId, "edit", identity)
  }
  if (item.busy)
    return c.json({ error: "Still receiving the previous part." }, 503)
  if (offset !== item.next && offset !== item.last?.offset)
    return c.json({ error: "Unexpected file part." }, 409)
  const { promise, resolve } = Promise.withResolvers<void>()
  item.busy = { offset, done: promise, waiting: false }
  try {
    if (!item.file && !item.saved) {
      item.file = await StagingFile.create()
      const disk = await statfs(item.file.path)
      const reserved = [...uploads.values()].reduce(
        (n, x) => n + (x.saved ? 0 : x.total - x.next),
        0
      )
      if (reserved > disk.bavail * disk.bsize) {
        await forget(id, item)
        return full()
      }
    }
    const bytes = await partBytes(c.req.raw, length)
    if (!bytes) {
      if (!item.next) await forget(id, item)
      return c.json({ error: "Incomplete file part." }, 400)
    }
    if (uploads.get(id) !== item || !largeFileUploadsEnabled()) return expired()
    const hash = createHash("sha256").update(bytes).digest("hex")
    if (item.last?.offset === offset) {
      if (item.last.hash !== hash)
        return c.json({ error: "The file part changed." }, 409)
      return c.json({ next: item.next, path: item.saved })
    }
    await item.file!.append(bytes)
    item.last = { offset, hash }
    item.next += length
    if (item.next < total) return c.json({ next: item.next })
    const staged = await item.file!.finish()
    const published = await withLocalStagedFile(
      getWorkspaceRoot(),
      staged,
      (local) => {
        return withUploadName(path, true, async (candidate) => {
          if (uploads.get(id) !== item || !largeFileUploadsEnabled()) {
            throw new DocumentWriteError("invalid", "Upload expired")
          }
          return createLargeFile(
            spaceId,
            candidate,
            local,
            identity.principal.id
          )
        })
      }
    )
    item.saved = published.path
    await item.file!.discard()
    item.file = undefined
    return c.json({ next: total, path: item.saved }, 201)
  } catch (error) {
    await forget(id, item)
    const refused = fileWriteFailure(error)
    if (refused) return c.json(refused.body, refused.status)
    throw error
  } finally {
    item.busy = undefined
    resolve()
    if (uploads.get(id) === item) item.timer.refresh()
    else if (item.file) await forget(id, item)
  }
}
