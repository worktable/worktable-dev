import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import {
  LOCAL_PROOF_HEADER,
  clearLocalRuntime,
  createLocalRuntimeRecord,
  getLegacyLocalRuntimePath,
  getLocalRuntimePath,
  inspectLocalRuntime,
  localHostsSharePortSpace,
  localHttpOrigin,
  mirrorLocalRuntimeToLegacy,
  readLocalRuntime,
  readLocalRuntimes,
  rememberLocalWorkspace,
  setLocalRuntimeLockWaitHookForTests,
  UnsupportedLocalRuntimeSchemaError,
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
  it("distinguishes a newer runtime schema from corrupt state", async () => {
    mkdirSync(dirname(getLocalRuntimePath("ws_newer")), { recursive: true })
    writeFileSync(
      getLocalRuntimePath("ws_newer"),
      JSON.stringify({ schemaVersion: 2, owner: "desktop" }) + "\n"
    )
    expect(() => readLocalRuntime("ws_newer")).toThrow(
      UnsupportedLocalRuntimeSchemaError
    )
    expect(readLocalRuntimes().errors).toMatchObject([
      {
        workspaceId: "ws_newer",
        error: expect.any(UnsupportedLocalRuntimeSchemaError),
      },
    ])
    await expect(inspectLocalRuntime("ws_newer")).rejects.toBeInstanceOf(
      UnsupportedLocalRuntimeSchemaError
    )
  })

  it("treats wildcard and loopback aliases as one reserved local port space", () => {
    expect(localHostsSharePortSpace("127.0.0.1", "localhost")).toBe(true)
    expect(localHostsSharePortSpace("::1", "0.0.0.0")).toBe(true)
    expect(localHostsSharePortSpace("192.168.1.20", "0.0.0.0")).toBe(true)
    expect(localHostsSharePortSpace("192.168.1.20", "192.168.1.21")).toBe(false)
    rememberLocalWorkspace({
      workspaceId: "ws_alpha",
      name: "Alpha",
      path: join(appDir, "alpha"),
      host: "127.0.0.1",
      port: 17480,
    })
    expect(() =>
      rememberLocalWorkspace({
        workspaceId: "ws_beta",
        name: "Beta",
        path: join(appDir, "beta"),
        host: "0.0.0.0",
        port: 17480,
      })
    ).toThrow("belongs to Alpha")
  })

  it("formats IPv6 runtime probes as valid bracketed HTTP origins", () => {
    expect(localHttpOrigin("::1", 17480)).toBe("http://[::1]:17480")
    expect(localHttpOrigin("[::1]", 17480)).toBe("http://[::1]:17480")
    expect(localHttpOrigin("::", 17480)).toBe("http://127.0.0.1:17480")
  })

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

  it("keeps the configured host visible to older releases in the single-host lease", () => {
    const lease = (workspaceId: string, port: number) =>
      createLocalRuntimeRecord({
        owner: "desktop",
        installId: "ins_hosts",
        workspaceId,
        workspacePath: join(appDir, workspaceId),
        host: "127.0.0.1",
        port,
      })
    const configured = lease("ws_configured", 17491)
    writeLocalRuntime(configured, { legacy: true })
    const legacyFile = () =>
      JSON.parse(readFileSync(getLegacyLocalRuntimePath(), "utf8")) as {
        nonce: string
      }
    expect(legacyFile().nonce).toBe(configured.nonce)
    // Listed once, though both files hold it.
    expect(readLocalRuntimes().runtimes).toHaveLength(1)

    // Another live host keeps the single-host lease it holds.
    const other = { ...lease("ws_other", 17492), pid: process.ppid }
    delete (other as { ownerIdentity?: string }).ownerIdentity
    writeFileSync(getLegacyLocalRuntimePath(), JSON.stringify(other))
    writeLocalRuntime(lease("ws_second", 17493), { legacy: true })
    expect(legacyFile().nonce).toBe(other.nonce)

    // A live host's mirror of its own lease is handed over when another
    // Worktable becomes the configured one.
    const mirror = { ...lease("ws_previous", 17494), pid: process.ppid }
    delete (mirror as { ownerIdentity?: string }).ownerIdentity
    writeLocalRuntime(mirror)
    writeFileSync(getLegacyLocalRuntimePath(), JSON.stringify(mirror))
    const next = lease("ws_next", 17495)
    writeLocalRuntime(next)
    expect(mirrorLocalRuntimeToLegacy("ws_next")).toBe(true)
    expect(legacyFile().nonce).toBe(next.nonce)
    // An older release's live host keeps it.
    writeFileSync(getLegacyLocalRuntimePath(), JSON.stringify(other))
    expect(mirrorLocalRuntimeToLegacy("ws_next")).toBe(false)
    expect(legacyFile().nonce).toBe(other.nonce)

    // Exiting clears this host's own copy and nothing else.
    writeFileSync(getLegacyLocalRuntimePath(), JSON.stringify(configured))
    expect(clearLocalRuntime(configured)).toBe(true)
    expect(existsSync(getLegacyLocalRuntimePath())).toBe(false)
    expect(readLocalRuntime("ws_configured")).toBeNull()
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

  it("does not clear a replacement lease published while the old owner exits", async () => {
    const runtime = createLocalRuntimeRecord({
      owner: "cli",
      installId: "ins_old",
      workspaceId: "ws_old",
      workspacePath: join(appDir, "old"),
      host: "127.0.0.1",
      port: 17480,
    })
    writeLocalRuntime(runtime)

    // Hold the same filesystem lock a replacement publisher uses, replace the
    // lease in a child process, then release it. clearLocalRuntime must wait and
    // re-check under the lock rather than unlinking the replacement it never read.
    const lockPath = join(appDir, "local-runtime", "ws_old.lock")
    const waiterPath = join(appDir, "local-runtime-waiter-ready")
    mkdirSync(lockPath, { mode: 0o700 })
    setLocalRuntimeLockWaitHookForTests(() => {
      writeFileSync(waiterPath, "ready")
    })
    const replacement = { ...runtime, nonce: "replacement-runtime-nonce" }
    const publisher = Bun.spawn(
      [
        process.execPath,
        "-e",
        `
          const fs = require("node:fs");
          while (!fs.existsSync(process.env.WAITER_PATH)) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
          }
          const replacement = JSON.parse(process.env.REPLACEMENT_RUNTIME);
          replacement.pid = process.pid;
          delete replacement.ownerIdentity;
          const temporary = process.env.RUNTIME_PATH + ".replacement.tmp";
          fs.writeFileSync(temporary, JSON.stringify(replacement) + "\\n", { mode: 0o600 });
          fs.renameSync(temporary, process.env.RUNTIME_PATH);
          fs.rmSync(process.env.RUNTIME_LOCK_PATH, { recursive: true, force: true });
        `,
      ],
      {
        env: {
          ...process.env,
          REPLACEMENT_RUNTIME: JSON.stringify(replacement),
          RUNTIME_PATH: getLocalRuntimePath("ws_old"),
          RUNTIME_LOCK_PATH: lockPath,
          WAITER_PATH: waiterPath,
        },
        stdout: "pipe",
        stderr: "pipe",
      }
    )

    expect(clearLocalRuntime(runtime)).toBe(false)
    const [exitCode, stderr] = await Promise.all([
      publisher.exited,
      new Response(publisher.stderr).text(),
    ])
    expect(exitCode, stderr).toBe(0)
    expect(readLocalRuntime("ws_old")).toMatchObject({
      nonce: "replacement-runtime-nonce",
      workspaceId: "ws_old",
    })
  })

  it("returns proof only for the exact request credential", async () => {
    const proofToken = "another-proof-token-that-is-safely-long-enough"
    process.env["WORKTABLE_LOCAL_PROOF_TOKEN"] = proofToken
    const absent = await healthRouter.request("/")
    const wrong = await healthRouter.request("/", {
      headers: { [LOCAL_PROOF_HEADER]: `${proofToken}-wrong` },
    })
    const exact = await healthRouter.request("/", {
      headers: { [LOCAL_PROOF_HEADER]: proofToken },
    })
    expect(absent.headers.get(LOCAL_PROOF_HEADER)).toBeNull()
    expect(wrong.headers.get(LOCAL_PROOF_HEADER)).toBeNull()
    expect(exact.headers.get(LOCAL_PROOF_HEADER)).toBe("verified")
    expect(await exact.text()).not.toContain(proofToken)
  })
})
