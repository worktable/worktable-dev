import { cliCommand } from "./cli-under-test.ts"
import { afterAll, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Subprocess } from "bun"
import { cliTestEnvironment } from "./cli-test-harness.ts"

// Two self-hosted Worktables on this computer stand in for Acme and
// Northwind. `worktable add` asks each for one approval per program set up
// here; the owner approves through the same API the Connect page uses.

const cliEntry = join(import.meta.dir, "index.ts")
const root = mkdtempSync(join(tmpdir(), "wt-worktables-journey-"))
const servers: Subprocess[] = []

afterAll(async () => {
  for (const server of servers) server.kill()
  await Promise.all(servers.map((server) => server.exited))
  rmSync(root, { recursive: true, force: true })
})

async function freePort(): Promise<number> {
  const server = Bun.serve({ port: 0, fetch: () => new Response("reserved") })
  const port = server.port
  server.stop(true)
  if (port === undefined) throw new Error("Could not allocate a test port")
  return port
}

/** A scratch Worktable, named by its folder, with agent previews on unless said otherwise. */
async function startWorktable(name: string, previews = true): Promise<string> {
  const base = join(root, name)
  const port = await freePort()
  const child = Bun.spawn(
    [...cliCommand(cliEntry), "launch", "--no-browser", "--port", String(port)],
    {
      env: cliTestEnvironment(join(base, "home"), {
        WORKTABLE_APP_DIR: join(base, "app"),
        WORKTABLE_WORKSPACE: join(base, name),
        WORKTABLE_MCP_PREVIEW: previews ? "1" : "0",
        WORKTABLE_NO_UPDATE_CHECK: "1",
      }),
      stdout: "ignore",
      stderr: "ignore",
    }
  )
  servers.push(child)
  const origin = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 30_000
  for (;;) {
    const up = await fetch(`${origin}/health`).then((response) => response.ok, () => false)
    if (up) {
      // Named as its owner would in Settings.
      const renamed = await fetch(`${origin}/api/workspace`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      })
      expect(renamed.status).toBe(200)
      return origin
    }
    if (Date.now() >= deadline) throw new Error(`${name} did not start`)
    // test-policy: external-readiness-backoff
    await Bun.sleep(100)
  }
}

/** This computer, with Codex and Claude Code set up. */
function agentComputer(): Record<string, string> {
  const base = join(root, "computer")
  const appDir = join(base, "app")
  mkdirSync(appDir, { recursive: true, mode: 0o700 })
  const clients = { desired: true, state: "configured" }
  writeFileSync(
    join(appDir, "config.json"),
    JSON.stringify({
      version: 2,
      workspace: join(base, "workspace"),
      service: {
        host: "127.0.0.1",
        port: 7480,
        startAtLogin: false,
        reachable: false,
        exposureAcknowledged: false,
        httpsUpstream: false,
      },
      mcp: { endpoint: "http://127.0.0.1:7480/mcp", clients: { codex: clients, "claude-code": clients } },
    })
  )
  // Keys in the private file, never this machine's real keychain.
  writeFileSync(join(appDir, "router.json"), JSON.stringify({ version: 1, worktables: [], keys: "file" }), {
    mode: 0o600,
  })
  return cliTestEnvironment(join(base, "home"), {
    WORKTABLE_APP_DIR: appDir,
    WORKTABLE_WORKSPACE: join(base, "workspace"),
    WORKTABLE_NO_UPDATE_CHECK: "1",
  })
}

async function runCli(args: string[], env: Record<string, string>) {
  const child = Bun.spawn([...cliCommand(cliEntry), ...args], { env, stdout: "pipe", stderr: "pipe" })
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { exitCode, stdout, stderr }
}

/** `worktable add`, approving each request it prints as the owner. */
async function addAndApprove(origin: string, env: Record<string, string>) {
  const child = Bun.spawn([...cliCommand(cliEntry), "add", origin], { env, stdout: "pipe", stderr: "pipe" })
  const stderr = new Response(child.stderr).text()
  const reader = child.stdout.getReader()
  let stdout = ""
  const approved = new Set<string>()
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    stdout += new TextDecoder().decode(value)
    for (const [, code] of stdout.matchAll(/connect\?code=([A-Z0-9-]+)/g)) {
      if (approved.has(code!)) continue
      approved.add(code!)
      // The owner's own process on this computer: no Origin header.
      const response = await fetch(`${origin}/api/pairing/requests/${code}/approve`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: `Agent ${approved.size}`, level: "edit" }),
      })
      expect(response.status).toBe(200)
    }
  }
  return { exitCode: await child.exited, stdout, stderr: await stderr, approvals: approved.size }
}

function routerState(env: Record<string, string>) {
  return JSON.parse(readFileSync(join(env["WORKTABLE_APP_DIR"]!, "router.json"), "utf8"))
}

function keyFile(env: Record<string, string>): Record<string, string> {
  return JSON.parse(readFileSync(join(env["WORKTABLE_APP_DIR"]!, "agent-keys.json"), "utf8")).keys
}

it("adds two Worktables by approval, sets the Default and removes one", async () => {
  const [acme, northwind, contoso] = await Promise.all([
    startWorktable("Acme"),
    startWorktable("Northwind"),
    startWorktable("Contoso", false),
  ])
  const env = agentComputer()

  // With previews off nothing is offered or changed.
  const off = await runCli(["add", acme], env)
  expect(off.exitCode).toBe(1)
  expect(off.stderr).toContain("Turn on agent previews in Settings → Agents first.")

  env["WORKTABLE_MCP_PREVIEW"] = "1"
  const [addedAcme, addedNorthwind, refused] = await Promise.all([
    addAndApprove(acme, env),
    addAndApprove(northwind, env),
    addAndApprove(contoso, env),
  ])
  expect(addedAcme).toMatchObject({ exitCode: 0, approvals: 2 })
  expect(addedAcme.stdout).toContain("Added Acme for Codex and Claude Code.")
  expect(addedNorthwind).toMatchObject({ exitCode: 0, approvals: 2 })
  // A Worktable with previews off can't say which one it is: refused, and
  // the keys it minted are revoked there.
  expect(refused).toMatchObject({ exitCode: 1, approvals: 2 })
  expect(refused.stderr).toContain("Turn on agent previews in Contoso's Settings → Agents first.")
  const contosoTokens = (await (await fetch(`${contoso}/api/tokens`)).json()) as {
    tokens: Array<{ principal: { type: string }; revokedAt?: string | null }>
  }
  const minted = contosoTokens.tokens.filter((token) => token.principal.type === "agent")
  expect(minted).toHaveLength(2)
  expect(minted.every((token) => token.revokedAt)).toBe(true)

  const state = routerState(env)
  type Entry = { handle: string; name: string }
  const byName = (name: string) => state.worktables.find((entry: Entry) => entry.name === name) as Entry
  expect(state.worktables).toHaveLength(2)
  expect(byName("Acme")).toMatchObject({ kind: "self-hosted", address: `${acme}/mcp` })
  expect(byName("Northwind")).toMatchObject({ kind: "self-hosted", address: `${northwind}/mcp` })
  const [acmeHandle, northwindHandle] = [byName("Acme").handle, byName("Northwind").handle]
  expect(acmeHandle).not.toBe(northwindHandle)
  // Each program holds its own working key for each Worktable; none is in router.json.
  const keys = keyFile(env)
  expect(Object.keys(keys).sort()).toEqual(
    [
      `claude-code@${acmeHandle}`,
      `claude-code@${northwindHandle}`,
      `codex@${acmeHandle}`,
      `codex@${northwindHandle}`,
    ].sort()
  )
  expect(JSON.stringify(state)).not.toContain("wt_")
  const acmeState = await fetch(`${acme}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${keys[`codex@${acmeHandle}`]}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "worktable_state", arguments: {} } }),
  })
  expect(acmeState.status).toBe(200)

  expect((await runCli(["default", "northwind"], env)).stdout).toContain("Northwind is your Default Worktable.")
  const status = await runCli(["mcp", "status"], env)
  expect(status.stdout).toContain("Worktables:")
  expect(status.stdout).toContain(`@${acmeHandle}`)
  expect(status.stdout).toMatch(new RegExp(`Northwind\\s+@${northwindHandle}.*Default`))

  const removed = await runCli(["remove", `@${northwindHandle}`], env)
  expect(removed.exitCode).toBe(0)
  expect(routerState(env)).toMatchObject({ worktables: [{ handle: acmeHandle }] })
  expect(routerState(env).default).toBeUndefined()
  expect(Object.keys(keyFile(env)).sort()).toEqual([`claude-code@${acmeHandle}`, `codex@${acmeHandle}`])
}, 120_000)
