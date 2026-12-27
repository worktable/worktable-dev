import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { withDocPathLock } from "./doc-path-lock.ts"
import { startServer } from "./index.ts"
import { buildWidgetFile } from "./widget-authoring.ts"
import { writeManagedFixtureHtml as writeWidget } from "./fixtures/managed-content.ts"
import { withWidgetWriteLock } from "./widget-store.ts"
import { listWidgetVersions } from "./widget-version-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"

async function waitForWatcherEvent(
  event: Promise<void>,
  timeoutMessage: string
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), 2_000)
  })
  try {
    await Promise.race([event, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

describe("server lifecycle", () => {
  let appDir = ""
  let workspaceDir = ""
  let server: ReturnType<typeof startServer> | null = null

  beforeEach(() => {
    appDir = mkdtempSync(join(tmpdir(), "worktable-lifecycle-app-"))
    workspaceDir = mkdtempSync(join(tmpdir(), "worktable-lifecycle-ws-"))
    setAppDirOverride(appDir)
    setWorkspaceRootOverride(workspaceDir)
  })

  afterEach(async () => {
    await server?.stop(true)
    server = null
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    for (const dir of [workspaceDir, appDir]) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    }
  })

  it("flushes a coalesced HTML version before stop without inverting write locks", async () => {
    server = startServer(0, "127.0.0.1")
    const written = await writeWidget(
      "meta",
      buildWidgetFile({ id: "status", name: "Status" }),
      "<!doctype html><html><body>Status</body></html>"
    )
    expect(written.error).toBeNull()
    written.release?.()

    let stopping!: Promise<void>
    await withDocPathLock("meta", async () => {
      notifyWorkspaceChange({
        type: "widget",
        spaceId: "meta",
        widgetId: "status",
      })
      stopping = server!.stop(true)
      // Allow the shutdown flush to queue behind this namespace transaction.
      await new Promise<void>((resolve) => setImmediate(resolve))
      await waitForWatcherEvent(
        withWidgetWriteLock("meta", "status", async () => {}),
        "watcher took the widget lock before the document namespace lock"
      )
    })
    await stopping

    const versions = await listWidgetVersions("meta", "status", {
      checkpointsOnly: false,
    })
    expect(versions).toHaveLength(1)
    expect(versions[0]?.operation).toBe("create")
  })
})
