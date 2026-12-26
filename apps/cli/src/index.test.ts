import { cliCommand, cliShellCommand } from "./cli-under-test.ts"
import { afterAll, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { preprocessArgv, stdioForwardEndpoint } from "./index.ts"
import { cliTestEnvironment, createCliTestWorker } from "./cli-test-harness.ts"

// A throwaway HOME for every CLI subprocess so a command that installs a service
// can NEVER write the real user's ~/.config/systemd/user/worktable.service. Bun's
// os.homedir() reads the subprocess's initial environment, so passing HOME here does
// isolate it (unlike an in-process runtime change). Individual tests can still
// override HOME via the env arg.
const ISOLATED_HOME = mkdtempSync(join(tmpdir(), "wt-cli-home-"))
const CLI_TEST_WORKER = createCliTestWorker(ISOLATED_HOME)

afterAll(async () => {
  await CLI_TEST_WORKER.close()
  rmSync(ISOLATED_HOME, { recursive: true, force: true })
})

type CliResult = { stdout: string; stderr: string; exitCode: number }

interface ServiceRuntimeProof {
  owner?: unknown
  workspacePath?: unknown
  host?: unknown
  port?: unknown
  proofToken?: unknown
}

function cliSubprocessEnv(
  overrides: Record<string, string>
): Record<string, string> {
  return cliTestEnvironment(ISOLATED_HOME, overrides)
}

function expectCliSuccess(result: CliResult, context: string): void {
  if (result.exitCode === 0) return
  throw new Error(
    `${context} exited ${result.exitCode}\nstdout:\n${result.stdout || "(empty)"}\nstderr:\n${result.stderr || "(empty)"}`
  )
}

// Fresh setup/launch subprocesses must not probe the product's real default
// port. A developer commonly has Worktable running on 7480 while testing; that
// host is unrelated to the isolated HOME/workspace/app directories and must not
// make the test process reject setup as a foreign local authority.
function isolateFreshCliPort(
  args: string[],
  env: Record<string, string>
): string[] {
  if (
    (args[0] !== "setup" && args[0] !== "launch") ||
    args.includes("--port") ||
    !env.WORKTABLE_APP_DIR ||
    existsSync(join(env.WORKTABLE_APP_DIR, "config.json"))
  ) {
    return args
  }

  const reservation = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: () => new Response("temporary CLI test port reservation"),
  })
  const port = reservation.port
  reservation.stop(true)
  if (port === undefined) throw new Error("Could not allocate a CLI test port")
  return [...args, "--port", String(port)]
}

// Run the real CLI as a subprocess against an isolated workspace/app dir.
function runCli(args: string[], env: Record<string, string> = {}): CliResult {
  if (requiresFreshCliRuntime(args, env)) return runCliSubprocess(args, env)
  return CLI_TEST_WORKER.run(isolateFreshCliPort(args, env), env)
}

function requiresFreshCliRuntime(
  args: string[],
  env: Record<string, string>
): boolean {
  return (
    env.WORKTABLE_VERSION !== undefined ||
    (env.WORKTABLE_SERVICE_BACKEND === "process" &&
      ["launch", "service", "update", "local-host"].includes(
        args[0] ?? "launch"
      )) ||
    (env.HOME !== undefined &&
      env.HOME !== ISOLATED_HOME &&
      env.WORKTABLE_WORKSPACE === undefined)
  )
}

function runCliSubprocess(
  args: string[],
  env: Record<string, string> = {}
): CliResult {
  const result = Bun.spawnSync(
    [
      ...cliCommand(join(import.meta.dir, "index.ts")),
      ...isolateFreshCliPort(args, env),
    ],
    {
      env: cliSubprocessEnv(env),
      stdout: "pipe",
      stderr: "pipe",
    }
  )
  return {
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    exitCode: result.exitCode,
  }
}

/** The lease a host publishes for this Worktable, once it has an id. */
function runtimeLeasePath(appDir: string, workspace: string): string | null {
  try {
    const { id } = JSON.parse(
      readFileSync(join(workspace, "worktable.workspace.json"), "utf8")
    ) as { id: string }
    return join(appDir, "local-runtime", `${id}.json`)
  } catch {
    return null
  }
}

async function waitForServiceAuthority(
  appDir: string,
  workspace: string
): Promise<ServiceRuntimeProof> {
  const deadline = Date.now() + 8_000
  let diagnostic = "runtime record has not been published"
  while (Date.now() < deadline) {
    const runtimePath = runtimeLeasePath(appDir, workspace)
    if (runtimePath && existsSync(runtimePath)) {
      try {
        const runtime = JSON.parse(
          readFileSync(runtimePath, "utf8")
        ) as ServiceRuntimeProof
        diagnostic = JSON.stringify(runtime)
        if (
          runtime.owner === "service" &&
          runtime.workspacePath === workspace &&
          typeof runtime.host === "string" &&
          typeof runtime.port === "number" &&
          typeof runtime.proofToken === "string"
        ) {
          const response = await fetch(
            `http://${runtime.host}:${runtime.port}/health`,
            {
              headers: {
                "X-Worktable-Local-Proof": runtime.proofToken,
              },
              signal: AbortSignal.timeout(500),
            }
          ).catch(() => null)
          if (
            response?.ok &&
            response.headers.get("X-Worktable-Local-Proof") === "verified"
          ) {
            return runtime
          }
          diagnostic = `${diagnostic}; health proof was not ready`
        }
      } catch (error) {
        diagnostic = error instanceof Error ? error.message : String(error)
      }
    }
    // test-policy: external-readiness-backoff
    await Bun.sleep(50)
  }
  throw new Error(
    `Timed out waiting for the managed service authority: ${diagnostic}`
  )
}

function isolatedServiceTestPath(appDir: string): string {
  const directory = join(appDir, "isolated-service-bin")
  mkdirSync(directory, { recursive: true })
  const bun = join(directory, "bun")
  if (!existsSync(bun)) symlinkSync(process.execPath, bun)
  return directory
}

function isolatedServiceTestHome(appDir: string): string {
  const directory = join(appDir, "isolated-service-home")
  mkdirSync(directory, { recursive: true })
  return directory
}

describe("stdio MCP forwarding", () => {
  const workspace = mkdtempSync(join(tmpdir(), "wt-stdio-forward-"))
  const other = mkdtempSync(join(tmpdir(), "wt-stdio-other-"))
  const link = join(tmpdir(), `wt-stdio-link-${process.pid}`)
  symlinkSync(workspace, link)
  afterAll(() => {
    rmSync(link, { force: true })
    rmSync(workspace, { recursive: true, force: true })
    rmSync(other, { recursive: true, force: true })
  })
  const runtime = {
    endpointVerified: true,
    workspacePath: workspace,
    host: "127.0.0.1",
    port: 7481,
  }

  it("serves in-process without a proven server for this workspace", () => {
    for (const input of [
      { runtime: null, mcpTokenRequired: false },
      {
        runtime: { ...runtime, endpointVerified: false },
        mcpTokenRequired: false,
      },
      {
        runtime: { ...runtime, workspacePath: other },
        mcpTokenRequired: false,
      },
      { runtime, mcpTokenRequired: true },
      { runtime, mcpTokenRequired: null },
    ]) {
      expect(
        stdioForwardEndpoint({ workspacePath: workspace, ...input })
      ).toBeNull()
    }
  })

  it("forwards to the verified server for the same workspace", () => {
    expect(
      stdioForwardEndpoint({
        workspacePath: link,
        runtime,
        mcpTokenRequired: false,
      })
    ).toBe("http://127.0.0.1:7481/mcp")
  })
})

describe("reachability and owner-auth command integration", () => {
  function tempWsApp(): { ws: string; app: string; cleanup: () => void } {
    const ws = mkdtempSync(join(tmpdir(), "wt-reach-ws-"))
    const app = mkdtempSync(join(tmpdir(), "wt-reach-app-"))
    return {
      ws,
      app,
      cleanup: () => {
        rmSync(ws, { recursive: true, force: true })
        rmSync(app, { recursive: true, force: true })
      },
    }
  }

  it("setup with WORKTABLE_PUBLIC_URL treats a loopback background service as exposed", async () => {
    const { ws, app, cleanup } = tempWsApp()
    const launcher = join(app, "worktable-test-launcher.sh")
    writeFileSync(
      launcher,
      `#!/bin/sh\nexec ${cliShellCommand(join(import.meta.dir, "index.ts"))} "$@"\n`,
      { mode: 0o755 }
    )
    const env = {
      WORKTABLE_WORKSPACE: ws,
      WORKTABLE_APP_DIR: app,
      WORKTABLE_PUBLIC_URL: "https://worktable.example.com",
      WORKTABLE_SERVICE_BACKEND: "process",
      WORKTABLE_LAUNCHER: launcher,
      WORKTABLE_NO_UPDATE_CHECK: "1",
      FORCE_COLOR: "0",
      HOME: isolatedServiceTestHome(app),
      PATH: isolatedServiceTestPath(app),
    }
    try {
      const refused = runCli(
        ["setup", "--yes", "--skip-mcp", "--background", "--no-launch"],
        env
      )
      expect(refused.exitCode).not.toBe(0)
      expect(refused.stderr).toContain("--owner-password")
      expect(existsSync(join(app, "tokens.json"))).toBe(false)

      const accepted = runCli(
        ["setup", "--yes", "--skip-mcp", "--background"],
        {
          ...env,
          WORKTABLE_OWNER_PASSWORD: TEST_OWNER_PASSWORD,
        }
      )
      expectCliSuccess(accepted, "public URL background setup")
      await waitForServiceAuthority(app, ws)
      // Exposed posture engages the remote-connect flow (never a raw token).
      expect(accepted.stdout).toContain("worktable agent invite")
      expect(accepted.stdout).not.toMatch(/Bearer wt_[0-9a-f]{12}_/)

      const config = JSON.parse(readFileSync(join(app, "config.json"), "utf8"))
      expect(config.service.host).toBe("127.0.0.1")
      expect(config.service.reachable).toBe(false)
      expect(config.service.startAtLogin).toBe(true)
      expect(config.service.exposureAcknowledged).toBe(true)

      expect(existsSync(join(app, "session.json"))).toBe(true)
      const tokensPath = join(app, "tokens.json")
      expect(existsSync(tokensPath)).toBe(true)
      const tokens = JSON.parse(readFileSync(tokensPath, "utf8"))
      const active = (
        Array.isArray(tokens) ? tokens : (tokens.tokens ?? [])
      ).filter((t: { revokedAt?: unknown }) => !t.revokedAt)
      expect(active.length).toBeGreaterThan(0)

      expect(
        JSON.parse(readFileSync(join(app, "managed-service.json"), "utf8"))
      ).toMatchObject({ publicUrl: "https://worktable.example.com" })
      const runtime = JSON.parse(
        readFileSync(runtimeLeasePath(app, ws)!, "utf8")
      ) as { port: number }
      const bare = await fetch(
        `http://127.0.0.1:${runtime.port}/api/system/connection`
      )
      expect(bare.status).toBe(401)
      const login = await fetch(`http://127.0.0.1:${runtime.port}/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: TEST_OWNER_PASSWORD }),
      })
      expect(login.status).toBe(200)
      const connection = await fetch(
        `http://127.0.0.1:${runtime.port}/api/system/connection`,
        {
          headers: { Cookie: login.headers.get("set-cookie") ?? "" },
        }
      )
      expect(connection.status).toBe(200)
      expect(await connection.json()).toMatchObject({
        authRequired: true,
        origin: "https://worktable.example.com",
        originSource: "env",
      })
    } finally {
      runCli(["service", "stop"], {
        WORKTABLE_WORKSPACE: ws,
        WORKTABLE_APP_DIR: app,
        WORKTABLE_SERVICE_BACKEND: "process",
        PATH: env.PATH,
      })
      cleanup()
    }
  }, 20_000)

  it("setup --reachable --owner-password --yes prints the remote-connect hint (never a raw token) and the reachability notice; token + session files are 0o600", () => {
    const { ws, app, cleanup } = tempWsApp()
    try {
      const { stdout, exitCode } = runCli(
        [
          "setup",
          "--reachable",
          "--owner-password",
          "a-strong-owner-password",
          "--yes",
          "--skip-mcp",
          "--no-launch",
        ],
        { WORKTABLE_WORKSPACE: ws, WORKTABLE_APP_DIR: app }
      )
      expect(exitCode).toBe(0)
      // The pairing flow replaced the paste-ready snippet: setup points at
      // `worktable agent invite` and never prints a raw bearer.
      expect(stdout).toContain("worktable agent invite")
      expect(stdout).not.toMatch(/Bearer wt_[0-9a-f]{12}_/)
      expect(stdout).toContain("reachable over the network")
      expect(stdout).toContain("HTTPS tunnel")

      const tokensPath = join(app, "tokens.json")
      expect(existsSync(tokensPath)).toBe(true)
      expect(statSync(tokensPath).mode & 0o777).toBe(0o600)

      // The owner password is persisted machine-local at 0o600, never the workspace.
      const sessionPath = join(app, "session.json")
      expect(existsSync(sessionPath)).toBe(true)
      expect(statSync(sessionPath).mode & 0o777).toBe(0o600)
      expect(existsSync(join(ws, "session.json"))).toBe(false)

      const config = JSON.parse(readFileSync(join(app, "config.json"), "utf8"))
      expect(config.service.reachable).toBe(true)
      expect(config.service.host).toBe("0.0.0.0")
      // No HTTPS-upstream ack, so it is not suppressed and not persisted.
      expect(config.service.httpsUpstream).toBe(false)
    } finally {
      cleanup()
    }
  })
})

// Seed a reachable, already-acknowledged config (and a managed token) the same
// way a real `setup --reachable --owner-password` would, so launch/mcp tests
// start from a realistic persisted state instead of a hand-written config.
const TEST_OWNER_PASSWORD = "test-owner-password"

function seedReachableConfig(ws: string, app: string): { exitCode: number } {
  // An owner password gates reachability. Provide it so the exposed setup is
  // allowed and the server can serve the non-loopback bind.
  const { exitCode } = runCli(
    [
      "setup",
      "--reachable",
      "--owner-password",
      TEST_OWNER_PASSWORD,
      "--yes",
      "--skip-mcp",
      "--no-launch",
    ],
    { WORKTABLE_WORKSPACE: ws, WORKTABLE_APP_DIR: app }
  )
  return { exitCode }
}

function tempWsAppPair(): { ws: string; app: string; cleanup: () => void } {
  const ws = mkdtempSync(join(tmpdir(), "wt-launch-ws-"))
  const app = mkdtempSync(join(tmpdir(), "wt-launch-app-"))
  return {
    ws,
    app,
    cleanup: () => {
      rmSync(ws, { recursive: true, force: true })
      rmSync(app, { recursive: true, force: true })
    },
  }
}

describe("workspace and service handoff command integration", () => {
  it("a hand-edited non-loopback host without an owner password is refused at launch", () => {
    const { ws, app, cleanup } = tempWsAppPair()
    try {
      // Hand-edited config: reachable host, but the risk was NEVER acknowledged
      // (no exposureAcknowledged). The gate must NOT be bypassed.
      writeFileSync(
        join(app, "config.json"),
        JSON.stringify({
          version: 2,
          workspace: ws,
          service: {
            host: "0.0.0.0",
            port: 7466,
            startAtLogin: false,
            reachable: true,
          },
          mcp: { endpoint: "http://127.0.0.1:7466/mcp", clients: {} },
        })
      )
      const { stderr, exitCode } = runCli(["launch", "--no-browser"], {
        WORKTABLE_WORKSPACE: ws,
        WORKTABLE_APP_DIR: app,
        WORKTABLE_SERVICE_BACKEND: "unsupported",
      })
      expect(exitCode).not.toBe(0)
      expect(stderr).toContain("Refusing to bind to all interfaces")
    } finally {
      cleanup()
    }
  })

  it("re-running setup --skip-mcp on a reachable config preserves the managed token", () => {
    const { ws, app, cleanup } = tempWsAppPair()
    try {
      expect(seedReachableConfig(ws, app).exitCode).toBe(0)
      const tokensPath = join(app, "tokens.json")
      const before = (
        JSON.parse(readFileSync(tokensPath, "utf8")) as Array<{
          id: string
          revokedAt?: unknown
        }>
      ).filter((t) => !t.revokedAt)
      expect(before).toHaveLength(1)
      const idBefore = before[0]?.id

      // No client changes + already acknowledged → must NOT rotate/revoke the
      // existing bearer, or remote agents on the printed snippet break.
      const again = runCli(["setup", "--yes", "--skip-mcp", "--no-launch"], {
        WORKTABLE_WORKSPACE: ws,
        WORKTABLE_APP_DIR: app,
      })
      expect(again.exitCode).toBe(0)
      const after = (
        JSON.parse(readFileSync(tokensPath, "utf8")) as Array<{
          id: string
          revokedAt?: unknown
        }>
      ).filter((t) => !t.revokedAt)
      expect(after).toHaveLength(1)
      expect(after[0]?.id).toBe(idBefore)
    } finally {
      cleanup()
    }
  })
})

describe("MCP exposure and rotation command integration", () => {
  it("loopback config: each agent gets its own key, and Codex only its own Worktable", () => {
    const { ws, app, cleanup } = tempWsAppPair()
    const home = mkdtempSync(join(tmpdir(), "wt-home-"))
    const env = {
      WORKTABLE_WORKSPACE: ws,
      WORKTABLE_APP_DIR: app,
      HOME: home,
      CODEX_HOME: join(home, ".codex"),
    }
    try {
      const setup = runCli(["setup", "--yes", "--skip-mcp", "--no-launch"], {
        WORKTABLE_WORKSPACE: ws,
        WORKTABLE_APP_DIR: app,
      })
      expect(setup.exitCode).toBe(0)
      const codexPath = join(home, ".codex", "config.toml")
      mkdirSync(dirname(codexPath), { recursive: true })
      writeFileSync(codexPath, '[apps.someone_elses_app]\nenabled = true\n')
      expectCliSuccess(runCli(["mcp", "setup", "cursor", "codex"], env), "mcp setup")

      const cursor = readFileSync(join(home, ".cursor", "mcp.json"), "utf8")
      const codex = readFileSync(codexPath, "utf8")
      const cursorKey = cursor.match(/Bearer (wt_[^"]+)/)?.[1]
      const codexKey = codex.match(/Bearer (wt_[^"]+)/)?.[1]
      expect(cursorKey).toBeDefined()
      expect(codexKey).toBeDefined()
      expect(cursorKey).not.toBe(codexKey)
      const tokens = JSON.parse(readFileSync(join(app, "tokens.json"), "utf8"))
      expect(
        (Array.isArray(tokens) ? tokens : (tokens.tokens ?? []))
          .filter((t: { revokedAt?: unknown }) => !t.revokedAt)
          .map((t: { agent?: string }) => t.agent)
          .sort()
      ).toEqual(["managed:codex", "managed:cursor"])
      // The ChatGPT account's Worktable app is off in Codex; the person's other app isn't.
      expect(codex).toContain("[apps.asdk_app_6ac4b8759d30819186ae134d52d04610]\nenabled = false")
      expect(codex).toContain("[apps.someone_elses_app]\nenabled = true")

      // Removing Codex turns back on only what setup turned off.
      expectCliSuccess(runCli(["mcp", "remove", "codex"], env), "mcp remove")
      expect(readFileSync(codexPath, "utf8")).toBe("[apps.someone_elses_app]\nenabled = true\n")

      // Codex connected to another Worktable first: this one gets its own
      // entry beside it, and removing this one leaves that one, with the
      // account's Worktable still off.
      const other = '[apps.someone_elses_app]\nenabled = true\n\n[mcp_servers.worktable]\nurl = "https://team.example/mcp"\n'
      writeFileSync(codexPath, other)
      const added = runCli(["mcp", "setup", "codex"], env)
      expectCliSuccess(added, "mcp setup beside another")
      const entry = readFileSync(codexPath, "utf8").match(/\[mcp_servers\.(worktable-[a-z0-9-]+)\]\nurl = "http:\/\/127\.0\.0\.1:\d+\/mcp"\nhttp_headers/)?.[1]
      expect(entry).toBeDefined()
      expect(added.stdout).toContain(`(${entry})`)
      expect(readFileSync(codexPath, "utf8").startsWith(other)).toBe(true)
      expectCliSuccess(runCli(["mcp", "remove", "codex"], env), "mcp remove beside another")
      expect(readFileSync(codexPath, "utf8")).toBe(
        `${other}\n[apps.asdk_app_6ac4b8759d30819186ae134d52d04610]\nenabled = false\n`
      )
    } finally {
      rmSync(home, { recursive: true, force: true })
      cleanup()
    }
  })

  it("moves agents older versions set up over quietly, and the last Worktable removed turns the account's back on", () => {
    const first = tempWsAppPair()
    const second = tempWsAppPair()
    const home = mkdtempSync(join(tmpdir(), "wt-home-"))
    const shared = {
      HOME: home,
      CODEX_HOME: join(home, ".codex"),
      XDG_STATE_HOME: join(home, ".local", "state"),
    }
    const envA = { ...shared, WORKTABLE_WORKSPACE: first.ws, WORKTABLE_APP_DIR: first.app }
    const envB = { ...shared, WORKTABLE_WORKSPACE: second.ws, WORKTABLE_APP_DIR: second.app }
    const accountApp = "[apps.asdk_app_6ac4b8759d30819186ae134d52d04610]\nenabled = false"
    const codexPath = join(home, ".codex", "config.toml")
    const cursorPath = join(home, ".cursor", "mcp.json")
    const configOf = (app: string) => JSON.parse(readFileSync(join(app, "config.json"), "utf8"))
    const recordPath =
      process.platform === "darwin"
        ? join(home, "Library", "Application Support", "Worktable Agents", "turned-off.json")
        : join(home, ".local", "state", "worktable", "turned-off.json")
    try {
      expectCliSuccess(runCli(["setup", "--yes", "--skip-mcp", "--no-launch"], envA), "setup A")
      expectCliSuccess(runCli(["setup", "--yes", "--skip-mcp", "--no-launch"], envB), "setup B")
      const endpoint: string = configOf(first.app).mcp.endpoint

      // A as a version before per-agent keys left it: keyless entries, one
      // recorded and one not, beside an entry the person wrote by hand.
      const handWritten = `[mcp_servers.mine]\nurl = "${endpoint}"\nhttp_headers = { Authorization = "Bearer wt_handwritten" }\n`
      mkdirSync(dirname(codexPath), { recursive: true })
      writeFileSync(codexPath, `${handWritten}\n[mcp_servers.worktable]\nurl = "${endpoint}"\n`)
      mkdirSync(dirname(cursorPath), { recursive: true })
      writeFileSync(cursorPath, JSON.stringify({ mcpServers: { worktable: { url: endpoint } } }))
      const configA = configOf(first.app)
      configA.mcp.clients = { codex: { desired: true, state: "configured" } }
      writeFileSync(join(first.app, "config.json"), JSON.stringify(configA))

      // B as the previous version left it: its own Codex entry, with what it
      // turned off remembered in its own config.
      expectCliSuccess(runCli(["mcp", "setup", "codex"], envB), "mcp setup B")
      const configB = configOf(second.app)
      configB.mcp.clients.codex.turnedOff = Object.values(JSON.parse(readFileSync(recordPath, "utf8")).codex).flat()
      writeFileSync(join(second.app, "config.json"), JSON.stringify(configB))
      rmSync(recordPath)

      expectCliSuccess(runCli(["mcp", "migrate"], envA), "migrate")
      const codex = readFileSync(codexPath, "utf8")
      expect(codex.startsWith(handWritten)).toBe(true)
      expect(codex).toMatch(/\[mcp_servers\.worktable\]\nurl = "[^"]+"\nhttp_headers = \{ Authorization = "Bearer wt_/)
      expect(codex).toContain(accountApp)
      expect(readFileSync(cursorPath, "utf8")).toContain("Bearer wt_")
      const tokensA = JSON.parse(readFileSync(join(first.app, "tokens.json"), "utf8"))
      expect(
        (Array.isArray(tokensA) ? tokensA : (tokensA.tokens ?? []))
          .filter((t: { revokedAt?: unknown }) => !t.revokedAt)
          .map((t: { agent?: string }) => t.agent)
          .sort()
      ).toEqual(["managed:codex", "managed:cursor"])

      const before = [codexPath, cursorPath, join(first.app, "tokens.json")].map((path) => readFileSync(path, "utf8"))
      expectCliSuccess(runCli(["mcp", "migrate"], envA), "migrate again")
      expect([codexPath, cursorPath, join(first.app, "tokens.json")].map((path) => readFileSync(path, "utf8"))).toEqual(before)

      // B goes first, so A's entry keeps the account's Worktable off; A,
      // which never turned it off itself, turns it back on as the last one.
      expectCliSuccess(runCli(["mcp", "remove", "codex"], envB), "mcp remove B")
      expect(readFileSync(codexPath, "utf8")).toContain(accountApp)
      expectCliSuccess(runCli(["mcp", "remove", "codex"], envA), "mcp remove A")
      expect(readFileSync(codexPath, "utf8")).toBe(handWritten)
    } finally {
      rmSync(home, { recursive: true, force: true })
      first.cleanup()
      second.cleanup()
    }
  })
})

describe("workspace adoption and ephemeral launch command integration", () => {
  function tempAppDir(): { appDir: string; cleanup: () => void } {
    const appDir = mkdtempSync(join(tmpdir(), "wt-app-"))
    return {
      appDir,
      cleanup: () => rmSync(appDir, { recursive: true, force: true }),
    }
  }

  it("adopts a valid existing workspace and prints its name", () => {
    const { appDir, cleanup } = tempAppDir()
    const workspace = mkdtempSync(join(tmpdir(), "wt-valid-"))
    writeFileSync(
      join(workspace, "worktable.workspace.json"),
      JSON.stringify({
        type: "worktable.workspace",
        version: 1,
        id: "ws_keep-me",
        name: "Existing WS",
        createdAt: "2024-01-01T00:00:00.000Z",
        cloud: { status: "unlinked" },
      })
    )
    try {
      const { stdout, exitCode } = runCli(
        [
          "setup",
          "--yes",
          "--workspace",
          workspace,
          "--skip-mcp",
          "--no-launch",
        ],
        {
          WORKTABLE_APP_DIR: appDir,
        }
      )
      expect(exitCode).toBe(0)
      expect(stdout).toContain("Adopting")
      expect(stdout).toContain("Existing WS")
      // End-to-end: adoption must preserve the existing identity (no rewrite,
      // no new id) and must not seed the folder with new content.
      const persisted = JSON.parse(
        readFileSync(join(workspace, "worktable.workspace.json"), "utf8")
      )
      expect(persisted.id).toBe("ws_keep-me")
      expect(persisted.name).toBe("Existing WS")
      expect(existsSync(join(workspace, "spaces"))).toBe(false)
    } finally {
      cleanup()
      rmSync(workspace, { recursive: true, force: true })
    }
  })
})

describe("uninstall and purge command integration", () => {
  // Shared fixture: a configured install plus the on-disk artifacts an uninstall
  // is meant to clean up (launchers, completions). XDG vars route completions
  // into the temp tree so the test never touches the real ~/.local paths.
  // WORKTABLE_RELEASE_DIR is always pinned to a temp dir — a derived release dir
  // in a source checkout would resolve to the repo tree.
  function setupInstall(): {
    ws: string
    app: string
    home: string
    installDir: string
    releaseParent: string
    bashCompletion: string
    env: Record<string, string>
    cleanup: () => void
  } {
    const ws = mkdtempSync(join(tmpdir(), "wt-uninstall-ws-"))
    const app = mkdtempSync(join(tmpdir(), "wt-uninstall-app-"))
    const home = mkdtempSync(join(tmpdir(), "wt-uninstall-home-"))
    const installDir = mkdtempSync(join(tmpdir(), "wt-uninstall-bin-"))
    // dirname(releaseDir) is what uninstall removes; the parent must exist but
    // the leaf need not. Keep it separate from installDir.
    const releaseParent = mkdtempSync(join(tmpdir(), "wt-uninstall-rel-"))
    const releaseDir = join(releaseParent, "0.0.1")
    const skillSource = join(releaseDir, "integrations", "worktable-skills")
    for (const name of [
      "worktable-create-or-update-docs",
      "worktable-create-or-manage-records",
      "worktable-review-with-annotations",
    ]) {
      mkdirSync(join(skillSource, name), { recursive: true })
      writeFileSync(join(skillSource, name, "SKILL.md"), `# ${name}\n`)
    }
    const xdgData = mkdtempSync(join(tmpdir(), "wt-uninstall-data-"))
    const xdgConfig = mkdtempSync(join(tmpdir(), "wt-uninstall-cfg-"))
    // A config must exist for `uninstall` to name the workspace it preserves.
    expect(
      runCli(["setup", "--yes", "--skip-mcp", "--no-launch"], {
        WORKTABLE_WORKSPACE: ws,
        WORKTABLE_APP_DIR: app,
      }).exitCode
    ).toBe(0)
    // Simulate the two launchers install.sh writes onto PATH.
    writeFileSync(join(installDir, "worktable"), "#!/bin/sh\n")
    writeFileSync(join(installDir, "wtb"), "#!/bin/sh\n")
    // Simulate a bash completion install.sh would have written.
    const bashCompletionDir = join(xdgData, "bash-completion", "completions")
    mkdirSync(bashCompletionDir, { recursive: true })
    const bashCompletion = join(bashCompletionDir, "worktable")
    writeFileSync(bashCompletion, "# worktable completion\n")
    const env = {
      WORKTABLE_WORKSPACE: ws,
      WORKTABLE_APP_DIR: app,
      HOME: home,
      WORKTABLE_INSTALL_DIR: installDir,
      WORKTABLE_LAUNCHER: join(installDir, "worktable"),
      WORKTABLE_RELEASE_DIR: releaseDir,
      WORKTABLE_SERVICE_BACKEND: "unsupported",
      XDG_DATA_HOME: xdgData,
      XDG_CONFIG_HOME: xdgConfig,
    }
    return {
      ws,
      app,
      home,
      installDir,
      releaseParent,
      bashCompletion,
      env,
      cleanup: () => {
        for (const dir of [
          ws,
          app,
          home,
          installDir,
          releaseParent,
          xdgData,
          xdgConfig,
        ])
          rmSync(dir, { recursive: true, force: true })
      },
    }
  }

  it("removes launchers, app data, and completions while preserving the workspace", () => {
    const fx = setupInstall()
    try {
      const { exitCode, stdout } = runCli(["uninstall", "--yes"], fx.env)
      expect(exitCode).toBe(0)
      // Both launchers gone — `wtb` must not linger pointing at a removed tree.
      expect(existsSync(join(fx.installDir, "worktable"))).toBe(false)
      expect(existsSync(join(fx.installDir, "wtb"))).toBe(false)
      // App data (config, tokens, logs) wiped — no machine-local state lingers.
      expect(existsSync(fx.app)).toBe(false)
      // Shell completion for the removed binary is cleaned up.
      expect(existsSync(fx.bashCompletion)).toBe(false)
      // Workspace and its contents are preserved by default.
      expect(existsSync(fx.ws)).toBe(true)
      expect(stdout).toContain("Workspace preserved")
    } finally {
      fx.cleanup()
    }
  })
})

describe("argv preprocessing", () => {
  it("routes the bare MCP stdio spawn contract to `mcp stdio`", () => {
    expect(preprocessArgv(["--mcp"])).toEqual(["mcp", "stdio"])
  })
})
