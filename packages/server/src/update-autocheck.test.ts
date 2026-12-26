import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { backgroundUpdateCheck } from "./update-check.ts"
import {
  invalidateServerSettingsCache,
  updateServerSettings,
} from "./settings-store.ts"

// A real local counting release host — the same override contract install.sh
// and the version route honor. We assert on fetch COUNT to prove the background
// gate short-circuits before any network call.
let appDir: string
const originalEnv = { ...process.env }
let hits: number
let host: ReturnType<typeof Bun.serve>

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "wt-autocheck-app-"))
  setAppDirOverride(appDir)
  invalidateServerSettingsCache()
  hits = 0
  host = Bun.serve({
    port: 0,
    fetch: () => {
      hits += 1
      return Response.json({
        schema: 1,
        channels: { stable: { version: "9.9.9", held: false } },
      })
    },
  })
  // Installed-build gate: without WORKTABLE_VERSION no surface phones home.
  process.env["WORKTABLE_VERSION"] = "0.0.1"
  process.env["WORKTABLE_RELEASE_BASE_URL"] = `http://127.0.0.1:${host.port}`
  delete process.env["WORKTABLE_NO_UPDATE_CHECK"]
})

afterEach(() => {
  host.stop(true)
  setAppDirOverride(null)
  invalidateServerSettingsCache()
  rmSync(appDir, { recursive: true, force: true })
  process.env = { ...originalEnv }
})

describe("background update check honors settings.updates.autoCheck", () => {
  it("makes zero release-host fetches when autoCheck is false", async () => {
    await updateServerSettings({ updates: { autoCheck: false } })
    await backgroundUpdateCheck()
    expect(hits).toBe(0)
  })

  it("fetches on the background path when autoCheck is true (default)", async () => {
    await backgroundUpdateCheck()
    expect(hits).toBe(1)
  })
})
