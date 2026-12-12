import { cliCommand, cliShellCommand } from "./cli-under-test.ts"
import { describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cliTestEnvironment } from "./cli-test-harness.ts"

interface CliResult {
  stdout: string
  stderr: string
  exitCode: number
}

const cliEntry = join(import.meta.dir, "index.ts")

function subprocessEnvironment(
  home: string,
  overrides: Record<string, string>
): Record<string, string> {
  return cliTestEnvironment(home, overrides)
}

function runCli(
  args: string[],
  home: string,
  env: Record<string, string>
): CliResult {
  const result = Bun.spawnSync([...cliCommand(cliEntry), ...args], {
    env: subprocessEnvironment(home, env),
    stdout: "pipe",
    stderr: "pipe",
  })
  return {
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    exitCode: result.exitCode,
  }
}

async function runCliAsync(
  args: string[],
  home: string,
  env: Record<string, string>
): Promise<CliResult> {
  const child = Bun.spawn([...cliCommand(cliEntry), ...args], {
    env: subprocessEnvironment(home, env),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, exitCode }
}

function isolatedServicePath(appDir: string): string {
  const directory = join(appDir, "isolated-service-bin")
  mkdirSync(directory, { recursive: true })
  const bun = join(directory, "bun")
  if (!existsSync(bun)) symlinkSync(process.execPath, bun)
  const shell = join(directory, "sh")
  if (!existsSync(shell)) symlinkSync("/bin/sh", shell)
  return directory
}

function expectSuccess(result: CliResult, context: string): void {
  if (result.exitCode === 0) return
  throw new Error(
    `${context} exited ${result.exitCode}\nstdout:\n${result.stdout || "(empty)"}\nstderr:\n${result.stderr || "(empty)"}`
  )
}

describe("installed update subprocess journey", () => {
  it("persists channel selection and respects held or unavailable releases", () =>
    runJourney("channels"), 60_000)

  it("preserves update status and serializes installed service restarts", () =>
    runJourney("restart"), 60_000)

  async function runJourney(scenario: "channels" | "restart") {
    const root = mkdtempSync(join(tmpdir(), "wt-update-journey-"))
    const home = join(root, "home")
    const workspace = join(root, "workspace")
    const appDir = join(root, "app")
    const releaseDir = join(root, "release")
    mkdirSync(home, { recursive: true })
    mkdirSync(workspace, { recursive: true })
    mkdirSync(appDir, { recursive: true })
    mkdirSync(releaseDir, { recursive: true })

    // The release channels the host publishes; null makes it unreachable.
    let channels: Record<
      string,
      {
        version: string
        held: boolean
        desktop?: { version: string; cli: boolean }
      }
    > | null = {
      stable: { version: "0.0.10", held: false },
    }
    const releaseHost = Bun.serve({
      port: 0,
      fetch: () =>
        channels
          ? Response.json({ schema: 1, channels })
          : new Response("unavailable", { status: 503 }),
    })
    const installerRecord = join(releaseDir, "install-args.txt")
    writeFileSync(
      join(releaseDir, "install.sh"),
      `#!/bin/sh\necho "$@" > "${installerRecord}"\n`
    )
    const launcher = join(appDir, "worktable-test-launcher.sh")
    writeFileSync(
      launcher,
      `#!/bin/sh\nexec ${cliShellCommand(cliEntry)} "$@"\n`,
      { mode: 0o755 }
    )
    const baseEnvironment = {
      WORKTABLE_WORKSPACE: workspace,
      WORKTABLE_APP_DIR: appDir,
      WORKTABLE_VERSION: "0.0.10",
      WORKTABLE_RELEASE_BASE_URL: `http://127.0.0.1:${releaseHost.port}`,
      WORKTABLE_RELEASE_DIR: releaseDir,
      WORKTABLE_SERVICE_BACKEND: "process",
      WORKTABLE_LAUNCHER: launcher,
      FORCE_COLOR: "0",
    }

    try {
      if (scenario === "channels") {
        const statusFile = join(appDir, "update-status.json")
        const noOp = await runCliAsync(
          ["update", "--background", "--status-file", statusFile],
          home,
          baseEnvironment
        )
        expectSuccess(noOp, "background no-op update")
        expect(JSON.parse(readFileSync(statusFile, "utf8"))).toMatchObject({
          state: "succeeded",
          noop: true,
          from: "0.0.10",
          to: "0.0.10",
        })
        expect(existsSync(installerRecord)).toBe(false)

        // Installing follows the release channel and fails closed: a held
        // channel or an unreachable release server installs nothing.
        channels = {
          stable: { version: "0.0.11", held: true },
          beta: { version: "0.0.11-dev.3+abc1234", held: false },
        }
        const held = await runCliAsync(["update"], home, baseEnvironment)
        expectSuccess(held, "held update")
        expect(held.stdout).toContain("paused")
        channels = null
        const offline = await runCliAsync(["update"], home, baseEnvironment)
        expect(offline.exitCode).not.toBe(0)
        expect(offline.stderr).toContain("stays on 0.0.10")
        expect(existsSync(installerRecord)).toBe(false)
        // A Mac follows only a beta whose Desktop build signed its CLI
        // (cli: true), or a newer stable release; other systems follow
        // every beta.
        const betaVersion = "0.0.11-dev.3+abc1234"
        channels = {
          stable: { version: "0.0.11", held: true },
          beta: { version: betaVersion, held: false },
        }
        const unsigned = await runCliAsync(
          ["update", "--check", "--channel", "beta"],
          home,
          baseEnvironment
        )
        expectSuccess(unsigned, "switch to beta")
        if (process.platform === "darwin")
          expect(unsigned.stdout).not.toContain(betaVersion)
        else expect(unsigned.stdout).toContain(betaVersion)
        channels = {
          stable: { version: "0.0.11", held: true },
          beta: {
            version: betaVersion,
            held: false,
            desktop: { version: betaVersion, cli: true },
          },
        }
        const beta = await runCliAsync(
          ["update", "--check"],
          home,
          baseEnvironment
        )
        expectSuccess(beta, "check the signed beta")
        expect(beta.stdout).toContain(betaVersion)
        expect(
          (await runCliAsync(["update", "--check"], home, baseEnvironment)).stdout
        ).toContain("Channel:         beta")
        expectSuccess(
          await runCliAsync(
            ["update", "--check", "--channel", "stable"],
            home,
            baseEnvironment
          ),
          "switch back to stable"
        )
        return
      }

      const reservation = Bun.serve({
        port: 0,
        fetch: () => new Response(),
      })
      const port = reservation.port
      reservation.stop(true)
      const serviceEnvironment = {
        ...baseEnvironment,
        WORKTABLE_NO_UPDATE_CHECK: "1",
        PATH: isolatedServicePath(appDir),
      }
      expectSuccess(
        runCli(
          [
            "launch",
            "--background",
            "--no-browser",
            "--workspace",
            workspace,
            "--port",
            String(port),
          ],
          home,
          serviceEnvironment
        ),
        "managed service launch"
      )

      const runtimePath = join(
        appDir,
        "local-runtime",
        `${JSON.parse(readFileSync(join(workspace, "worktable.workspace.json"), "utf8")).id}.json`
      )
      const interactive = runCli(["update", "9.9.9"], home, serviceEnvironment)
      expectSuccess(interactive, "interactive managed update")
      expect(readFileSync(installerRecord, "utf8").trim()).toBe(
        "--version v9.9.9 --no-setup"
      )
      expect((await fetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true)

      const markManagedRuntimeAsStaleCli = (): void => {
        const runtime = JSON.parse(readFileSync(runtimePath, "utf8"))
        expect(runtime.owner).toBe("service")
        writeFileSync(
          runtimePath,
          JSON.stringify({ ...runtime, owner: "cli" }, null, 2) + "\n"
        )
      }

      markManagedRuntimeAsStaleCli()
      const desktopRestart = runCli(
        ["local-host", "restart"],
        home,
        serviceEnvironment
      )
      expectSuccess(desktopRestart, "Desktop restart with stale runtime owner")
      expect(JSON.parse(desktopRestart.stdout)).toMatchObject({
        ok: true,
        action: "attach",
        owner: "service",
      })

      markManagedRuntimeAsStaleCli()
      rmSync(installerRecord, { force: true })

      // This is the one real installed-update boundary. The cheaper update and
      // authority tests own status permutations; this journey proves that the
      // actual worker, installer, authority retry, manager restart, and new
      // service boot cooperate even when an older release left a stale owner label.
      const lockPath = join(appDir, "local-authority.lock")
      writeFileSync(
        lockPath,
        JSON.stringify({
          schemaVersion: 1,
          pid: process.pid,
          nonce: "live-background-update-lock",
        })
      )
      let backgroundSettled = false
      const backgroundPending = runCliAsync(
        ["update", "0.0.10", "--background"],
        home,
        serviceEnvironment
      )
      void backgroundPending.then(
        () => {
          backgroundSettled = true
        },
        () => {
          backgroundSettled = true
        }
      )
      const installerDeadline = Date.now() + 5_000
      while (!existsSync(installerRecord) && Date.now() < installerDeadline) {
        // test-policy: external-readiness-backoff
        await Bun.sleep(10)
      }
      expect(existsSync(installerRecord)).toBe(true)
      expect(backgroundSettled).toBe(false)
      expect(existsSync(lockPath)).toBe(true)
      rmSync(lockPath, { force: true })

      const background = await backgroundPending
      expectSuccess(background, "background managed update")
      expect(readFileSync(installerRecord, "utf8").trim()).toBe(
        "--version v0.0.10 --no-setup"
      )
      expect(JSON.parse(readFileSync(runtimePath, "utf8"))).toMatchObject({
        owner: "service",
      })
      expect(
        JSON.parse(readFileSync(join(appDir, "update-status.json"), "utf8"))
      ).toMatchObject({ state: "succeeded" })
      expect(existsSync(lockPath)).toBe(false)
      expect((await fetch(`http://127.0.0.1:${port}/health`)).ok).toBe(true)
    } finally {
      if (scenario === "restart") {
        rmSync(join(appDir, "local-authority.lock"), { force: true })
        runCli(["service", "stop"], home, {
          ...baseEnvironment,
          WORKTABLE_NO_UPDATE_CHECK: "1",
          PATH: isolatedServicePath(appDir),
        })
      }
      releaseHost.stop(true)
      rmSync(root, { recursive: true, force: true })
    }
  }
})
