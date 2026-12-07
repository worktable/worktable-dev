import { afterEach, describe, expect, it } from "bun:test"
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { clearRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot"
import { parseRoutes, ROUTES_VARIABLE } from "./router-host.js"
import {
  defaultAccount,
  forgetLearnedWorktables,
  isRouterEntry,
  keepToolEntries,
  plannedServers,
  routedHandle,
} from "./tool-entry.js"

const command = { command: "/usr/bin/node", args: ["/plugins/worktable/dist/router.js"] }
const accounts = [
  { accountId: "default", server: "https://own.example", token: "wt_own" },
  { accountId: "acme", server: "https://acme.example", token: "wt_acme" },
  { accountId: "north", server: "https://north.example", token: "wt_north" },
]
const own = (server: string, token: string) => ({
  url: `${server}/mcp`,
  transport: "streamable-http",
  headers: { Authorization: `Bearer ${token}` },
})
const separate = {
  worktable: own("https://own.example", "wt_own"),
  "worktable-acme": own("https://acme.example", "wt_acme"),
  "worktable-north": own("https://north.example", "wt_north"),
  github: { command: "github-mcp" },
}

function routes(entry: unknown) {
  return parseRoutes((entry as { env: Record<string, string> }).env[ROUTES_VARIABLE])
}

describe("the agent's Worktable tools entries", () => {
  it("joins Worktables on agent previews into one entry, and gives them back their own when previews go off", () => {
    // The first Worktable is on previews, Acme too; North is before previews.
    const labels = new Map([
      ["default", { handle: "k7q2m9xd", name: "Ana's Worktable" }],
      ["acme", { handle: "p3x8w2ra", name: "Acme" }],
      ["north", null],
    ])
    const joined = plannedServers({ servers: separate, accounts, labels, command })!
    expect(Object.keys(joined).sort()).toEqual(["github", "worktable", "worktable-north"])
    expect(joined["worktable-north"]).toEqual(separate["worktable-north"])
    expect(isRouterEntry(joined.worktable)).toBe(true)
    expect(joined.worktable).toMatchObject(command)
    expect(routes(joined.worktable)).toEqual({
      default: "k7q2m9xd",
      worktables: [
        { account: "default", handle: "k7q2m9xd", name: "Ana's Worktable", server: "https://own.example", token: "wt_own" },
        { account: "acme", handle: "p3x8w2ra", name: "Acme", server: "https://acme.example", token: "wt_acme" },
      ],
    })
    // Nothing new learned: nothing to write.
    expect(plannedServers({ servers: joined, accounts, labels, command })).toBeNull()
    // A start that couldn't reach a Worktable keeps what the entry knew.
    expect(plannedServers({ servers: joined, accounts, labels: new Map(), command })).toBeNull()

    // A token changed by hand reaches the router at the next start.
    const changed = accounts.map((account) => (account.accountId === "acme" ? { ...account, token: "wt_acme_2" } : account))
    const rewritten = plannedServers({ servers: joined, accounts: changed, labels, command })!
    expect(routes(rewritten.worktable)!.worktables[1]!.token).toBe("wt_acme_2")

    // Acme leaves previews while the first keeps them: its own entry comes back.
    const acmeOff = plannedServers({ servers: joined, accounts, labels: new Map([...labels, ["acme", null]]), command })!
    expect(acmeOff["worktable-acme"]).toEqual(separate["worktable-acme"])
    expect(routes(acmeOff.worktable)!.worktables.map((worktable) => worktable.account)).toEqual(["default"])

    // Previews off in the first Worktable: back to one entry each.
    const off = new Map([...labels, ["default", null]])
    expect(plannedServers({ servers: joined, accounts, labels: off, command })).toEqual({
      worktable: separate.worktable,
      "worktable-north": separate["worktable-north"],
      github: separate.github,
      "worktable-acme": separate["worktable-acme"],
    })
    // And with previews off from the start, nothing changes.
    expect(plannedServers({ servers: separate, accounts, labels: off, command })).toBeNull()
  })

  it("leaves the others their own entries while the first Worktable's tools are turned off", () => {
    const servers = { ...separate, worktable: { ...separate.worktable, enabled: false } }
    const labels = new Map([
      ["default", { handle: "k7q2m9xd", name: "Ana's Worktable" }],
      ["acme", { handle: "p3x8w2ra", name: "Acme" }],
    ])
    expect(plannedServers({ servers, accounts: accounts.slice(0, 2), labels, command })).toBeNull()
  })

  it("never lets a Worktable take another's handle", () => {
    // Acme claims the first Worktable's handle: the first keeps it, Acme keeps its own entry.
    const own = { handle: "k7q2m9xd", name: "Ana's Worktable" }
    const joined = plannedServers({
      servers: separate,
      accounts,
      labels: new Map([
        ["default", own],
        ["acme", { handle: own.handle, name: "Acme" }],
        ["north", { handle: "q9z8y7x6", name: "North" }],
      ]),
      command,
    })!
    expect(routes(joined.worktable)!.worktables.map((worktable) => worktable.account)).toEqual(["default", "north"])
    expect(joined["worktable-acme"]).toEqual(separate["worktable-acme"])
  })

  it("keeps entries the person removed, removed", () => {
    const labels = new Map([
      ["default", { handle: "k7q2m9xd", name: "Ana's Worktable" }],
      ["acme", { handle: "p3x8w2ra", name: "Acme" }],
    ])
    const { "worktable-acme": _acme, ...withoutAcme } = separate
    const joined = plannedServers({ servers: withoutAcme, accounts: accounts.slice(0, 2), labels, command })!
    expect(routes(joined.worktable)!.worktables.map((worktable) => worktable.account)).toEqual(["default"])
    expect(joined).not.toHaveProperty("worktable-acme")
    const { worktable: _first, ...withoutFirst } = separate
    expect(plannedServers({ servers: withoutFirst, accounts: accounts.slice(0, 2), labels, command })).toBeNull()
  })

  it("keeps entries the person turned off, off", () => {
    const servers = {
      worktable: { ...separate.worktable, enabled: false },
      "worktable-acme": { ...separate["worktable-acme"], enabled: false },
    }
    const labels = new Map([
      ["default", { handle: "k7q2m9xd", name: "Ana's Worktable" }],
      ["acme", { handle: "p3x8w2ra", name: "Acme" }],
    ])
    // A router the person turns off stays off; a Worktable turned off stays out of it.
    const router = plannedServers({ servers: { worktable: separate.worktable, "worktable-acme": servers["worktable-acme"] }, accounts: accounts.slice(0, 2), labels, command })!
    const off = plannedServers({ servers: { ...router, worktable: { ...(router.worktable as object), enabled: false } }, accounts: accounts.slice(0, 2), labels, command })
    expect(off).toBeNull()
    expect(router["worktable-acme"]).toEqual(servers["worktable-acme"])
    expect(routes(router.worktable)!.worktables.map((worktable) => worktable.account)).toEqual(["default"])
  })

  it("picks the first Worktable connected as the Default, else the only one, else none", () => {
    expect(defaultAccount(accounts)).toBe("default")
    expect(defaultAccount(accounts.slice(1, 2))).toBe("acme")
    expect(defaultAccount(accounts.slice(1))).toBeUndefined()
    // With none, the router still joins them; a create that names no Worktable asks.
    const joined = plannedServers({
      servers: {},
      accounts: accounts.slice(1),
      labels: new Map([
        ["acme", { handle: "p3x8w2ra", name: "Acme" }],
        ["north", { handle: "q9z8y7x6", name: "North" }],
      ]),
      command,
    })!
    expect(routes(joined.worktable)!.default).toBeNull()
  })
})

describe("skill pointers after connecting again", () => {
  const tempDirs: string[] = []
  const originalConfigPath = process.env.OPENCLAW_CONFIG_PATH
  const originalStateDir = process.env.OPENCLAW_STATE_DIR
  afterEach(async () => {
    forgetLearnedWorktables()
    clearRuntimeConfigSnapshot()
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
    for (const [key, value] of [
      ["OPENCLAW_CONFIG_PATH", originalConfigPath],
      ["OPENCLAW_STATE_DIR", originalStateDir],
    ] as const) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })

  it("says the routes moved when connecting again replaced the router, even with nothing left to write", async () => {
    const dir = await mkdtemp(join(tmpdir(), "worktable-tool-entry-"))
    tempDirs.push(dir)
    const pluginDir = join(dir, "worktable-plugin")
    await mkdir(join(pluginDir, "dist"), { recursive: true })
    await Promise.all([
      copyFile(new URL("../openclaw.plugin.json", import.meta.url), join(pluginDir, "openclaw.plugin.json")),
      copyFile(new URL("../package.json", import.meta.url), join(pluginDir, "package.json")),
      writeFile(join(pluginDir, "dist", "index.js"), "export default {}\n"),
      writeFile(join(pluginDir, "dist", "setup-entry.js"), "export default {}\n"),
    ])
    const configPath = join(dir, "openclaw.json")
    process.env.OPENCLAW_CONFIG_PATH = configPath
    process.env.OPENCLAW_STATE_DIR = dir
    const channels = {
      worktable: {
        enabled: true,
        server: accounts[0]!.server,
        token: accounts[0]!.token,
        accounts: { acme: { server: accounts[1]!.server, token: accounts[1]!.token } },
      },
    }
    const base = { plugins: { allow: ["worktable"], load: { paths: [pluginDir] } }, channels }
    const own = { handle: "k7q2m9xd", name: "Ana's Worktable" }
    const routed = plannedServers({
      servers: { worktable: separate.worktable, "worktable-acme": separate["worktable-acme"] },
      accounts: accounts.slice(0, 2),
      labels: new Map([["default", own], ["acme", { handle: "p3x8w2ra", name: "Acme" }]]),
      command,
    })!
    await writeFile(configPath, JSON.stringify({ ...base, mcp: { servers: routed } }))

    // A start with the router in place records its routes.
    expect(await keepToolEntries({ accountId: "acme", label: { handle: "p3x8w2ra", name: "Acme" }, command })).toBe(true)
    expect(routedHandle(base as never, "acme")).toBe("p3x8w2ra")

    // Connecting the first again gave each Worktable its own entry; its
    // restart finds previews off, so there is nothing to write, but the
    // pointers must stop naming the router.
    const separateAgain = { worktable: separate.worktable, "worktable-acme": separate["worktable-acme"] }
    await writeFile(configPath, JSON.stringify({ ...base, mcp: { servers: separateAgain } }))
    expect(await keepToolEntries({ accountId: "default", label: null, command })).toBe(true)
    expect(routedHandle(base as never, "acme")).toBeUndefined()
    // And a check that finds nothing new says so.
    expect(await keepToolEntries({ accountId: "default", label: null, command })).toBe(false)
  })
})
