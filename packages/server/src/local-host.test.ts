import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync, writeFileSync,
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
  writeLocalRuntime, readLocalRuntimes, getLegacyLocalRuntimePath,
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

  it("keeps one lease per Worktable and still reads an older release's lease", () => {
    const lease = (workspaceId: string, port: number) =>
      createLocalRuntimeRecord({
        owner: "desktop",
        installId: "ins_hosts",
        workspaceId,
        workspacePath: join(appDir, workspaceId),
        host: "127.0.0.1",
        port,
      })
    const alpha = lease("ws_alpha", 17481)
    const beta = lease("ws_beta", 17482)
    writeLocalRuntime(alpha)
    writeLocalRuntime(beta)
    expect(
      readLocalRuntimes().runtimes.map((runtime) => runtime.workspaceId)
    ).toEqual(["ws_alpha", "ws_beta"])
    expect(clearLocalRuntime(alpha)).toBe(true)
    expect(readLocalRuntime("ws_alpha")).toBeNull()
    expect(readLocalRuntime("ws_beta")).toMatchObject({ nonce: beta.nonce })

    // A release that ran one host at a time wrote a single lease. It still
    // counts for its own Worktable, and only for it.
    const older = { ...lease("ws_gamma", 17483), pid: process.ppid }
    delete (older as { ownerIdentity?: string }).ownerIdentity
    writeFileSync(getLegacyLocalRuntimePath(), JSON.stringify(older))
    expect(readLocalRuntime("ws_gamma")).toMatchObject({ nonce: older.nonce })
    expect(readLocalRuntime("ws_alpha")).toBeNull()
    expect(
      readLocalRuntimes().runtimes.map((runtime) => runtime.workspaceId)
    ).toEqual(["ws_beta", "ws_gamma"])

    // A stale new lease does not hide that live older lease.
    writeLocalRuntime({
      ...lease("ws_gamma", 17483),
      ownerIdentity: "not-the-current-process-start",
    })
    expect(readLocalRuntime("ws_gamma")).toMatchObject({ nonce: older.nonce })
    expect(
      readLocalRuntimes().runtimes.filter(
        (runtime) => runtime.workspaceId === "ws_gamma"
      )
    ).toMatchObject([{ nonce: older.nonce }])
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
