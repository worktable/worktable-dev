import { afterEach, beforeEach, describe, it, expect } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  WorkspaceWatcher,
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
})
