import { createHash, randomBytes } from "node:crypto"
import { mkdir, open, rm } from "node:fs/promises"
import { join } from "node:path"
import { fromMarkdown } from "mdast-util-from-markdown"
import { gfmFromMarkdown } from "mdast-util-gfm"
import { gfm } from "micromark-extension-gfm"
import {
  DOCUMENT_GENERATION_MAX_ENTRY_BYTES,
  THREAD_FILE_LIMIT,
  ThreadFileName,
  threadFileHref,
  threadFileFromHref,
  type ThreadFile,
  type Thread,
} from "@worktable/types"
import { onWorkspaceChange } from "./workspace-events.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import {
  copyStagedFileInto,
  discardStagedFile,
  type StagedFile,
} from "./staged-file.ts"
import { contentHashFromHex, currentFileRevision } from "./file-revision.ts"
import { storageFits } from "./storage-limit.ts"

type Upload = {
  owner: string
  root: string
  file: ThreadFile
  staged: StagedFile
  timer: NodeJS.Timeout
  busy: boolean
}
const uploads = new Map<string, Upload>()

function discard(entry: Upload) {
  clearTimeout(entry.timer)
  uploads.delete(entry.file.id)
  return discardStagedFile(entry.staged)
}

onWorkspaceChange((event) => {
  if (event.type === "workspaceReset") {
    for (const entry of uploads.values()) if (!entry.busy) void discard(entry)
  }
})

function ownedUpload(owner: string, id: string) {
  const entry = uploads.get(id)
  if (
    entry &&
    !entry.busy &&
    entry.owner === owner &&
    entry.root === getWorkspaceRoot()
  )
    return entry
}

export function removeThreadUpload(owner: string, id: string) {
  const entry = ownedUpload(owner, id)
  if (entry) return discard(entry)
}

/** A restored draft can preview its bytes until it is posted or discarded. */
export async function openThreadUpload(owner: string, id: string) {
  const entry = ownedUpload(owner, id)
  if (!entry) return null
  const { path } = entry.staged
  const revision = await currentFileRevision(path).catch(() => null)
  if (
    !revision ||
    revision.size !== entry.file.size ||
    ownedUpload(owner, id) !== entry
  )
    return null
  return {
    fileName: entry.file.name,
    pinned: { path, ...revision },
    contentHash: contentHashFromHex(entry.staged.sha256),
  }
}

/** The caller gives us the staged bytes. Expire abandoned drafts, even
 * when the browser disappeared without explicitly removing them. */
export async function keepThreadUpload(
  owner: string,
  name: string,
  staged: StagedFile
) {
  try {
    const root = getWorkspaceRoot()
    const file: ThreadFile = {
      id: "att_" + randomBytes(16).toString("hex"),
      name: ThreadFileName.parse(name),
      size: staged.byteLength,
    }
    if (
      file.size > DOCUMENT_GENERATION_MAX_ENTRY_BYTES ||
      !storageFits(file.size)
    )
      throw new Error("There isn’t room for this file.")
    let count = 0
    for (const entry of uploads.values())
      if (entry.root === root && entry.owner === owner) count++
    if (count >= THREAD_FILE_LIMIT * 2 || uploads.size >= 500)
      throw new Error("Remove an unfinished upload before adding another file.")
    const timer = setTimeout(
      function expire() {
        const entry = uploads.get(file.id)
        if (!entry) return
        if (entry.busy) {
          entry.timer = setTimeout(expire, 60000)
          return
        }
        void discard(entry)
      },
      60 * 60 * 1000
    )
    timer.unref()
    uploads.set(file.id, { owner, root, file, staged, timer, busy: false })
    return file
  } catch (error) {
    await discardStagedFile(staged)
    throw error
  }
}

/** Only links the thread renderer displays publish bytes. Code examples,
 * escaped markup and unused link definitions leave a draft private. */
export function threadFilesIn(body: string): ThreadFile[] {
  if (!body.includes("/threads/files/")) return []
  const { children } = fromMarkdown(body, {
    extensions: [gfm()],
    mdastExtensions: [gfmFromMarkdown()],
  })
  const files = new Map<string, ThreadFile>()
  const definitions = new Map<string, string>()
  const references = new Set<string>()
  const add = (href: string) => {
    const file = threadFileFromHref(href)
    if (file) files.set(file.id, file)
  }
  // Visit in source order so the first definition of a label wins.
  const visit = (nodes: typeof children) => {
    for (const node of nodes) {
      if (node.type === "link") add(node.url)
      else if (node.type === "linkReference") references.add(node.identifier)
      else if (node.type === "definition") {
        if (!definitions.has(node.identifier))
          definitions.set(node.identifier, node.url)
      } else if ("children" in node) visit(node.children)
    }
  }
  visit(children)
  for (const label of references) {
    const href = definitions.get(label)
    if (href) add(href)
  }
  return [...files.values()]
}

// Bind the name (and hence the file type), size and opaque id to the
// stored bytes. Never use an authored filename as a path.
function filePath(dir: string, threadId: string, file: ThreadFile) {
  const key = createHash("sha256").update(threadFileHref(file)).digest("hex")
  return join(dir, `${threadId}.${key}.bin`)
}

export async function openThreadFile(dir: string, thread: Thread, id: string) {
  for (const message of thread.messages) {
    // Skip unrelated posts unless Markdown could have decoded the ID
    // from a character reference or an escaped underscore.
    if (!message.body.includes(id) && !/[&\\]/.test(message.body)) continue
    const file = threadFilesIn(message.body).find((f) => f.id === id)
    if (!file) continue
    const path = filePath(dir, thread.id, file)
    const revision = await currentFileRevision(path).catch(() => null)
    if (
      !revision ||
      revision.size !== file.size ||
      file.size > DOCUMENT_GENERATION_MAX_ENTRY_BYTES
    )
      return null
    return { file, pinned: { path, ...revision } }
  }
  return null
}

/** Called inside the message lock, after the idempotency check. No
 * reference becomes visible until all of its bytes are in place. */
export async function publishThreadFiles(
  dir: string,
  threadId: string,
  owner: string,
  files: ThreadFile[],
  save: () => Promise<void>
) {
  if (!files.length) return save()
  const ready: Upload[] = []
  const unavailable: string[] = []
  for (const file of files) {
    const entry = ownedUpload(owner, file.id)
    if (entry && threadFileHref(entry.file) === threadFileHref(file))
      ready.push(entry)
    else unavailable.push(file.id)
  }
  if (unavailable.length) return unavailable
  for (const entry of ready) entry.busy = true
  const created: string[] = []
  try {
    await mkdir(dir, { recursive: true })
    for (const { file, staged } of ready) {
      const path = filePath(dir, threadId, file)
      const out = await open(path, "wx", 0o600)
      created.push(path)
      try {
        await copyStagedFileInto(staged, out)
      } finally {
        await out.close()
      }
    }
    await save()
  } catch (error) {
    await Promise.all(
      created.map((path) => rm(path, { force: true }).catch(() => undefined))
    )
    throw error
  } finally {
    for (const entry of ready) entry.busy = false
  }
  await Promise.all(ready.map(discard))
}
