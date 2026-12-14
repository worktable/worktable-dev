import { watch } from "node:fs"
import type { Dirent } from "node:fs"
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs"
import { join } from "node:path"
import { CanonicalIdSchema, WidgetIdSchema } from "@worktable/types"
import { isAtomicWriteTemporaryFileName } from "./atomic-file.ts"
import { debugLogging, logError } from "./debug-log.ts"
import {
  getSpacesBaseDir,
  notePathEventIfSuppressed,
  PREPARED_SPACE_MARKER,
} from "./store.ts"
import { getWorkspaceRoot, LIBRARY_FILE } from "./workspace.ts"
import { noteStorageChange } from "./storage-usage.ts"
import {
  notifyWorkspaceChange,
  onWorkspaceChange,
  type ChangeEvent,
  type ChangeHandler,
  type DocSourceChangeEvent,
  threadEventLocation,
} from "./workspace-events.ts"
import { classifiedDocSourceEvent } from "./document-filesystem-coordinator.ts"
import {
  documentSpaceForPath,
  noteSpaceChanged,
  noteWorkspaceActivity,
} from "./workspace-read-model.ts"

export {
  notifyWorkspaceChange,
  onWorkspaceChange,
  type ChangeEvent,
} from "./workspace-events.ts"

interface WorkspaceWatchHandle {
  close(): void
  on(event: "error", listener: (error: Error) => void): unknown
}

export interface WorkspaceWatcherOptions {
  debounceMs?: number
  /** Route watcher-originated document activity through its coordinator. */
  onDocumentChange?: (event: DocumentFilesystemChangeEvent) => void
  /** Observe a queued debounce boundary; used to coordinate real-I/O tests. */
  onPendingChange?: (event: WatcherEvent | null) => void
  watch?: (
    directory: string,
    listener: (eventType: string, filename: string | null) => void,
    recursive?: boolean
  ) => WorkspaceWatchHandle
  schedule?: (
    callback: () => void,
    delayMs: number
  ) => ReturnType<typeof setTimeout>
  cancel?: (timer: ReturnType<typeof setTimeout>) => void
}

/** What the watcher reports: a workspace change, or a `.json` to classify. */
export type WatcherEvent = ChangeEvent | DocSourceChangeEvent

export type DocumentFilesystemChangeEvent =
  | Extract<ChangeEvent, { type: "doc" | "widget" | "documentCorpus" }>
  | DocSourceChangeEvent

// ============================================================
// Types
// ============================================================

// ============================================================
// Spaces base dir
// ============================================================

function spacesDir(): string {
  return getSpacesBaseDir()
}

function worktableThreadsDir(): string {
  return join(getWorkspaceRoot(), "threads")
}

function directoryIdentity(path: string): string | null {
  try {
    const info = statSync(path)
    return info.isDirectory() ? `${info.dev}:${info.ino}` : null
  } catch {
    return null
  }
}

function directoryFingerprint(path: string): string | null {
  try {
    const info = statSync(path)
    return info.isDirectory()
      ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
      : null
  } catch {
    return null
  }
}

function rootThreadSnapshot(dir: string): Map<string, string> | null {
  const snapshot = new Map<string, string>()
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return null
  }
  try {
    for (const entry of entries) {
      if (
        !entry.isFile() ||
        !/^thr_[A-Za-z0-9_-]{12,}\.json$/.test(entry.name)
      ) {
        continue
      }
      const info = statSync(join(dir, entry.name))
      snapshot.set(
        entry.name.slice(0, -".json".length),
        `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
      )
    }
  } catch {
    return null
  }
  return snapshot
}

const ROOT_THREAD_REPLACEMENT_POLL_MS = 100

// ============================================================
// Parse a changed file path into a ChangeEvent
// ============================================================

// Exported for tests: pure path→event parsing, no fs access.
export function parseChangedPath(
  spacesBase: string,
  filename: string | null,
  watchedDir: string
): WatcherEvent | null {
  if (!filename) return null

  // watchedDir is the directory being watched
  // We need to determine what changed
  const fullPath = join(watchedDir, filename)

  // Relative to spacesBase
  const relative = fullPath.slice(spacesBase.length + 1) // e.g. "cms-research/space.json" or "cms-research/views/foo.json"
  const parts = relative.split("/")

  const spaceId = parts[0]

  if (!spaceId || !CanonicalIdSchema.safeParse(spaceId).success) return null

  // The private marker proves this is an unpublished directory owned by the
  // first-run transaction. A user-created space may legitimately slug to the
  // same UUID-shaped name and must remain fully observable without the marker.
  if (existsSync(join(spacesBase, spaceId, PREPARED_SPACE_MARKER))) {
    return null
  }

  // Linux can report only a removed or moved directory's name. Reconcile the
  // identity from the stable parent even though its space.json is no longer
  // available to produce the more specific event below.
  if (parts.length === 1) return { type: "space", spaceId }

  // space.json
  if (parts.length === 2 && parts[1] === "space.json") {
    return { type: "space", spaceId }
  }

  if (parts.length === 2 && parts[1] === "doc-aliases.json") {
    return { type: "docAliases", spaceId }
  }

  if (
    parts.length === 3 &&
    parts[1] === "threads" &&
    parts[2]?.endsWith(".json")
  ) {
    const threadId = parts[2].slice(0, -".json".length)
    if (/^thr_[A-Za-z0-9_-]{12,}$/.test(threadId)) {
      return {
        type: "thread",
        location: { kind: "space", spaceId },
        spaceId,
        threadId,
      }
    }
  }
  // Atomic writers may report only their temporary path on Linux. Any
  // non-canonical activity inside this bounded directory reconciles its
  // current canonical files instead of guessing an editor-specific suffix.
  if (parts[1] === "threads") {
    if (parts.length === 3 && isThreadUpload(parts[2])) return null
    return {
      type: "threadCollectionReconcile",
      location: { kind: "space", spaceId },
      spaceId,
    }
  }

  // widgets/<widget/path/id>/widget.yaml or .../index.html — widget ids are
  // slash-joined segments, so the id is everything between widgets/ and the file.
  if (parts.length >= 4 && parts[1] === "widgets") {
    const file = parts[parts.length - 1]
    if (file === "widget.yaml" || file === "index.html") {
      const widgetId = parts.slice(2, -1).join("/")
      if (widgetId) return { type: "widget", spaceId, widgetId }
    }
  }
  if (parts.length >= 3 && parts[1] === "widgets") {
    const widgetId = parts.slice(2).join("/")
    if (WidgetIdSchema.safeParse(widgetId).success) {
      return { type: "widget", spaceId, widgetId }
    }
  }
  if (parts[1] === "widgets") {
    const file = parts[parts.length - 1] ?? ""
    const insideCoreBundle = parts
      .slice(2, -1)
      .some((segment) => segment.endsWith(".wtdoc"))
    if (
      !insideCoreBundle &&
      (file === "state.yaml" ||
        file.startsWith("state.yaml.") ||
        file.startsWith(".state.yaml.") ||
        isAtomicWriteTemporaryFileName(file))
    ) {
      return null
    }
    return { type: "documentCorpus", spaceId }
  }

  // records/<collectionId>/schema.yaml or records/<collectionId>/<recordId>.yaml
  //
  // On Linux, an atomic `<record>.yaml.tmp -> <record>.yaml` write can emit
  // ONLY the temporary path. Worktable's own writes use exactly that name
  // (atomicWriteText), so `<file>.yaml.tmp` maps to its canonical file: the
  // ingest reads that file, and one record write stays one record event
  // instead of a scan of the whole collection. Any other activity below the
  // collection is deliberately normalized to a bounded collection reconcile:
  // external editors use many temporary naming schemes; do not guess them.
  if (parts.length >= 3 && parts[1] === "records") {
    const collectionId = parts[2]
    if (!collectionId) return null
    if (parts.length === 4) {
      const written = parts[3] ?? ""
      const ownTemporary = written.endsWith(".yaml.tmp")
      const file = ownTemporary ? written.slice(0, -".tmp".length) : written
      if (file === "schema.yaml")
        return { type: "recordCollection", spaceId, collectionId }
      const recordId = file.endsWith(".yaml") ? file.slice(0, -".yaml".length) : ""
      if (recordId && (!ownTemporary || CanonicalIdSchema.safeParse(recordId).success)) {
        return { type: "record", spaceId, collectionId, recordId }
      }
    }
    return { type: "recordCollectionReconcile", spaceId, collectionId }
  }

  // docs/{any/nested/path}.json, .md, or .html
  if (parts.length >= 3 && parts[1] === "docs") {
    const docParts = parts.slice(2)
    const lastPart = docParts[docParts.length - 1]
    if (lastPart?.endsWith(".json")) {
      // A Doc or a plain file: decided before dispatch, by its whole name.
      return { type: "docSource", spaceId, file: docParts.join("/") }
    }
    if (lastPart?.endsWith(".md")) {
      const docPath = docParts.join("/").replace(/\.md$/, "")
      return { type: "doc", spaceId, docPath }
    }
    if (lastPart?.endsWith(".html")) {
      // An HTML Doc or a plain file, decided the same way.
      return { type: "docSource", spaceId, file: docParts.join("/") }
    }
    return { type: "documentCorpus", spaceId, paths: [docParts.join("/")] }
  }

  if (
    parts.length === 2 &&
    (parts[1] === "docs.meta.json" ||
      parts[1]?.startsWith("docs.meta.json.") ||
      parts[1] === "documents.meta.json" ||
      parts[1]?.startsWith("documents.meta.json.") ||
      isAtomicWriteTemporaryFileName(parts[1] ?? ""))
  ) {
    return { type: "documentCorpus", spaceId }
  }

  return null
}

export function parseWorktableThreadChangedPath(
  threadsBase: string,
  filename: string | null,
  watchedDir: string
): ChangeEvent | null {
  if (!filename) return null
  const fullPath = join(watchedDir, filename)
  const relative = fullPath.slice(threadsBase.length + 1)
  const parts = relative.split("/")
  if (parts.length === 1 && isThreadUpload(parts[0])) return null
  if (parts.length === 1 && parts[0]?.endsWith(".json")) {
    const threadId = parts[0].slice(0, -".json".length)
    if (/^thr_[A-Za-z0-9_-]{12,}$/.test(threadId)) {
      return {
        type: "thread",
        location: { kind: "worktable" },
        threadId,
      }
    }
  }
  return {
    type: "threadCollectionReconcile",
    location: { kind: "worktable" },
  }
}

// ============================================================
// WorkspaceWatcher class
// ============================================================

export class WorkspaceWatcher {
  private handlerOffs: Set<() => void> = new Set()
  private watchers: Map<string, WorkspaceWatchHandle> = new Map()
  private debounceTimers: Map<
    string,
    { timer: ReturnType<typeof setTimeout>; flush: () => void }
  > = new Map()
  private rootThreadsIdentity: string | null = null
  private rootThreadPoller: ReturnType<typeof setInterval> | null = null
  private rootThreadPollDirectoryFingerprint: string | null = null
  private rootThreadPollSnapshot = new Map<string, string>()
  private stopping = false
  private readonly debounceMs: number
  private readonly watchFileSystem: NonNullable<
    WorkspaceWatcherOptions["watch"]
  >
  private readonly schedule: NonNullable<WorkspaceWatcherOptions["schedule"]>
  private readonly cancel: NonNullable<WorkspaceWatcherOptions["cancel"]>
  private readonly onDocumentChange?: NonNullable<
    WorkspaceWatcherOptions["onDocumentChange"]
  >
  private readonly onPendingChange?: NonNullable<
    WorkspaceWatcherOptions["onPendingChange"]
  >

  constructor(options: number | WorkspaceWatcherOptions = 50) {
    const resolved =
      typeof options === "number" ? { debounceMs: options } : options
    this.debounceMs = resolved.debounceMs ?? 50
    this.watchFileSystem =
      resolved.watch ??
      ((directory, listener, recursive = true) =>
        watch(directory, { recursive }, (eventType, filename) =>
          listener(eventType, filename)
        ))
    this.schedule = resolved.schedule ?? setTimeout
    this.cancel = resolved.cancel ?? clearTimeout
    this.onDocumentChange = resolved.onDocumentChange
    this.onPendingChange = resolved.onPendingChange
  }

  on(handler: ChangeHandler): () => void {
    const offGlobal = onWorkspaceChange(handler)
    const off = () => {
      offGlobal()
      this.handlerOffs.delete(off)
    }
    this.handlerOffs.add(off)
    return off
  }

  start(): void {
    this.stopping = false
    try {
      const dir = spacesDir()
      const workspaceRoot = getWorkspaceRoot()

      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true })
      }
      const rootThreads = worktableThreadsDir()
      if (!existsSync(rootThreads)) {
        mkdirSync(rootThreads, { recursive: true })
      }
      this.rootThreadsIdentity = directoryIdentity(rootThreads)
      this.rootThreadPollDirectoryFingerprint = directoryFingerprint(rootThreads)
      this.rootThreadPollSnapshot = rootThreadSnapshot(rootThreads) ?? new Map()
      this.watchDir(workspaceRoot, true)
      this.watchDir(rootThreads)
      this.watchDir(dir)
    } catch (error) {
      // Starting is one lifecycle boundary: if a later directory cannot be
      // watched, release every handle acquired earlier in this attempt.
      this.stop()
      throw error
    }
  }

  private watchDir(dir: string, rootThreadParent = false): void {
    if (this.watchers.has(dir)) return

    const spacesBase = spacesDir()
    const rootThreads = worktableThreadsDir()
    const worktableThreadWatch = rootThreadParent || dir.startsWith(rootThreads)
    const parse = (filename: string | null) =>
      worktableThreadWatch
        ? parseWorktableThreadChangedPath(rootThreads, filename, dir)
        : parseChangedPath(spacesBase, filename, dir)
    const watcher = this.watchFileSystem(dir, (eventType, filename) => {
      if (!filename) return
      const changedPath = filename.replaceAll("\\", "/")
      // Atomic directory replacement may be reported only under the source
      // name, so every root-level rename rechecks the stable threads path.
      if (rootThreadParent && eventType !== "rename") return
      // Except files saved atomically beside the threads, such as the skill
      // libraries' (Bun reports that rename only under its temporary name).
      if (
        rootThreadParent &&
        (changedPath === LIBRARY_FILE || isAtomicWriteTemporaryFileName(changedPath))
      )
        return

      // Ambiguous record activity is debounced PER COLLECTION, not per temp
      // file. A 60-record agent batch should cause one bounded scan, not 60.
      const parsed = parse(changedPath)
      const fullPath = join(dir, changedPath)
      // Any activity, including the server's own suppressed writes and
      // temporary files, ages the read model before debouncing. Bun 1.3
      // reports an atomic rename only under its temporary name.
      const changedSpace = documentSpaceForPath(spacesBase, fullPath)
      if (changedSpace) noteSpaceChanged(changedSpace)
      else noteWorkspaceActivity()
      noteStorageChange(fullPath)
      const rawSuppressed = notePathEventIfSuppressed(fullPath)
      const key = rootThreadParent
        ? "thread-root-parent"
        : parsed?.type === "recordCollectionReconcile"
          ? `record-reconcile:${parsed.spaceId}/${parsed.collectionId}`
          : parsed?.type === "threadCollectionReconcile"
            ? `thread-reconcile:${JSON.stringify(threadEventLocation(parsed))}`
            : join(dir, changedPath)
      const existing = this.debounceTimers.get(key)
      if (existing) this.cancel(existing.timer)

      const flush = () => {
        this.debounceTimers.delete(key)

        if (rootThreadParent) {
          const nextIdentity = directoryIdentity(rootThreads)
          if (nextIdentity !== this.rootThreadsIdentity) {
            this.rootThreadsIdentity = nextIdentity
            this.startRootThreadPolling(rootThreads)
          }
          const existingRootWatcher = this.watchers.get(rootThreads)
          existingRootWatcher?.close()
          this.watchers.delete(rootThreads)
          if (!this.stopping && existsSync(rootThreads)) {
            this.watchDir(rootThreads)
          }
          const location = { kind: "worktable" } as const
          this.emit({ type: "threadCollectionReconcile", location })
          this.emitCanonicalThreadFiles(location)
          if (this.rootThreadPoller) {
            this.rootThreadPollDirectoryFingerprint =
              directoryFingerprint(rootThreads)
            const snapshot = rootThreadSnapshot(rootThreads)
            if (snapshot) this.rootThreadPollSnapshot = snapshot
          }
          return
        }

        // Check if this path is suppressed (internal REST write)
        const directory = isDirectory(fullPath)
        if (directory) {
          if (!this.stopping) {
            try {
              this.watchDir(fullPath)
            } catch (error) {
              // Atomic publication can rename a nested directory away after
              // discovery but before fs.watch() registers it. The stable
              // parent watcher observes the destination; other errors remain
              // fatal so a broken root watch cannot fail silently.
              if ((error as { code?: unknown })?.code !== "ENOENT") throw error
            }
          }
          this.emitExistingFiles(fullPath)
        }

        if (this.rootThreadPoller && dir === rootThreads) {
          this.rootThreadPollDirectoryFingerprint = directoryFingerprint(dir)
          const snapshot = rootThreadSnapshot(dir)
          if (snapshot) this.rootThreadPollSnapshot = snapshot
        }

        const suppressed =
          rawSuppressed || notePathEventIfSuppressed(fullPath)
        const event = parse(changedPath)
        if (debugLogging) {
          console.debug(
            `[Worktable] watcher debounce: file=${changedPath}, parsed=${event ? JSON.stringify(event) : "null"}, suppressed=${suppressed}`
          )
        }

        if (suppressed) {
          return
        }

        if (event) {
          this.emit(event)
          if (event.type === "threadCollectionReconcile" && !directory) {
            this.emitCanonicalThreadFiles(threadEventLocation(event))
          }
        }
      }
      const timer = this.schedule(flush, this.debounceMs)

      this.debounceTimers.set(key, { timer, flush })
      this.onPendingChange?.(parsed)
    }, !rootThreadParent)

    watcher.on("error", (err) => {
      console.error("[WorkspaceWatcher] fs.watch error:", logError(err))
    })

    this.watchers.set(dir, watcher)
  }

  flushPending(): void {
    const pending = [...this.debounceTimers.values()]
    for (const { timer } of pending) {
      this.cancel(timer)
    }
    for (const { flush } of pending) flush()
  }

  stop({ flushPending = false }: { flushPending?: boolean } = {}): void {
    this.stopping = true
    if (this.rootThreadPoller) clearInterval(this.rootThreadPoller)
    this.rootThreadPoller = null
    this.rootThreadPollDirectoryFingerprint = null
    this.rootThreadPollSnapshot.clear()
    for (const watcher of this.watchers.values()) watcher.close()
    this.watchers.clear()
    if (flushPending) this.flushPending()
    else {
      for (const { timer } of this.debounceTimers.values()) this.cancel(timer)
      this.debounceTimers.clear()
    }
    for (const off of [...this.handlerOffs]) off()
  }

  private emit(event: WatcherEvent): void {
    if (
      this.onDocumentChange &&
      (event.type === "doc" ||
        event.type === "widget" ||
        event.type === "documentCorpus" ||
        event.type === "docSource")
    ) {
      this.onDocumentChange(event)
      return
    }
    if (event.type === "docSource") {
      // Without a coordinator, decide what it is before anyone hears of it.
      void classifiedDocSourceEvent(event)
        .then(notifyWorkspaceChange)
        .catch((error: unknown) =>
          console.error("[WorkspaceWatcher] document change dropped:", logError(error))
        )
      return
    }
    notifyWorkspaceChange(event)
  }

  private startRootThreadPolling(dir: string): void {
    if (this.rootThreadPoller) return
    this.rootThreadPollDirectoryFingerprint = directoryFingerprint(dir)
    this.rootThreadPollSnapshot = rootThreadSnapshot(dir) ?? new Map()
    this.rootThreadPoller = setInterval(() => {
      if (this.stopping) return
      const directoryState = directoryFingerprint(dir)
      if (
        !directoryState ||
        directoryState === this.rootThreadPollDirectoryFingerprint
      ) {
        return
      }
      this.rootThreadPollDirectoryFingerprint = directoryState
      const previous = this.rootThreadPollSnapshot
      const next = rootThreadSnapshot(dir)
      if (!next) return
      this.rootThreadPollSnapshot = next
      const changed = new Set<string>()
      for (const [threadId, fingerprint] of next) {
        if (previous.get(threadId) !== fingerprint) changed.add(threadId)
      }
      for (const threadId of previous.keys()) {
        if (!next.has(threadId)) changed.add(threadId)
      }
      if (changed.size === 0) return

      const location = { kind: "worktable" } as const
      this.emit({ type: "threadCollectionReconcile", location })
      for (const threadId of changed) {
        const path = join(dir, `${threadId}.json`)
        if (!notePathEventIfSuppressed(path)) {
          this.emit({ type: "thread", location, threadId })
        }
      }
    }, ROOT_THREAD_REPLACEMENT_POLL_MS)
    this.rootThreadPoller.unref?.()
  }

  private emitExistingFiles(dir: string): void {
    const spacesBase = spacesDir()
    const rootThreads = worktableThreadsDir()
    for (const file of listFiles(dir)) {
      const relative = file.slice(dir.length + 1)
      const event = dir.startsWith(rootThreads)
        ? parseWorktableThreadChangedPath(rootThreads, relative, dir)
        : parseChangedPath(spacesBase, relative, dir)
      if (event && !notePathEventIfSuppressed(file)) {
        this.emit(event)
      }
    }
  }

  private emitCanonicalThreadFiles(
    location:
      | { kind: "worktable" }
      | { kind: "space"; spaceId: string }
  ): void {
    const spacesBase = spacesDir()
    const dir =
      location.kind === "worktable"
        ? worktableThreadsDir()
        : join(spacesBase, location.spaceId, "threads")
    for (const file of listFiles(dir)) {
      const relative = file.slice(dir.length + 1)
      const event =
        location.kind === "worktable"
          ? parseWorktableThreadChangedPath(dir, relative, dir)
          : parseChangedPath(spacesBase, relative, dir)
      if (event?.type === "thread" && !notePathEventIfSuppressed(file)) {
        this.emit(event)
      }
    }
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

function listFiles(dir: string): string[] {
  const files: string[] = []
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name)
      if (entry.isDirectory()) {
        files.push(...listFiles(fullPath))
      } else {
        files.push(fullPath)
      }
    }
  } catch {
    // Directory may have been removed between the fs event and the scan.
  }
  return files
}

// The thread JSON announces the new message after its attachments are complete.
function isThreadUpload(name: string | undefined): boolean {
  return /^thr_[A-Za-z0-9_-]{12,}\.[a-f0-9]{64}\.bin$/.test(name ?? "")
}
