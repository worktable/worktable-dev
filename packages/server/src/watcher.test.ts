import { afterEach, beforeEach, describe, it, expect } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  WorkspaceWatcher,
  parseChangedPath,
  type DocumentFilesystemChangeEvent,
} from "./watcher.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { suppressPath, unsuppressPath } from "./store.ts"

function controlledWatcher(
  debounceMs: number,
  onDocumentChange?: (event: DocumentFilesystemChangeEvent) => void
): {
  watcher: WorkspaceWatcher
  notify(filename: string): void
} {
  let listener:
    | ((eventType: string, filename: string | null) => void)
    | undefined
  let nextTimer = 0
  const timers = new Map<number, () => void>()
  const watcher = new WorkspaceWatcher({
    debounceMs,
    ...(onDocumentChange ? { onDocumentChange } : {}),
    watch: (_directory, nextListener) => {
      listener = nextListener
      const handle = {
        close() {},
        on() {
          return handle
        },
      }
      return handle
    },
    schedule: (callback) => {
      nextTimer += 1
      timers.set(nextTimer, callback)
      return nextTimer as unknown as ReturnType<typeof setTimeout>
    },
    cancel: (timer) => {
      timers.delete(timer as unknown as number)
    },
  })
  return {
    watcher,
    notify(filename) {
      listener?.("rename", filename)
    },
  }
}

describe("WorkspaceWatcher", () => {
  let workspaceDir = ""

  beforeEach(() => {
    workspaceDir = mkdtempSync(join(tmpdir(), "worktable-watcher-"))
    setWorkspaceRootOverride(workspaceDir)
  })

  afterEach(() => {
    setWorkspaceRootOverride(null)
    if (existsSync(workspaceDir))
      rmSync(workspaceDir, { recursive: true, force: true })
  })
  it("routes format-neutral inventory and future source edits through one corpus seam", () => {
    for (const path of [
      "space/docs.meta.json",
      "space/docs.meta.json.tmp",
      "space/documents.meta.json",
      "space/widgets/canvas/source.md",
      "space/widgets/canvas.wtdoc/state.yaml",
    ]) {
      expect(
        parseChangedPath("/workspace/spaces", path, "/workspace/spaces")
      ).toEqual({ type: "documentCorpus", spaceId: "space" })
    }
    // A file below docs/ names itself, so its change can be kept as a version.
    expect(
      parseChangedPath(
        "/workspace/spaces",
        "space/docs/design/canvas.bin",
        "/workspace/spaces"
      )
    ).toEqual({ type: "documentCorpus", spaceId: "space", paths: ["design/canvas.bin"] })
    expect(
      parseChangedPath(
        "/workspace/spaces",
        "space/annotations/note.json",
        "/workspace/spaces"
      )
    ).toBeNull()
  })
  it("continues watching after the root threads directory is replaced", async () => {
    const watcher = new WorkspaceWatcher(5)
    watcher.start()
    const nextThread = (threadId: string) =>
      new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => {
          off()
          reject(new Error(`Timed out waiting for ${threadId}`))
        }, 2_000)
        const off = watcher.on((event) => {
          if (event.type !== "thread" || event.threadId !== threadId) return
          clearTimeout(timeout)
          off()
          resolve()
        })
      })

    const threadDir = join(workspaceDir, "threads")
    const replacement = join(workspaceDir, "replacement-threads")
    const replacedThread = "thr_replaced1234"
    mkdirSync(replacement)
    writeFileSync(join(replacement, `${replacedThread}.json`), "{}")
    const replacementObserved = nextThread(replacedThread)
    rmSync(threadDir, { recursive: true })
    renameSync(replacement, threadDir)

    try {
      await replacementObserved
      const laterThread = "thr_afterreplace"
      const laterObserved = nextThread(laterThread)
      writeFileSync(join(threadDir, `${laterThread}.json`), "{}")
      await laterObserved
      const steadyThread = "thr_steadyafterreplace"
      const steadyObserved = nextThread(steadyThread)
      writeFileSync(join(threadDir, `${steadyThread}.json`), "{}")
      await steadyObserved
    } finally {
      watcher.stop()
    }
  })
  it("ignores a nested directory renamed away before its watch is registered", () => {
    const listeners = new Map<
      string,
      (eventType: string, filename: string | null) => void
    >()
    const spaces = join(workspaceDir, "spaces")
    const stagedId = "welcome-seed-123e4567-e89b-42d3-a456-426614174000"
    const stagedRoot = join(spaces, stagedId)
    const vanishedDir = join(stagedRoot, "widgets", "welcome")
    const stableDir = join(spaces, "stable", "widgets", "dashboard")
    const watcher = new WorkspaceWatcher({
      debounceMs: 0,
      watch: (directory, listener) => {
        if (directory === vanishedDir) {
          rmSync(stagedRoot, { recursive: true, force: true })
          throw Object.assign(new Error("watch target vanished"), {
            code: "ENOENT",
          })
        }
        listeners.set(directory, listener)
        const handle = {
          close() {},
          on() {
            return handle
          },
        }
        return handle
      },
      schedule: (callback) => {
        callback()
        return 0 as unknown as ReturnType<typeof setTimeout>
      },
      cancel() {},
    })
    watcher.start()
    mkdirSync(vanishedDir, { recursive: true })
    writeFileSync(join(stagedRoot, ".worktable-internal-seed"), stagedId)

    expect(() =>
      listeners.get(spaces)?.("rename", `${stagedId}/widgets/welcome`)
    ).not.toThrow()
    expect(existsSync(stagedRoot)).toBe(false)

    mkdirSync(stableDir, { recursive: true })
    listeners.get(spaces)?.("rename", "stable/widgets/dashboard")
    expect(listeners.has(stableDir)).toBe(true)
    watcher.stop()
  })

  it("keeps an internally observed document event suppressed through debounce", () => {
    const documentEvents: DocumentFilesystemChangeEvent[] = []
    const controlled = controlledWatcher(1_000, (event) =>
      documentEvents.push(event)
    )
    controlled.watcher.start()
    const path = join(workspaceDir, "spaces", "space", "docs", "new.md")

    suppressPath(path)
    controlled.notify("space/docs/new.md")
    unsuppressPath(path)
    controlled.watcher.stop({ flushPending: true })

    expect(documentEvents).toEqual([])
  })

  it("does not let an earlier suppression hide a later external edit", () => {
    const documentEvents: DocumentFilesystemChangeEvent[] = []
    const controlled = controlledWatcher(1_000, (event) =>
      documentEvents.push(event)
    )
    controlled.watcher.start()
    const path = join(workspaceDir, "spaces", "space", "docs", "new.md")

    suppressPath(path)
    controlled.notify("space/docs/new.md")
    unsuppressPath(path)
    controlled.notify("space/docs/new.md")
    controlled.watcher.stop({ flushPending: true })

    expect(documentEvents).toEqual([
      { type: "doc", spaceId: "space", docPath: "new" },
    ])
  })
})
