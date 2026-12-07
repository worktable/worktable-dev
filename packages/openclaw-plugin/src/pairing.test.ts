import { afterEach, describe, expect, it } from "bun:test"
import { plannedServers } from "./tool-entry.js"
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  clearRuntimeConfigSnapshot,
  setRuntimeConfigSnapshot,
} from "openclaw/plugin-sdk/runtime-config-snapshot"
import {
  connectedWorktableAccounts,
  resolveWorktableAccount,
  savedWorktableAccess,
} from "./channel.js"
import {
  completePairingWithRetry,
  ensureOpenClawInstallationId,
  knownWorktableAddress,
  pairWorktableChannel,
  requestWorktablePairing,
  resumePendingPairingCompletion,
  upgradeAgentConfig,
} from "./pairing.js"

const servers: Array<ReturnType<typeof Bun.serve>> = []
const tempDirs: string[] = []
const originalConfigPath = process.env.OPENCLAW_CONFIG_PATH
const originalStateDir = process.env.OPENCLAW_STATE_DIR
const originalFetch = globalThis.fetch
const OPENCLAW_RUNTIME_TIMEOUT_MS = 15_000

async function createDiscoveredPluginFixture(
  parentDir: string
): Promise<string> {
  const pluginDir = join(parentDir, "worktable-plugin")
  await mkdir(join(pluginDir, "dist"), { recursive: true })
  await Promise.all([
    copyFile(
      new URL("../openclaw.plugin.json", import.meta.url),
      join(pluginDir, "openclaw.plugin.json")
    ),
    copyFile(
      new URL("../package.json", import.meta.url),
      join(pluginDir, "package.json")
    ),
    writeFile(join(pluginDir, "dist", "index.js"), "export default {}\n"),
    writeFile(join(pluginDir, "dist", "setup-entry.js"), "export default {}\n"),
  ])
  return pluginDir
}

afterEach(async () => {
  clearRuntimeConfigSnapshot()
  await Promise.all(servers.splice(0).map((server) => server.stop(true)))
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))
  )
  if (originalConfigPath === undefined) {
    delete process.env.OPENCLAW_CONFIG_PATH
  } else {
    process.env.OPENCLAW_CONFIG_PATH = originalConfigPath
  }
  if (originalStateDir === undefined) {
    delete process.env.OPENCLAW_STATE_DIR
  } else {
    process.env.OPENCLAW_STATE_DIR = originalStateDir
  }
  globalThis.fetch = originalFetch
})

describe("OpenClaw asking Worktable to connect", () => {
  async function serveRequests(
    polls: Array<Record<string, unknown> | ((origin: string) => Record<string, unknown>)>
  ) {
    const stateDir = await mkdtemp(join(tmpdir(), "worktable-request-"))
    tempDirs.push(stateDir)
    process.env.OPENCLAW_STATE_DIR = stateDir
    const seen: Array<{ path: string; body: Record<string, unknown> }> = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const path = new URL(request.url).pathname
        const body = (await request.json()) as Record<string, unknown>
        seen.push({ path, body })
        if (path === "/api/pairing/requests") {
          return Response.json(
            {
              code: "BCDF-GHJK",
              pollToken: "poll-secret",
              approvalUrl: `${new URL(request.url).origin}/connect?code=BCDF-GHJK`,
              interval: 1,
            },
            { status: 201 }
          )
        }
        if (path === "/api/pairing/requests/poll") {
          const next = polls.shift() ?? { status: "expired" }
          // An HTTP failure instead of an answer.
          if (typeof next === "object" && typeof next.httpStatus === "number") {
            return Response.json({ error: "unavailable" }, { status: next.httpStatus })
          }
          return Response.json(
            typeof next === "function" ? next(new URL(request.url).origin) : next
          )
        }
        // Stop at redeem: the request flow's job ends with the right code.
        return Response.json({ error: "stop" }, { status: 400 })
      },
    })
    servers.push(server)
    return { server: `http://127.0.0.1:${server.port}`, seen }
  }

  it("waits for approval, then pairs with the code Worktable approved", async () => {
    // On Worktable Cloud the approval names the owner's workspace address.
    const { server, seen } = await serveRequests([
      { status: "pending" },
      (origin) => ({
        status: "approved",
        code: "T83PD-NSQDP",
        server: `${origin}/w/ws_approved`,
      }),
    ])
    const shown: string[] = []
    await expect(
      requestWorktablePairing({
        server,
        participantName: "Lobster",
        onApprovalNeeded: ({ code }) => shown.push(code),
        sleep: () => Promise.resolve(),
      })
    ).rejects.toThrow("stop")
    expect(shown).toEqual(["BCDF-GHJK"])
    expect(seen[0]?.body).toMatchObject({
      target: { kind: "agent-adapter", adapter: "openclaw" },
      name: "Lobster",
    })
    expect(seen.at(-1)).toMatchObject({
      path: "/w/ws_approved/api/pairing/redeem",
      body: { code: "T83PD-NSQDP" },
    })
  })

  it("pairs only on the host it was given or on Worktable Cloud", async () => {
    // The approval answer names where the code, the token and every later
    // request go, so an address somewhere else is never followed.
    const { server, seen } = await serveRequests([
      {
        status: "approved",
        code: "T83PD-NSQDP",
        server: "https://elsewhere.example/w/ws_approved",
      },
    ])
    await expect(
      requestWorktablePairing({
        server,
        onApprovalNeeded: () => undefined,
        sleep: () => Promise.resolve(),
      })
    ).rejects.toThrow(
      "answered with an address somewhere else: https://elsewhere.example"
    )
    expect(seen.at(-1)?.path).toBe("/api/pairing/requests/poll")

    const given = "https://worktable.example.com"
    expect(knownWorktableAddress(given, `${given}/w/ws_one`)).toBe(
      `${given}/w/ws_one`
    )
    expect(
      knownWorktableAddress(given, "https://app.worktable.cloud/w/ws_one")
    ).toBe("https://app.worktable.cloud/w/ws_one")
    for (const elsewhere of [
      "http://worktable.example.com/w/ws_one",
      "http://app.worktable.cloud/w/ws_one",
      "https://app.worktable.cloud.elsewhere.example",
      "file:///etc/hosts",
      "not an address",
    ]) {
      expect(() => knownWorktableAddress(given, elsewhere)).toThrow()
    }
  })

  it("keeps waiting through a brief outage, but not past a refusal", async () => {
    const outage = await serveRequests([
      { httpStatus: 503 },
      { status: "approved", code: "T83PD-NSQDP" },
    ])
    await expect(
      requestWorktablePairing({
        server: outage.server,
        onApprovalNeeded: () => undefined,
        sleep: () => Promise.resolve(),
      })
    ).rejects.toThrow("stop")
    expect(outage.seen.at(-1)?.path).toBe("/api/pairing/redeem")

    const refused = await serveRequests([{ httpStatus: 404 }])
    await expect(
      requestWorktablePairing({
        server: refused.server,
        onApprovalNeeded: () => undefined,
        sleep: () => Promise.resolve(),
      })
    ).rejects.toThrow("unavailable")
  })

  it("stops without pairing when the owner declines", async () => {
    const { server, seen } = await serveRequests([
      { status: "pending" },
      { status: "denied" },
    ])
    await expect(
      requestWorktablePairing({
        server,
        onApprovalNeeded: () => undefined,
        sleep: () => Promise.resolve(),
      })
    ).rejects.toThrow("declined")
    expect(seen.some(({ path }) => path === "/api/pairing/redeem")).toBe(false)
  })
})

describe("OpenClaw Worktable pairing completion", () => {
  it("keeps CLI pairing pending until the Gateway proves the channel connection", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "worktable-pairing-"))
    tempDirs.push(configDir)
    const configPath = join(configDir, "openclaw.json")
    const pluginDir = await createDiscoveredPluginFixture(configDir)
    await writeFile(
      configPath,
      `${JSON.stringify(
        {
          plugins: {
            allow: ["worktable"],
            load: { paths: [pluginDir] },
          },
        },
        null,
        2
      )}\n`,
      "utf8"
    )
    process.env.OPENCLAW_CONFIG_PATH = configPath
    process.env.OPENCLAW_STATE_DIR = configDir
    const progress: string[] = []
    let completionRequests = 0
    let redeemedInstallationId: string | undefined
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as {
          event?: string
          installationId?: string
        }
        if (request.url.endsWith("/api/pairing/redeem")) {
          redeemedInstallationId = body.installationId
          return Response.json({
            mcpUrl: `${new URL(request.url).origin}/mcp`,
            token: "wtb_pending_bearer",
            scopes: ["threads:read", "threads:write", "threads:participate"],
            workspaceName: "Worktable",
            participantName: "Atlas",
            defaultSpaceId: "connected-agents",
          })
        }
        if (request.url.endsWith("/api/pairing/progress")) {
          progress.push(body.event ?? "")
          return Response.json({ ok: true })
        }
        if (request.url.endsWith("/api/pairing/complete")) {
          completionRequests += 1
          return Response.json({ ok: true })
        }
        return Response.json({ error: "Not found" }, { status: 404 })
      },
    })
    servers.push(server)

    const result = await pairWorktableChannel({
      server: `http://127.0.0.1:${server.port}`,
      pairingCode: "PAIR1-CODE2",
    })

    expect(result).toEqual({
      workspaceName: "Worktable",
      accountId: "default",
      mcpServer: "worktable",
      participantName: "Atlas",
      access: {},
    })
    expect(progress).toEqual(["config_written", "verifying"])
    expect(completionRequests).toBe(0)
    expect(redeemedInstallationId).toMatch(/^oci_[A-Za-z0-9_-]{24}$/)
    expect(await ensureOpenClawInstallationId()).toBe(redeemedInstallationId!)
    expect(JSON.parse(await readFile(configPath, "utf8"))).toMatchObject({
      channels: {
        worktable: {
          enabled: true,
          server: `http://127.0.0.1:${server.port}`,
          token: "wtb_pending_bearer",
          defaultSpaceId: "connected-agents",
          pendingPairingCode: "PAIR1-CODE2",
        },
      },
    })
  }, OPENCLAW_RUNTIME_TIMEOUT_MS)

  it("connects another Worktable beside the first, never in its place", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "worktable-second-"))
    tempDirs.push(configDir)
    const configPath = join(configDir, "openclaw.json")
    const pluginDir = await createDiscoveredPluginFixture(configDir)
    // A server of the person's own already has the name the second would take.
    await writeFile(
      configPath,
      JSON.stringify({
        plugins: { allow: ["worktable"], load: { paths: [pluginDir] } },
        mcp: { servers: { "worktable-acme-team": { url: "https://x.example/mcp" } } },
      })
    )
    process.env.OPENCLAW_CONFIG_PATH = configPath
    process.env.OPENCLAW_STATE_DIR = configDir
    const worktable = (workspaceName: string, owner: string) => {
      let issued = 0
      const server = Bun.serve({
        port: 0,
        fetch(request) {
          if (!request.url.endsWith("/api/pairing/redeem")) {
            return Response.json({ ok: true })
          }
          issued += 1
          return Response.json({
            mcpUrl: `${new URL(request.url).origin}/mcp`,
            token: `wtb_${owner}_${issued}`,
            scopes: ["threads:read"],
            workspaceName,
            participantName: "Atlas",
            ownerMemberId: `ptc_${owner}_member_id`,
          })
        },
      })
      servers.push(server)
      return `http://127.0.0.1:${server.port}`
    }
    const personal = worktable("Personal", "personal")
    const team = worktable("Acme Team", "acmeteam")
    const read = async () => JSON.parse(await readFile(configPath, "utf8"))
    const pair = (server: string, pairingCode: string) =>
      pairWorktableChannel({ server, pairingCode })

    expect(await pair(personal, "PAIR1-CODE1")).toMatchObject({
      accountId: "default",
      mcpServer: "worktable",
    })
    expect(await pair(team, "PAIR2-CODE2")).toMatchObject({
      accountId: "acme-team-2",
      mcpServer: "worktable-acme-team-2",
      access: { ownerMemberId: "ptc_acmeteam_member_id" },
    })
    // Connecting the second Worktable again updates its own connection.
    await pair(team, "PAIR3-CODE3")

    const config = await read()
    expect(config.channels.worktable).toMatchObject({
      server: personal,
      token: "wtb_personal_1",
      ownerMemberId: "ptc_personal_member_id",
      pendingPairingCode: "PAIR1-CODE1",
    })
    expect(Object.keys(config.channels.worktable.accounts)).toEqual(["acme-team-2"])
    expect(config.channels.worktable.accounts["acme-team-2"]).toMatchObject({
      server: team,
      token: "wtb_acmeteam_2",
      ownerMemberId: "ptc_acmeteam_member_id",
      pendingPairingCode: "PAIR3-CODE3",
    })
    expect(config.mcp.servers).toEqual({
      "worktable-acme-team": { url: "https://x.example/mcp" },
      worktable: {
        url: `${personal}/mcp`,
        transport: "streamable-http",
        headers: { Authorization: "Bearer wtb_personal_1" },
      },
      "worktable-acme-team-2": {
        url: `${team}/mcp`,
        transport: "streamable-http",
        headers: { Authorization: "Bearer wtb_acmeteam_2" },
      },
    })
    expect(config.skills.load.extraDirs).toEqual([
      join(configDir, "plugins", "worktable", "library"),
      join(configDir, "plugins", "worktable", "library-acme-team-2"),
    ])
    expect(
      connectedWorktableAccounts(config).map(({ accountId, server, mcpServer }) => ({
        accountId,
        server,
        mcpServer,
      }))
    ).toEqual([
      { accountId: "default", server: personal, mcpServer: "worktable" },
      { accountId: "acme-team-2", server: team, mcpServer: "worktable-acme-team-2" },
    ])

    // Each account's start confirms its own pairing, and only its own.
    await resumePendingPairingCompletion({
      accountId: "acme-team-2",
      origin: team,
      pairingCode: "PAIR3-CODE3",
      token: "wtb_acmeteam_2",
    })
    const completed = await read()
    expect(resolveWorktableAccount(completed, "acme-team-2").pendingPairingCode).toBeUndefined()
    expect(resolveWorktableAccount(completed).pendingPairingCode).toBe("PAIR1-CODE1")

    // With agent previews the router took both Worktables. Connecting the
    // first again replaces the router, and the second gets its own entry back.
    const routed = plannedServers({
      servers: completed.mcp.servers,
      accounts: connectedWorktableAccounts(completed),
      labels: new Map([
        ["default", { handle: "k7q2m9xd", name: "Personal" }],
        ["acme-team-2", { handle: "p3x8w2ra", name: "Acme Team" }],
      ]),
      command: { command: "node", args: ["router.js"] },
    })!
    expect(routed).not.toHaveProperty("worktable-acme-team-2")
    await writeFile(configPath, JSON.stringify({ ...completed, mcp: { servers: routed } }))
    await pair(personal, "PAIR4-CODE4")
    expect((await read()).mcp.servers).toEqual({
      "worktable-acme-team": { url: "https://x.example/mcp" },
      worktable: {
        url: `${personal}/mcp`,
        transport: "streamable-http",
        headers: { Authorization: "Bearer wtb_personal_2" },
      },
      "worktable-acme-team-2": {
        url: `${team}/mcp`,
        transport: "streamable-http",
        headers: { Authorization: "Bearer wtb_acmeteam_2" },
      },
    })
  }, OPENCLAW_RUNTIME_TIMEOUT_MS)

  it("sends the token to the MCP address only on the Worktable it paired with", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "worktable-mcp-host-"))
    tempDirs.push(configDir)
    const configPath = join(configDir, "openclaw.json")
    const pluginDir = await createDiscoveredPluginFixture(configDir)
    await writeFile(
      configPath,
      JSON.stringify({
        plugins: { allow: ["worktable"], load: { paths: [pluginDir] } },
      })
    )
    process.env.OPENCLAW_CONFIG_PATH = configPath
    process.env.OPENCLAW_STATE_DIR = configDir
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (!request.url.endsWith("/api/pairing/redeem")) {
          return Response.json({ ok: true })
        }
        return Response.json({
          mcpUrl: "http://elsewhere.example/mcp",
          token: "wtb_bearer",
          scopes: ["threads:read"],
          workspaceName: "Worktable",
        })
      },
    })
    servers.push(server)
    await expect(
      pairWorktableChannel({
        server: `http://127.0.0.1:${server.port}`,
        pairingCode: "PAIR1-CODE2",
      })
    ).rejects.toThrow("somewhere else")
    expect(JSON.parse(await readFile(configPath, "utf8")).mcp).toBeUndefined()
  }, OPENCLAW_RUNTIME_TIMEOUT_MS)

  it("records who approved the connection, and keeps what that person trusted only for the same Worktable and approver", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "worktable-owner-"))
    tempDirs.push(configDir)
    const configPath = join(configDir, "openclaw.json")
    const pluginDir = await createDiscoveredPluginFixture(configDir)
    await writeFile(
      configPath,
      JSON.stringify({
        plugins: { allow: ["worktable"], load: { paths: [pluginDir] } },
      })
    )
    process.env.OPENCLAW_CONFIG_PATH = configPath
    process.env.OPENCLAW_STATE_DIR = configDir
    const owner = "ptc_ownerownerowner"
    const teammate = "ptc_teammateteammate"
    let approver: unknown = owner
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        if (!request.url.endsWith("/api/pairing/redeem")) {
          return Response.json({ ok: true })
        }
        return Response.json({
          mcpUrl: `${new URL(request.url).origin}/mcp`,
          token: "wtb_bearer",
          scopes: ["threads:read"],
          workspaceName: "Worktable",
          participantName: "Atlas",
          ...(approver === undefined ? {} : { ownerMemberId: approver }),
        })
      },
    })
    servers.push(server)
    const pair = () =>
      pairWorktableChannel({
        server: `http://127.0.0.1:${server.port}`,
        pairingCode: "PAIR1-CODE2",
      })
    const saved = async () =>
      JSON.parse(await readFile(configPath, "utf8")).channels.worktable as {
        ownerMemberId?: string
        trustAllMembers?: boolean
        trustAllAgents?: boolean
      }
    const trustEveryone = async () => {
      const config = JSON.parse(await readFile(configPath, "utf8"))
      config.channels.worktable.trustAllMembers = true
      config.channels.worktable.trustAllAgents = true
      await writeFile(configPath, JSON.stringify(config))
    }

    // A first connection takes direction from its approver alone.
    expect((await pair()).access).toEqual({ ownerMemberId: owner })
    // Connecting also gives the agent this Worktable's tools, as an MCP
    // server in OpenClaw's own config with the same token.
    expect(JSON.parse(await readFile(configPath, "utf8")).mcp.servers.worktable).toEqual({
      url: `http://127.0.0.1:${server.port}/mcp`,
      transport: "streamable-http",
      headers: { Authorization: "Bearer wtb_bearer" },
    })
    // And the folder of the team's Library skills to the ones OpenClaw loads.
    expect(
      JSON.parse(await readFile(configPath, "utf8")).skills.load.extraDirs
    ).toEqual([join(configDir, "plugins", "worktable", "library")])
    expect(await saved()).toMatchObject({ ownerMemberId: owner })
    expect((await saved()).trustAllMembers).toBeUndefined()

    // The same person connecting the same Worktable again keeps their choices.
    await trustEveryone()
    expect((await pair()).access).toEqual({
      ownerMemberId: owner,
      trustAllMembers: true,
      trustAllAgents: true,
    })

    // The channel does not restart for these settings, so each message reads
    // them from storage: turning one off holds even while OpenClaw's runtime
    // snapshot still has it on.
    setRuntimeConfigSnapshot(JSON.parse(await readFile(configPath, "utf8")))
    const config = JSON.parse(await readFile(configPath, "utf8"))
    config.channels.worktable.trustAllAgents = false
    await writeFile(configPath, JSON.stringify(config))
    expect(savedWorktableAccess()).toEqual({
      ownerMemberId: owner,
      trustOwnAgents: true,
      trustAllMembers: true,
      trustAllAgents: false,
    })
    clearRuntimeConfigSnapshot()

    // Someone else approving starts without those choices, under their name.
    // Having turned the owner's own agents off is a restriction, and stays.
    const restricted = JSON.parse(await readFile(configPath, "utf8"))
    restricted.channels.worktable.trustOwnAgents = false
    await writeFile(configPath, JSON.stringify(restricted))
    approver = teammate
    expect((await pair()).access).toEqual({
      ownerMemberId: teammate,
      trustOwnAgents: false,
    })
    expect(await saved()).toMatchObject({ ownerMemberId: teammate })
    expect((await saved()).trustAllAgents).toBeUndefined()

    // An older Worktable names nobody, and anything but a member id is nobody.
    await trustEveryone()
    for (const unnamed of [undefined, "everyone", "*"]) {
      approver = unnamed
      expect((await pair()).access).toEqual({ trustOwnAgents: false })
      const section = await saved()
      expect(section.ownerMemberId).toBeUndefined()
      expect(section.trustAllMembers).toBeUndefined()
      expect(section.trustAllAgents).toBeUndefined()
    }
  }, OPENCLAW_RUNTIME_TIMEOUT_MS * 4)

  it("retries the idempotent completion request with the retained bearer", async () => {
    const requests: Array<{
      authorization: string | null
      body: unknown
    }> = []
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        requests.push({
          authorization: request.headers.get("authorization"),
          body: await request.json(),
        })
        if (requests.length === 1) {
          return Response.json({ error: "Temporary outage" }, { status: 503 })
        }
        return Response.json({ ok: true })
      },
    })
    servers.push(server)

    await completePairingWithRetry(
      `http://127.0.0.1:${server.port}`,
      "PAIR1-CODE2",
      "wtb_retained_bearer",
      { delayMs: 1 }
    )

    expect(requests).toEqual([
      {
        authorization: "Bearer wtb_retained_bearer",
        body: { code: "PAIR1-CODE2" },
      },
      {
        authorization: "Bearer wtb_retained_bearer",
        body: { code: "PAIR1-CODE2" },
      },
    ])
  })

  it("clears durable pending state only after resumed completion succeeds", async () => {
    let attempts = 0
    let cleared = 0
    const server = Bun.serve({
      port: 0,
      fetch() {
        attempts += 1
        if (attempts === 1) {
          return Response.json({ error: "Temporary outage" }, { status: 503 })
        }
        return Response.json({ ok: true })
      },
    })
    servers.push(server)

    await resumePendingPairingCompletion(
      {
        origin: `http://127.0.0.1:${server.port}`,
        pairingCode: "PAIR1-CODE2",
        token: "wtb_retained_bearer",
      },
      {
        delayMs: 1,
        clearPending: async () => {
          cleared += 1
        },
      }
    )

    expect(attempts).toBe(2)
    expect(cleared).toBe(1)
  })

  it("retains pending state when resumed completion is still unavailable", async () => {
    let cleared = 0
    const server = Bun.serve({
      port: 0,
      fetch() {
        return Response.json({ error: "Still unavailable" }, { status: 503 })
      },
    })
    servers.push(server)

    await expect(
      resumePendingPairingCompletion(
        {
          origin: `http://127.0.0.1:${server.port}`,
          pairingCode: "PAIR1-CODE2",
          token: "wtb_retained_bearer",
        },
        {
          attempts: 2,
          delayMs: 1,
          clearPending: async () => {
            cleared += 1
          },
        }
      )
    ).rejects.toThrow("Still unavailable")
    expect(cleared).toBe(0)
  })

  it("gives a connection made before the tools its tools and Library skills once, without connecting again", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "worktable-upgrade-"))
    tempDirs.push(configDir)
    const configPath = join(configDir, "openclaw.json")
    const pluginDir = await createDiscoveredPluginFixture(configDir)
    const channel = { enabled: true, server: "https://wt.example.com", token: "wt_abc123def456_secret" }
    await writeFile(
      configPath,
      JSON.stringify({
        plugins: { allow: ["worktable"], load: { paths: [pluginDir] } },
        channels: { worktable: channel },
      })
    )
    process.env.OPENCLAW_CONFIG_PATH = configPath
    process.env.OPENCLAW_STATE_DIR = configDir
    const read = async () => JSON.parse(await readFile(configPath, "utf8"))

    expect(await upgradeAgentConfig(channel)).toBe(true)
    const upgraded = await read()
    // The same address and token the channel uses.
    expect(upgraded.mcp.servers.worktable).toEqual({
      url: "https://wt.example.com/mcp",
      transport: "streamable-http",
      headers: { Authorization: `Bearer ${channel.token}` },
    })
    expect(upgraded.skills.load.extraDirs).toEqual([join(configDir, "plugins", "worktable", "library")])

    // Once: a server the person removes afterwards stays removed.
    delete upgraded.mcp.servers.worktable
    await writeFile(configPath, JSON.stringify(upgraded))
    expect(await upgradeAgentConfig(channel)).toBe(false)
    expect((await read()).mcp.servers.worktable).toBeUndefined()
  })

  it("replaces a Worktable entry that carries another agent's token, without adding back a removed one", async () => {
    const configDir = await mkdtemp(join(tmpdir(), "worktable-upgrade-"))
    tempDirs.push(configDir)
    const configPath = join(configDir, "openclaw.json")
    const pluginDir = await createDiscoveredPluginFixture(configDir)
    const channel = { enabled: true, server: "https://wt.example.com", token: "wt_abc123def456_secret" }
    const copied = {
      url: "https://wt.example.com/mcp",
      transport: "streamable-http",
      headers: { Authorization: "Bearer wt_cursor_token_copied" },
    }
    const write = (config: unknown) => writeFile(configPath, JSON.stringify(config))
    const read = async () => JSON.parse(await readFile(configPath, "utf8"))
    process.env.OPENCLAW_CONFIG_PATH = configPath
    process.env.OPENCLAW_STATE_DIR = configDir
    const plugins = { allow: ["worktable"], load: { paths: [pluginDir] } }

    // Upgraded by 0.0.22 while an entry made by hand for another agent was there.
    await write({
      plugins,
      channels: { worktable: { ...channel, agentConfig: 1 } },
      mcp: { servers: { worktable: copied } },
    })
    expect(await upgradeAgentConfig(channel)).toBe(true)
    expect((await read()).mcp.servers.worktable.headers).toEqual({
      Authorization: `Bearer ${channel.token}`,
    })

    // Upgraded by 0.0.22, then removed by the person: stays removed.
    await write({ plugins, channels: { worktable: { ...channel, agentConfig: 1 } }, mcp: { servers: {} } })
    expect(await upgradeAgentConfig(channel)).toBe(true)
    expect((await read()).mcp.servers.worktable).toBeUndefined()
    expect(await upgradeAgentConfig(channel)).toBe(false)
  })
})
