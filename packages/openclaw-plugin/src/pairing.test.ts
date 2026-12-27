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
  worktableAccess,
  worktableChannel,
} from "./channel.js"
import {
  knownWorktableAddress,
  pairWorktableChannel,
  requestWorktablePairing,
  resumePendingPairingCompletion,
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
})

describe("OpenClaw Worktable pairing completion", () => {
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

    // What the first one's owner trusts there says nothing about the second.
    config.channels.worktable.trustAllMembers = true
    expect(resolveWorktableAccount(config).trustAllMembers).toBe(true)
    expect(resolveWorktableAccount(config, "acme-team-2").trustAllMembers).toBe(false)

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

    // Set up by hand for another address, nothing trusted here goes along.
    const moved = worktableChannel.setup!.applyAccountConfig({
      cfg: JSON.parse(await readFile(configPath, "utf8")),
      accountId: "default",
      input: { url: "http://other.test", token: "other-token" },
    })
    expect(worktableAccess(resolveWorktableAccount(moved))).toMatchObject({
      ownerMemberId: undefined,
      trustAllMembers: false,
    })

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
})
