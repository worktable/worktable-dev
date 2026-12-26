import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import {
  clearLocalRuntime,
  createLocalRuntimeRecord,
  getLocalRuntimePath,
  inspectLocalRuntime,
  readLocalRuntime,
  setLocalRuntimeLockWaitHookForTests,
  writeLocalRuntime,
} from "./local-host.ts"
import { healthRouter } from "./routes/health.ts"

let appDir: string
let previousProof: string | undefined

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "worktable-local-host-"))
  setAppDirOverride(appDir)
  previousProof = process.env["WORKTABLE_LOCAL_PROOF_TOKEN"]
  delete process.env["WORKTABLE_LOCAL_PROOF_TOKEN"]
})

afterEach(() => {
  setLocalRuntimeLockWaitHookForTests(null)
  setAppDirOverride(null)
  if (previousProof === undefined)
    delete process.env["WORKTABLE_LOCAL_PROOF_TOKEN"]
  else process.env["WORKTABLE_LOCAL_PROOF_TOKEN"] = previousProof
  rmSync(appDir, { recursive: true, force: true })
})

describe("local workspace authority", () => {
  it("publishes a verified runtime view without exposing its proof", async () => {
    const proofToken = "proof-token-that-is-long-enough-for-the-runtime-record"
    process.env["WORKTABLE_LOCAL_PROOF_TOKEN"] = proofToken
    const app = new Hono()
    app.route("/health", healthRouter)
    const server = Bun.serve({
      port: 0,
      fetch: app.fetch,
    })
    try {
      const runtime = createLocalRuntimeRecord({
        owner: "desktop",
        installId: "ins_test",
        workspaceId: "ws_alpha",
        workspacePath: join(appDir, "alpha"),
        host: "127.0.0.1",
        port: server.port!,
        proofToken,
      })
      writeLocalRuntime(runtime)
      expect(statSync(getLocalRuntimePath("ws_alpha")).mode & 0o777).toBe(0o600)

      const inspected = await inspectLocalRuntime("ws_alpha")
      expect(inspected).toMatchObject({
        owner: "desktop",
        pid: process.pid,
        workspaceId: "ws_alpha",
        processAlive: true,
        endpointVerified: true,
      })
      expect(inspected).not.toHaveProperty("proofToken")
      expect(inspected).not.toHaveProperty("ownerIdentity")
      expect(inspected).not.toHaveProperty("endpointState")
      expect(JSON.stringify(inspected)).not.toContain(proofToken)

      expect(
        clearLocalRuntime({ ...runtime, nonce: "not-the-runtime-nonce" })
      ).toBe(false)
      expect(existsSync(getLocalRuntimePath("ws_alpha"))).toBe(true)
      expect(clearLocalRuntime(runtime)).toBe(true)
      expect(readLocalRuntime("ws_alpha")).toBeNull()
    } finally {
      server.stop(true)
    }
  })

  it("treats a live recycled PID as a stale runtime lease", async () => {
    const runtime = createLocalRuntimeRecord({
      owner: "desktop",
      installId: "ins_recycled",
      workspaceId: "ws_recycled",
      workspacePath: join(appDir, "recycled"),
      host: "127.0.0.1",
      port: 17480,
      ownerIdentity: "not-the-current-process-start",
    })
    writeLocalRuntime(runtime)

    expect(await inspectLocalRuntime("ws_recycled")).toMatchObject({
      pid: process.pid,
      processAlive: false,
      endpointVerified: false,
    })
  })
})
