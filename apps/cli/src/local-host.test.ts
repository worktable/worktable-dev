import { cliCommand } from "./cli-under-test.ts"
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setDefaultTimeout,
} from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { LOCAL_PROOF_HEADER } from "@worktable/server/runtime"
import { cliTestEnvironment, createCliTestWorker } from "./cli-test-harness.ts"

const cliEntry = resolve(dirname(fileURLToPath(import.meta.url)), "index.ts")
const workerHome = mkdtempSync(join(tmpdir(), "worktable-local-host-worker-"))
const cliTestWorker = createCliTestWorker(workerHome)
let root: string
let appDir: string
let environment: Record<string, string>

setDefaultTimeout(30_000)
const LOCAL_TEST_READINESS_TIMEOUT_MS = 12_000

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "worktable-local-authority-cli-"))
  appDir = join(root, "app")
  environment = cliTestEnvironment(join(root, "home"), {
    PATH: process.env["PATH"] ?? "/usr/bin:/bin",
    WORKTABLE_APP_DIR: appDir,
    WORKTABLE_SERVICE_BACKEND: "unsupported",
    WORKTABLE_NO_UPDATE_CHECK: "1",
  })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

afterAll(async () => {
  await cliTestWorker.close()
  rmSync(workerHome, { recursive: true, force: true })
})

async function runCli(args: string[]): Promise<{
  exitCode: number
  stdout: string
  stderr: string
}> {
  if (environment.WORKTABLE_SERVICE_BACKEND === "process") {
    return runCliSubprocess(args)
  }
  return cliTestWorker.runAsync(args, environment)
}

async function runCliSubprocess(args: string[]): Promise<{
  exitCode: number
  stdout: string
  stderr: string
}> {
  const child = Bun.spawn([...cliCommand(cliEntry), ...args], {
    env: environment,
    stdout: "pipe",
    stderr: "pipe",
  })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { exitCode, stdout, stderr }
}

async function prepare(path: string): Promise<void> {
  const result = await runCli([
    "workspace",
    "prepare",
    path,
    "--intent",
    "create",
    "--json",
  ])
  expect(result.exitCode).toBe(0)
}

async function freePort(): Promise<number> {
  const server = Bun.serve({ port: 0, fetch: () => new Response("ok") })
  const port = server.port!
  server.stop(true)
  return port
}

/** Leases the CLI published, one file per Worktable. */
function publishedLeasePaths(): string[] {
  const directory = join(appDir, "local-runtime")
  if (!existsSync(directory)) return []
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json") && !name.includes(".corrupt-"))
    .map((name) => join(directory, name))
}

async function waitForPublishedLease(): Promise<string> {
  const deadline = Date.now() + LOCAL_TEST_READINESS_TIMEOUT_MS
  while (Date.now() < deadline) {
    const [path] = publishedLeasePaths()
    if (path) return path
    // test-policy: external-readiness-backoff
    await Bun.sleep(50)
  }
  throw new Error("timed out waiting for a published runtime lease")
}

async function waitForFileRemoval(path: string): Promise<void> {
  const deadline = Date.now() + LOCAL_TEST_READINESS_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (!existsSync(path)) return
    // test-policy: external-readiness-backoff
    await Bun.sleep(50)
  }
  throw new Error(`timed out waiting for ${path} to be removed`)
}

async function waitForWorktableHealth(
  port: number,
  proofToken?: string
): Promise<void> {
  const deadline = Date.now() + LOCAL_TEST_READINESS_TIMEOUT_MS
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, {
        ...(proofToken
          ? { headers: { [LOCAL_PROOF_HEADER]: proofToken } }
          : {}),
      })
      if (response.ok) {
        const health = (await response.json()) as { service?: unknown }
        if (
          health.service === "worktable" &&
          (!proofToken ||
            response.headers.get(LOCAL_PROOF_HEADER) === "verified")
        ) {
          return
        }
      }
    } catch {
      // The foreground host may still be binding its endpoint.
    }
    // test-policy: external-readiness-backoff
    await Bun.sleep(50)
  }
  throw new Error(`timed out waiting for Worktable health on port ${port}`)
}

describe("local-authority state model and command integration", () => {
  it("keeps stable distinct endpoints and emits secret-free JSON", async () => {
    const first = join(root, "first")
    const second = join(root, "second")
    await prepare(first)
    await prepare(second)
    const firstPort = await freePort()

    const activatedFirst = await runCli([
      "local-host",
      "activate",
      first,
      "--port",
      String(firstPort),
      "--json",
    ])
    expect(activatedFirst.exitCode).toBe(0)
    const firstResult = JSON.parse(activatedFirst.stdout)
    expect(firstResult).toMatchObject({
      schemaVersion: 1,
      ok: true,
      action: "start-owned",
      port: firstPort,
    })

    const configPath = join(appDir, "config.json")
    const configuredFirst = readFileSync(configPath, "utf8")
    const activatedSecond = await runCli([
      "local-host",
      "activate",
      second,
      "--json",
    ])
    expect(activatedSecond.exitCode).toBe(0)
    const secondResult = JSON.parse(activatedSecond.stdout)
    expect(secondResult).toMatchObject({ action: "start-owned" })
    expect(secondResult.port).not.toBe(firstPort)
    // Another Worktable gets its own endpoint; the configured one stays.
    expect(readFileSync(configPath, "utf8")).toBe(configuredFirst)

    // Worktable Link is on for the second Worktable: Desktop keeps its host
    // running while the window shows another one.
    const controlSecret = "c".repeat(64)
    mkdirSync(join(appDir, "linked"), { recursive: true })
    writeFileSync(
      join(
        appDir,
        "linked",
        `${createHash("sha256").update(second).digest("hex").slice(0, 16)}.json`
      ),
      JSON.stringify({ disabled: false, controlSecret })
    )

    const inspection = await runCli(["local-host", "inspect", "--json"])
    expect(inspection.exitCode).toBe(0)
    expect(inspection.stdout.trim().split("\n")).toHaveLength(1)
    const inspected = JSON.parse(inspection.stdout)
    expect(inspected.workspaces).toHaveLength(2)
    expect(
      Object.fromEntries(
        inspected.workspaces.map(
          (entry: { path: string; linked: boolean }) => [
            entry.path,
            entry.linked,
          ]
        )
      )
    ).toEqual({ [first]: false, [second]: true })
    expect(inspection.stdout).not.toContain(controlSecret)

    // An unreadable link record is unknown, never "off".
    writeFileSync(
      join(
        appDir,
        "linked",
        `${createHash("sha256").update(first).digest("hex").slice(0, 16)}.json`
      ),
      "{ not json"
    )
    const unknown = JSON.parse(
      (await runCli(["local-host", "inspect", "--json"])).stdout
    )
    expect(
      unknown.workspaces.find((entry: { path: string }) => entry.path === first)
        .linked
    ).toBeNull()
    expect(inspected.activeWorkspace.path).toBe(first)
    expect(inspected.runtime).toBeNull()
    expect(inspected.runtimes).toEqual([])
    expect(inspection.stdout).not.toContain(controlSecret)

    // When the person chooses to switch agents, Desktop makes it configured.
    const madeConfigured = await runCli([
      "local-host",
      "activate",
      second,
      "--make-configured",
      "--json",
    ])
    expect(madeConfigured.exitCode).toBe(0)
    expect(JSON.parse(madeConfigured.stdout)).toMatchObject({
      port: secondResult.port,
    })
    expect(JSON.parse(readFileSync(configPath, "utf8"))).toMatchObject({
      workspace: second,
      service: { port: secondResult.port },
    })
    expect(inspection.stdout).not.toContain("proofToken")
    expect(inspection.stdout).not.toContain("WORKTABLE_LOCAL_PROOF_TOKEN")
  })

  it("repairs dead and corrupt runtime leases without touching workspace state", async () => {
    const workspace = join(root, "workspace")
    await prepare(workspace)
    expect(
      (await runCli(["local-host", "activate", workspace, "--json"])).exitCode
    ).toBe(0)
    const configPath = join(appDir, "config.json")
    const registryPath = join(appDir, "local-workspaces.json")
    const runtimePath = join(appDir, "local-runtime.json")
    const beforeConfig = readFileSync(configPath, "utf8")
    const beforeRegistry = readFileSync(registryPath, "utf8")
    const manifest = JSON.parse(
      readFileSync(join(workspace, "worktable.workspace.json"), "utf8")
    )
    const config = JSON.parse(beforeConfig)
    writeFileSync(
      runtimePath,
      JSON.stringify({
        schemaVersion: 1,
        owner: "desktop",
        pid: 2_147_483_647,
        installId: "test-install",
        workspaceId: manifest.id,
        workspacePath: workspace,
        host: config.service.host,
        port: config.service.port,
        nonce: "stale-runtime-nonce",
        proofToken: "stale-runtime-proof-token-that-is-long-enough",
        startedAt: new Date().toISOString(),
      }) + "\n"
    )
    const cleared = await runCli(["local-host", "recover", "--json"])
    expect(cleared.exitCode).toBe(0)
    expect(JSON.parse(cleared.stdout)).toMatchObject({
      ok: true,
      action: "repaired",
      runtimeRepair: "cleared-stale-runtime",
    })
    expect(existsSync(runtimePath)).toBe(false)

    writeFileSync(runtimePath, "{not-json\n")
    const inspection = await runCli(["local-host", "inspect", "--json"])
    expect(inspection.exitCode).toBe(0)
    const inspected = JSON.parse(inspection.stdout)
    expect(inspected).toMatchObject({
      ok: true,
      runtime: null,
    })
    expect(typeof inspected.runtimeError).toBe("string")
    expect(inspected.runtimeErrorCode).toBeNull()
    const quarantined = await runCli(["local-host", "recover", "--json"])
    expect(quarantined.exitCode).toBe(0)
    expect(JSON.parse(quarantined.stdout)).toMatchObject({
      ok: true,
      action: "repaired",
      runtimeRepair: "quarantined-corrupt-runtime",
    })
    expect(existsSync(runtimePath)).toBe(false)
    expect(
      readdirSync(appDir).some((name) =>
        name.startsWith("local-runtime.corrupt-")
      )
    ).toBe(true)
    expect(readFileSync(configPath, "utf8")).toBe(beforeConfig)
    expect(readFileSync(registryPath, "utf8")).toBe(beforeRegistry)

    writeFileSync(registryPath, "{not-json\n")
    const registryInspection = await runCli(["local-host", "inspect", "--json"])
    expect(registryInspection.exitCode).toBe(0)
    const inspectedRegistry = JSON.parse(registryInspection.stdout)
    expect(inspectedRegistry).toMatchObject({
      ok: true,
      activeWorkspace: null,
      workspaces: [],
    })
    expect(typeof inspectedRegistry.registryError).toBe("string")
    expect(inspectedRegistry.registryErrorCode).toBeNull()
    const rebuilt = await runCli(["local-host", "recover", "--json"])
    expect(rebuilt.exitCode).toBe(0)
    expect(JSON.parse(rebuilt.stdout)).toMatchObject({
      ok: true,
      action: "repaired",
      registryRepair: "rebuilt-corrupt-registry",
    })
    const repairedRegistry = JSON.parse(readFileSync(registryPath, "utf8"))
    expect(repairedRegistry.activeWorkspaceId).toBe(manifest.id)
    expect(repairedRegistry.workspaces).toHaveLength(1)
    expect(repairedRegistry.workspaces[0]).toMatchObject({
      workspaceId: manifest.id,
      path: workspace,
      port: config.service.port,
    })
    expect(
      readdirSync(appDir).some((name) =>
        name.startsWith("local-workspaces.corrupt-")
      )
    ).toBe(true)
    expect(readFileSync(configPath, "utf8")).toBe(beforeConfig)
  })

  it("leaves a newer workspace registry untouched during recovery", async () => {
    const workspace = join(root, "newer-registry")
    await prepare(workspace)
    expect(
      (await runCli(["local-host", "activate", workspace, "--json"])).exitCode
    ).toBe(0)
    const registryPath = join(appDir, "local-workspaces.json")
    const newerRegistry =
      JSON.stringify(
        {
          schemaVersion: 2,
          activeWorkspaceId: "ws_future",
          workspaces: [{ future: "preserve-me" }],
        },
        null,
        2
      ) + "\n"
    writeFileSync(registryPath, newerRegistry)

    const inspection = await runCli(["local-host", "inspect", "--json"])
    expect(inspection.exitCode).toBe(0)
    expect(JSON.parse(inspection.stdout)).toMatchObject({
      registryErrorCode: "LOCAL_REGISTRY_SCHEMA_UNSUPPORTED",
    })

    const recovered = await runCli(["local-host", "recover", "--json"])
    expect(recovered.exitCode).toBe(1)
    expect(recovered.stdout).toContain("Upgrade Worktable")
    expect(readFileSync(registryPath, "utf8")).toBe(newerRegistry)
    expect(
      readdirSync(appDir).some((name) =>
        name.startsWith("local-workspaces.corrupt-")
      )
    ).toBe(false)
  })

  it("serializes transitions and recovers a dead owner's lock", async () => {
    const workspace = join(root, "locked")
    await prepare(workspace)
    const lockPath = join(appDir, "local-authority.lock")
    mkdirSync(appDir, { recursive: true })
    writeFileSync(
      lockPath,
      JSON.stringify({ schemaVersion: 1, pid: process.pid, nonce: "live" })
    )

    const refused = await runCli([
      "launch",
      "--background",
      "--no-browser",
      "--workspace",
      workspace,
    ])
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain("transition is already running")
    expect(existsSync(lockPath)).toBe(true)

    writeFileSync(
      lockPath,
      JSON.stringify({ schemaVersion: 1, pid: 2_147_483_647, nonce: "dead" })
    )
    const recovered = await runCli([
      "local-host",
      "activate",
      workspace,
      "--json",
    ])
    expect(recovered.exitCode).toBe(0)
    expect(JSON.parse(recovered.stdout)).toMatchObject({
      ok: true,
      action: "start-owned",
    })
    expect(existsSync(lockPath)).toBe(false)
  })

  it("recovers a stale authority lock after its PID is reused", async () => {
    const workspace = join(root, "recycled-lock")
    await prepare(workspace)
    const lockPath = join(appDir, "local-authority.lock")
    mkdirSync(appDir, { recursive: true })
    writeFileSync(
      lockPath,
      JSON.stringify({
        schemaVersion: 2,
        pid: process.pid,
        nonce: "stale-recycled-process-lock",
        ownerIdentity: "not-the-current-process-start",
      })
    )

    const recovered = await runCli([
      "local-host",
      "activate",
      workspace,
      "--json",
    ])
    expect(recovered.exitCode).toBe(0)
    expect(JSON.parse(recovered.stdout)).toMatchObject({
      ok: true,
      action: "start-owned",
    })
    expect(existsSync(lockPath)).toBe(false)
  })

  it("rolls back an interrupted activation journal", async () => {
    const first = join(root, "first")
    const second = join(root, "second")
    await prepare(first)
    await prepare(second)
    expect(
      (await runCli(["local-host", "activate", first, "--json"])).exitCode
    ).toBe(0)
    const configPath = join(appDir, "config.json")
    const registryPath = join(appDir, "local-workspaces.json")
    const beforeConfig = JSON.parse(readFileSync(configPath, "utf8"))
    const beforeRegistry = JSON.parse(readFileSync(registryPath, "utf8"))

    expect(
      (await runCli(["local-host", "activate", second, "--json"])).exitCode
    ).toBe(0)
    writeFileSync(
      join(appDir, "local-activation.json"),
      JSON.stringify({
        schemaVersion: 1,
        operationId: "test-interruption",
        startedAt: new Date().toISOString(),
        targetWorkspace: second,
        configExisted: true,
        registryExisted: true,
        beforeConfig,
        beforeRegistry,
        serviceInstalled: false,
        serviceWasRunning: false,
      })
    )

    const recovered = await runCli(["local-host", "recover", "--json"])
    expect(recovered.exitCode).toBe(0)
    expect(JSON.parse(recovered.stdout)).toMatchObject({
      ok: true,
      action: "rolled-back",
      workspace: first,
    })
    expect(JSON.parse(readFileSync(configPath, "utf8")).workspace).toBe(first)
    expect(
      JSON.parse(readFileSync(registryPath, "utf8")).activeWorkspaceId
    ).toBe(beforeRegistry.activeWorkspaceId)
    expect(existsSync(join(appDir, "local-activation.json"))).toBe(false)
  })

  it("runs one host per Worktable and refuses a second host for the same Worktable or port", async () => {
    const first = join(root, "first")
    const second = join(root, "second")
    await prepare(first)
    await prepare(second)
    const firstPort = await freePort()
    const secondPort = firstPort === 65_535 ? firstPort - 1 : firstPort + 1
    const launch = (args: string[], owner: string) =>
      Bun.spawn(
        [
          ...cliCommand(cliEntry),
          "launch",
          "--foreground",
          "--no-browser",
          ...args,
        ],
        {
          env: { ...environment, WORKTABLE_LOCAL_OWNER: owner },
          stdout: "pipe",
          stderr: "pipe",
        }
      )
    const firstHost = launch(
      ["--workspace", first, "--port", String(firstPort)],
      "cli"
    )
    let secondHost: ReturnType<typeof Bun.spawn> | null = null
    try {
      await waitForPublishedLease()
      await waitForWorktableHealth(firstPort)
      const configPath = join(appDir, "config.json")
      const beforeConfig = readFileSync(configPath, "utf8")

      const sameWorktable = await runCli([
        "launch",
        "--foreground",
        "--no-browser",
        "--workspace",
        first,
        "--port",
        String(secondPort),
      ])
      expect(sameWorktable.exitCode).toBe(1)
      expect(sameWorktable.stderr).toContain("already owns")
      expect(readFileSync(configPath, "utf8")).toBe(beforeConfig)

      const refusedPostureChange = await runCli([
        "launch",
        "--reachable",
        "--owner-password",
        "isolated-test-password",
        "--no-browser",
      ])
      expect(refusedPostureChange.exitCode).toBe(1)
      expect(refusedPostureChange.stderr).toContain("already owns")
      expect(readFileSync(configPath, "utf8")).toBe(beforeConfig)

      const samePort = await runCli([
        "launch",
        "--foreground",
        "--no-browser",
        "--keep-configured-workspace",
        "--workspace",
        second,
        "--port",
        String(firstPort),
      ])
      expect(samePort.exitCode).toBe(1)
      expect(samePort.stderr).toContain(`127.0.0.1:${firstPort} belongs to`)
      expect(readFileSync(configPath, "utf8")).toBe(beforeConfig)

      // Another Worktable runs beside it, as Desktop keeps a linked
      // Worktable online, without changing the configured one.
      // Desktop is modelled by a parent shell that waits on its host.
      secondHost = Bun.spawn(
        [
          "sh",
          "-c",
          'workspace=$1 port=$2; shift 2; "$@" launch --foreground --no-browser --keep-configured-workspace --workspace "$workspace" --port "$port" & wait',
          "sh",
          second,
          String(secondPort),
          ...cliCommand(cliEntry),
        ],
        {
          env: { ...environment, WORKTABLE_LOCAL_OWNER: "desktop" },
          stdout: "pipe",
          stderr: "pipe",
        }
      )
      await waitForWorktableHealth(secondPort)
      const inspection = await runCli(["local-host", "inspect", "--json"])
      expect(inspection.exitCode).toBe(0)
      const inspected = JSON.parse(inspection.stdout)
      expect(inspected.runtime).toMatchObject({
        workspacePath: first,
        endpointVerified: true,
      })
      expect(
        inspected.runtimes.map(
          (runtime: { workspacePath: string; endpointVerified: boolean }) => [
            runtime.workspacePath,
            runtime.endpointVerified,
          ]
        )
      ).toEqual(
        expect.arrayContaining([
          [first, true],
          [second, true],
        ])
      )
      expect(readFileSync(configPath, "utf8")).toBe(beforeConfig)
      expect(
        JSON.parse(
          readFileSync(join(appDir, "local-workspaces.json"), "utf8")
        ).workspaces.map((entry: { path: string }) => entry.path)
      ).toEqual(expect.arrayContaining([first, second]))
      // Older releases read only the single-host lease: it names the
      // configured Worktable's host.
      expect(
        JSON.parse(readFileSync(join(appDir, "local-runtime.json"), "utf8"))
      ).toMatchObject({ workspacePath: first, port: firstPort })

      // When the person switches agents to the second Worktable, its running
      // host takes over the single-host lease, and the first host's exit
      // leaves that copy alone.
      expect(
        (
          await runCli([
            "local-host",
            "activate",
            second,
            "--make-configured",
            "--json",
          ])
        ).exitCode
      ).toBe(0)
      const legacyLease = () =>
        JSON.parse(readFileSync(join(appDir, "local-runtime.json"), "utf8"))
      expect(legacyLease()).toMatchObject({
        workspacePath: second,
        port: secondPort,
      })
      firstHost.kill("SIGTERM")
      await firstHost.exited
      expect(legacyLease()).toMatchObject({ workspacePath: second })

      // When Desktop goes away without stopping its host, the host stops and
      // removes its own leases.
      const secondLease = publishedLeasePaths().find((path) =>
        readFileSync(path, "utf8").includes(second)
      )!
      secondHost.kill("SIGKILL")
      await secondHost.exited
      await waitForFileRemoval(secondLease)
      await waitForFileRemoval(join(appDir, "local-runtime.json"))
    } finally {
      firstHost.kill("SIGTERM")
      secondHost?.kill("SIGKILL")
      await Promise.all([firstHost.exited, secondHost?.exited])
    }
    expect(publishedLeasePaths()).toEqual([])
    expect(existsSync(join(appDir, "local-runtime.json"))).toBe(false)
  })
})
