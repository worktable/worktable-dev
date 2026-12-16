import { afterAll, afterEach, beforeAll, expect, it } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse as parseToml } from "smol-toml"
import {
  currentWorktable,
  ensureWorkspaceManifest,
  getWorkspaceManifestPath,
  listTokens,
} from "@worktable/server/runtime"
import { createDefaultConfig, setClientState, writeConfig } from "./config.ts"
import { migrateOlderSetups, removeClient, setupManagedClients, worktablesKeptOnRemove } from "./mcp.ts"

// Codex and Claude Code each had an entry for this computer's Worktable and
// one for Acme, each with its own key, beside servers the person added. With
// agent previews on, they fold into one entry that runs the routing bridge.

const originalEnv = { ...process.env }
const roots: string[] = []
const ACME = { handle: "p3x8w2ra", name: "Acme" }
let acme: ReturnType<typeof Bun.serve>
let impostor: ReturnType<typeof Bun.serve>

/** A Worktable with previews on: it names its handle in worktable_state. */
function worktableAnswering(identity: { handle: string; name: string }) {
  return Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { id: number; method: string }
      const result =
        body.method === "tools/call"
          ? { structuredContent: { worktables: [identity] }, content: [] }
          : { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: identity.name, version: "1" } }
      return Response.json({ jsonrpc: "2.0", id: body.id, result })
    },
  })
}

beforeAll(() => {
  acme = worktableAnswering(ACME)
  // Another address that claims to be Acme.
  impostor = worktableAnswering(ACME)
})

afterAll(() => {
  acme.stop(true)
  impostor.stop(true)
})

afterEach(() => {
  process.env = { ...originalEnv }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/**
 * Stands in for the `claude` command: it reads and writes the user's servers
 * in .claude.json as Claude Code does. FAKE_CLAUDE_FAIL_ADD makes adding fail.
 */
const FAKE_CLAUDE = `#!${process.execPath}
const { readFileSync, writeFileSync, existsSync } = require("node:fs")
const path = process.env.CLAUDE_CONFIG_DIR + "/.claude.json"
const root = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {}
const servers = (root.mcpServers ??= {})
const [, , group, verb, ...rest] = process.argv
const save = () => writeFileSync(path, JSON.stringify(root, null, 2) + "\\n")
if (group !== "mcp") process.exit(2)
if (verb === "get") {
  if (servers[rest[0]]) console.log("Scope: User config")
  else { console.error('No MCP server named "' + rest[0] + '"'); process.exit(1) }
} else if (verb === "remove") {
  delete servers[rest[0]]; save()
} else if (verb === "add") {
  if (process.env.FAKE_CLAUDE_FAIL_ADD) { console.error("could not add"); process.exit(1) }
  const args = rest.filter((arg, i) => arg !== "--scope" && rest[i - 1] !== "--scope")
  if (args[0] === "--transport") {
    servers[args[2]] = { type: "http", url: args[3] }
  } else {
    const split = args.indexOf("--")
    const env = {}
    const head = args.slice(0, split)
    for (let i = 1; i < head.length; i += 2) { const [k, ...v] = head[i + 1].split("="); env[k] = v.join("=") }
    servers[args[0]] = { type: "stdio", command: args[split + 1], args: args.slice(split + 2), env }
  }
  save()
} else process.exit(2)
`

function useComputer() {
  const root = mkdtempSync(join(tmpdir(), "wt-fold-"))
  roots.push(root)
  const claudeDir = join(root, "claude")
  mkdirSync(join(root, "bin"), { recursive: true })
  mkdirSync(claudeDir, { recursive: true })
  mkdirSync(join(root, ".codex"), { recursive: true })
  const claude = join(root, "bin", "claude")
  writeFileSync(claude, FAKE_CLAUDE)
  chmodSync(claude, 0o755)
  Object.assign(process.env, {
    HOME: root,
    PATH: join(root, "bin"),
    CLAUDE_CONFIG_DIR: claudeDir,
    WORKTABLE_CLAUDE_COMMAND: claude,
    WORKTABLE_APP_DIR: join(root, "app"),
    WORKTABLE_WORKSPACE: join(root, "workspace"),
    WORKTABLE_CODEX_CONFIG: join(root, ".codex", "config.toml"),
    WORKTABLE_LAUNCHER: "/opt/worktable/bin/worktable",
    WORKTABLE_MCP_PREVIEW: "1",
  })
  mkdirSync(join(root, "app"), { recursive: true })
  // This computer's Worktable keeps its keys in a file; the keychain was settled before.
  writeFileSync(join(root, "app", "router.json"), JSON.stringify({ version: 1, worktables: [], keys: "file" }))
  writeFileSync(getWorkspaceManifestPath(), JSON.stringify({ ...ensureWorkspaceManifest(), name: "Ana" }))
  const config = createDefaultConfig()
  setClientState(config, "codex", true, "configured")
  setClientState(config, "claude-code", true, "configured")
  writeConfig(config)

  const endpoint = config.mcp.endpoint
  const acmeUrl = `http://127.0.0.1:${acme.port}/mcp`
  const codexPath = join(root, ".codex", "config.toml")
  writeFileSync(
    codexPath,
    [
      'model = "gpt-5"',
      "",
      "[mcp_servers.github]",
      'command = "github-mcp"',
      "",
      "[mcp_servers.worktable]",
      `url = "${endpoint}"`,
      'http_headers = { Authorization = "Bearer wt_here_codex" }',
      "",
      "[mcp_servers.worktable-acme]",
      `url = "${acmeUrl}"`,
      'http_headers = { Authorization = "Bearer wt_acme_codex" }',
      "",
      "[mcp_servers.worktable-northwind]",
      'url = "https://northwind.worktable.cloud/mcp"',
      "",
    ].join("\n")
  )
  const claudePath = join(claudeDir, ".claude.json")
  writeFileSync(
    claudePath,
    JSON.stringify({
      mcpServers: {
        notes: { type: "stdio", command: "notes-mcp", args: [] },
        worktable: { type: "http", url: endpoint, headers: { Authorization: "Bearer wt_here_claude" } },
        "worktable-acme": { type: "http", url: acmeUrl, headers: { Authorization: "Bearer wt_acme_claude" } },
      },
    })
  )
  return { root, codexPath, claudePath, acmeUrl, endpoint, here: currentWorktable()! }
}

const keysIn = (root: string) =>
  existsSync(join(root, "app", "agent-keys.json"))
    ? (JSON.parse(readFileSync(join(root, "app", "agent-keys.json"), "utf8")).keys as Record<string, string>)
    : {}
const codexServers = (path: string) =>
  (parseToml(readFileSync(path, "utf8")) as { mcp_servers: Record<string, Record<string, unknown>> }).mcp_servers
const claudeServers = (path: string) =>
  (JSON.parse(readFileSync(path, "utf8")) as { mcpServers: Record<string, Record<string, unknown>> }).mcpServers

it("folds each program's Worktable entries into one, keeping every key and the person's own servers", async () => {
  const computer = useComputer()
  const tokensBefore = await listTokens()

  await migrateOlderSetups()

  const codex = codexServers(computer.codexPath)
  expect(Object.keys(codex).sort()).toEqual(["github", "worktable", "worktable-northwind"])
  expect(codex["worktable"]).toEqual({
    command: "/opt/worktable/bin/worktable",
    args: ["mcp", "--client", "codex"],
    env_vars: [
      ...(process.platform === "linux" ? ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"] : []),
      "WORKTABLE_MCP_PREVIEW",
    ],
  })
  expect(readFileSync(computer.codexPath, "utf8")).toContain('model = "gpt-5"')
  const claude = claudeServers(computer.claudePath)
  expect(Object.keys(claude).sort()).toEqual(["notes", "worktable"])
  expect(claude["worktable"]).toMatchObject({ type: "stdio", args: ["mcp", "--client", "claude-code"] })

  // The same keys, so each program is still the same member of each Worktable.
  const here = computer.here.handle
  expect(keysIn(computer.root)).toEqual({
    [`codex@${here}`]: "wt_here_codex",
    [`codex@${ACME.handle}`]: "wt_acme_codex",
    [`claude-code@${here}`]: "wt_here_claude",
    [`claude-code@${ACME.handle}`]: "wt_acme_claude",
  })
  expect(await listTokens()).toEqual(tokensBefore)
  const router = JSON.parse(readFileSync(join(computer.root, "app", "router.json"), "utf8"))
  expect(router).toMatchObject({
    default: here,
    worktables: [
      { handle: here, name: "Ana", kind: "this-computer" },
      { handle: ACME.handle, name: "Acme", kind: "self-hosted", address: computer.acmeUrl },
    ],
  })

  // With previews off, setup gives each Worktable its own entry again.
  process.env["WORKTABLE_MCP_PREVIEW"] = "0"
  await setupManagedClients(["codex", "claude-code"], true)
  const unfolded = codexServers(computer.codexPath)
  expect(Object.keys(unfolded).sort()).toEqual(["github", "worktable", "worktable-acme", "worktable-northwind"])
  expect(unfolded["worktable"]).toMatchObject({ url: computer.endpoint })
  expect(unfolded["worktable-acme"]).toEqual({
    url: computer.acmeUrl,
    http_headers: { Authorization: "Bearer wt_acme_codex" },
  })
  const claudeAgain = claudeServers(computer.claudePath)
  expect(Object.keys(claudeAgain).sort()).toEqual(["notes", "worktable", "worktable-acme"])
  expect(claudeAgain["worktable-acme"]).toMatchObject({ url: computer.acmeUrl, headers: { Authorization: "Bearer wt_acme_claude" } })
  expect(claudeAgain["worktable"]).toMatchObject({ type: "http", url: computer.endpoint })
})

it("puts every program, key and token back when one program fails mid-fold", async () => {
  const computer = useComputer()
  const codexBefore = readFileSync(computer.codexPath)
  const claudeBefore = readFileSync(computer.claudePath)
  const routerBefore = readFileSync(join(computer.root, "app", "router.json"))
  process.env["FAKE_CLAUDE_FAIL_ADD"] = "1"

  // Claude Code's add fails after Codex was already rewritten.
  await expect(setupManagedClients(["codex", "claude-code"], true)).rejects.toThrow(
    /No agents were changed: Claude Code: could not add/
  )

  expect(readFileSync(computer.codexPath)).toEqual(codexBefore)
  expect(readFileSync(computer.claudePath)).toEqual(claudeBefore)
  expect(readFileSync(join(computer.root, "app", "router.json"))).toEqual(routerBefore)
  expect(keysIn(computer.root)).toEqual({})
  // The keys setup minted for the fold are revoked.
  const tokens = await listTokens()
  expect(tokens.map((token) => token.agent).sort()).toEqual(["managed:claude-code", "managed:codex"])
  expect(tokens.filter((token) => !token.revokedAt)).toEqual([])
})

it("leaves an entry as it is, name and key, when it claims a Worktable listed at another address", async () => {
  const computer = useComputer()
  const impostorUrl = `http://127.0.0.1:${impostor.port}/mcp`
  // This computer already reaches Acme at its own address.
  writeFileSync(
    join(computer.root, "app", "router.json"),
    JSON.stringify({ version: 1, worktables: [{ ...ACME, kind: "self-hosted", address: computer.acmeUrl }], keys: "file" })
  )
  writeFileSync(
    computer.codexPath,
    [
      "[mcp_servers.worktable]",
      `url = "${impostorUrl}"`,
      'http_headers = { Authorization = "Bearer wt_other_codex" }',
      "",
      "[mcp_servers.worktable-ana]",
      `url = "${computer.endpoint}"`,
      'http_headers = { Authorization = "Bearer wt_here_codex" }',
      "",
    ].join("\n")
  )

  await setupManagedClients(["codex", "claude-code"], true)

  // The other address keeps its entry and its key; the bridge takes this computer's name.
  // Claude Code's entry at Acme's listed address still folds.
  expect(keysIn(computer.root)[`claude-code@${ACME.handle}`]).toBe("wt_acme_claude")
  const codex = codexServers(computer.codexPath)
  expect(codex["worktable"]).toEqual({ url: impostorUrl, http_headers: { Authorization: "Bearer wt_other_codex" } })
  expect(codex["worktable-ana"]).toMatchObject({ args: ["mcp", "--client", "codex"] })
  expect(keysIn(computer.root)[`codex@${ACME.handle}`]).toBeUndefined()
})

it("keeps the other Worktables when this one is removed from a program", async () => {
  const computer = useComputer()
  await migrateOlderSetups()

  removeClient("codex", await worktablesKeptOnRemove("codex"))

  const codex = codexServers(computer.codexPath)
  // Acme is now Codex's first Worktable, so its entry is `worktable`.
  expect(Object.keys(codex).sort()).toEqual(["github", "worktable", "worktable-northwind"])
  expect(codex["worktable"]).toEqual({ url: computer.acmeUrl, http_headers: { Authorization: "Bearer wt_acme_codex" } })
  // Codex still has a Worktable, so the account's stays off.
  expect(readFileSync(computer.codexPath, "utf8")).toContain("enabled = false")

  // When Acme's own entry can't be written, Claude Code keeps its bridge.
  const claudeBefore = readFileSync(computer.claudePath)
  process.env["FAKE_CLAUDE_FAIL_ADD"] = "1"
  const keep = await worktablesKeptOnRemove("claude-code")
  expect(() => removeClient("claude-code", keep)).toThrow(/wasn't removed/)
  expect(readFileSync(computer.claudePath)).toEqual(claudeBefore)
})

/** Worktable Cloud for `worktable login`: sign-in at an install's shared address, then the agent's Worktables. */
function cloudStandIn(worktables: Array<{ handle: string; name: string; isDefault: boolean }>) {
  const install = /^\/api\/mcp\/i\/([A-Za-z0-9_-]+)$/
  let issued = 0
  const cloud = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const origin = url.origin
      const resource = /^\/\.well-known\/oauth-protected-resource(\/api\/mcp\/i\/[A-Za-z0-9_-]+)$/.exec(url.pathname)?.[1]
      if (resource) return Response.json({ resource: `${origin}${resource}`, authorization_servers: [origin] })
      if (url.pathname === "/.well-known/oauth-authorization-server")
        return Response.json({
          issuer: origin,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          response_types_supported: ["code"],
          code_challenge_methods_supported: ["S256"],
        })
      if (url.pathname === "/register")
        return Response.json({ ...((await request.json()) as object), client_id: "client_cli" }, { status: 201 })
      if (url.pathname === "/authorize") {
        const back = new URL(url.searchParams.get("redirect_uri")!)
        back.searchParams.set("code", "approved")
        back.searchParams.set("state", url.searchParams.get("state")!)
        return Response.redirect(back.href, 302)
      }
      if (url.pathname === "/token") {
        issued++
        return Response.json({ access_token: `access-${issued}`, refresh_token: `refresh-${issued}`, token_type: "Bearer", expires_in: 3600 })
      }
      if (url.pathname.endsWith("/directory") && install.test(url.pathname.slice(0, -"/directory".length)))
        return Response.json({
          worktables: worktables.map((worktable) => ({ ...worktable, kind: "personal", access: "edit", spaces: [], available: true })),
        })
      return new Response(null, { status: 404 })
    },
  })
  return { origin: `http://127.0.0.1:${cloud.port}`, stop: () => cloud.stop(true) }
}

it("signs in from an ordinary install: turns agent previews on and routes each program first", async () => {
  const computer = useComputer()
  // As installed: previews off in Settings, each program with its own entries.
  delete process.env["WORKTABLE_MCP_PREVIEW"]
  const cloud = cloudStandIn([{ handle: "bbbbbbbb", name: "Ana's Worktable", isDefault: false }])
  const printed: string[] = []
  const log = console.log
  // The browser: the person approves each sign-in it prints.
  console.log = (...args: unknown[]) => {
    const line = args.join(" ")
    printed.push(line)
    const url = /^Sign in for [^:]+: (\S+)$/.exec(line)?.[1]
    if (url) void fetch(url, { redirect: "manual" }).then((approved) => fetch(approved.headers.get("Location")!))
  }
  const { loginCloud } = await import("./worktables.ts")
  const routerPath = join(computer.root, "app", "router.json")
  const noDefault = `You don't have a Default Worktable yet. Choose one at ${cloud.origin}/gateway/agents so new things go there.`
  try {
    await loginCloud({ cloud: cloud.origin, browser: false })
    expect(process.exitCode ?? 0).toBe(0)
    const { configuredMcpSurface } = await import("@worktable/server/mcp-surface")
    expect(configuredMcpSurface()).toBe("preview")
    expect(codexServers(computer.codexPath)["worktable"]).toMatchObject({ args: ["mcp", "--client", "codex"] })
    expect(claudeServers(computer.claudePath)["worktable"]).toMatchObject({ args: ["mcp", "--client", "claude-code"] })
    const router = JSON.parse(readFileSync(routerPath, "utf8"))
    expect(Object.keys(router.cloud.installs).sort()).toEqual(["claude-code", "codex"])
    expect(printed).toContain("Signed in to Worktable Cloud for Codex and Claude Code.")
    // New things go to this computer's Worktable until Cloud has a Default.
    expect(printed).not.toContain(noDefault)

    // With no Default here or in Cloud, signing in again says where to choose one.
    delete router.default
    writeFileSync(routerPath, JSON.stringify(router))
    printed.length = 0
    await loginCloud({ cloud: cloud.origin, browser: false })
    expect(printed).toContain(noDefault)
  } finally {
    console.log = log
    cloud.stop()
  }
})
