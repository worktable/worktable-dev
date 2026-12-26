import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { VERSION } from "./release-info.ts"
import {
  startUpdate,
  writeUpdateStatus, getEffectiveUpdateStatus,
} from "./update-runner.ts"

// Real temp app-dir, real marker file on disk — the state machine IS the
// contract the UI polls, so we exercise it against actual reads/writes.
let appDir: string
const originalEnv = { ...process.env }

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "wt-update-"))
  setAppDirOverride(appDir)
  delete process.env["WORKTABLE_LAUNCHER"]
  delete process.env["WORKTABLE_RELEASE_DIR"]
})

afterEach(() => {
  setAppDirOverride(null)
  rmSync(appDir, { recursive: true, force: true })
  process.env = { ...originalEnv }
})

describe("startUpdate guards", () => {
  it("does not let a STALE running marker block a fresh update forever", () => {
    const releaseDir = mkdtempSync(join(tmpdir(), "wt-rel-"))
    writeFileSync(join(releaseDir, "install.sh"), "#!/bin/sh\n")
    // A real, harmless executable so the detached spawn succeeds and exits 0.
    const launcher = join(releaseDir, "worktable")
    writeFileSync(launcher, "#!/bin/sh\nexit 0\n", { mode: 0o755 })
    process.env["WORKTABLE_RELEASE_DIR"] = releaseDir
    process.env["WORKTABLE_LAUNCHER"] = launcher
    try {
      // Started 30 minutes ago — well past the staleness window.
      const stale = new Date(Date.now() - 30 * 60_000).toISOString()
      writeUpdateStatus({
        state: "running",
        from: VERSION,
        to: "latest",
        startedAt: stale,
      })
      const result = startUpdate({ version: "9.9.9" })
      expect(result.started).toBe(true)
      expect(result.status.state).toBe("running")
    } finally {
      rmSync(releaseDir, { recursive: true, force: true })
    }
  })
})

describe("getEffectiveUpdateStatus", () => {
  it("keeps a slow-but-ALIVE worker in flight no matter the elapsed time", () => {
    // Our own PID is alive; a 30-min-old start must NOT time it out (a slow
    // download), which also keeps startUpdate refusing a second installer.
    const stale = new Date(Date.now() - 30 * 60_000).toISOString()
    writeUpdateStatus({
      state: "running",
      from: VERSION,
      to: "latest",
      startedAt: stale,
      pid: process.pid,
    })
    expect(getEffectiveUpdateStatus().state).toBe("running")
  })
})
