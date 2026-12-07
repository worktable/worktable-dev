import { afterEach, describe, expect, it } from "bun:test"
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { clearRuntimeConfigSnapshot } from "openclaw/plugin-sdk/runtime-config-snapshot"
import { keepCodexConfig, WORKTABLE_CODEX_APP_IDS } from "./codex-home.js"
import { keepToolsOnConnection, type WhoAmI } from "./own-connection.js"

const tempDirs: string[] = []
const originalConfigPath = process.env.OPENCLAW_CONFIG_PATH
const originalStateDir = process.env.OPENCLAW_STATE_DIR
const connection = { server: "https://wt.example.com", token: "wt_own_channel_token" }
// A second Worktable the same OpenClaw is connected to.
const acme = { server: "https://acme.example.com", token: "wt_acme_own_token" }
const [productionApp, stagingApp] = WORKTABLE_CODEX_APP_IDS

afterEach(async () => {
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

function parse(text: string): Record<string, any> {
  return Bun.TOML.parse(text) as Record<string, any>
}

describe("Codex settings for an agent connected through the plugin", () => {
  it("drops every connection to its Worktables but their own and turns off the account's Worktable app, keeping the rest", () => {
    const written = `model = "gpt-5"
developer_instructions = """
[mcp_servers.worktable]
is text, not a table
"""

[features]
enable_mcp_apps = true

# Copied from another agent's setup
[mcp_servers.worktable]
url = "https://wt.example.com/mcp"
bearer_token_env_var = "OTHER_AGENT_TOKEN"

[mcp_servers.worktable.http_headers]
X-Client = "other"

[mcp_servers."worktable old"]
url = 'https://wt.example.com/mcp'
http_headers = { Authorization = "Bearer wt_other_agent" }

[mcp_servers.mine]
url = "https://wt.example.com/mcp"
http_headers = { Authorization = "Bearer ${connection.token}" }
bearer_token_env_var = "OTHER_AGENT_TOKEN"

[mcp_servers.github]
url = "https://api.github.com/mcp"

[mcp_servers.other-worktable]
url = "https://other.example.com/mcp"

[mcp_servers.acme]
url = "https://acme.example.com/mcp"
http_headers = { Authorization = "Bearer ${acme.token}" }

[mcp_servers.acme-as-someone-else]
url = "https://acme.example.com/mcp"
http_headers = { Authorization = "Bearer wt_other_agent" }

[mcp_servers.worktable-acme]
url = "https://api.github.com/mcp"

# An account id with an underscore, carrying only another agent's key
[mcp_servers.worktable-acme_team]
bearer_token_env_var = "OTHER_AGENT_TOKEN"

[apps.${productionApp}]
enabled = true
default_tools_enabled = true
`
    const change = keepCodexConfig(written, [connection, acme])
    expect(change.removedServers).toEqual([
      "worktable",
      "worktable old",
      "mine",
      "acme-as-someone-else",
      "worktable-acme",
      "worktable-acme_team",
    ])
    expect(change.turnedOffApp).toBe(true)
    const config = parse(change.text)
    expect(Object.keys(config.mcp_servers).sort()).toEqual(["acme", "github", "other-worktable"])
    expect(config.developer_instructions).toContain("[mcp_servers.worktable]")
    expect(config.features).toEqual({ enable_mcp_apps: true })
    expect(config.apps[productionApp]).toEqual({ enabled: false, default_tools_enabled: true })
    expect(config.apps[stagingApp]).toEqual({ enabled: false })
    expect(change.text).toContain("# Copied from another agent's setup")

    // Once: a second pass changes nothing.
    expect(keepCodexConfig(change.text, [connection, acme])).toEqual({
      text: change.text,
      removedServers: [],
      turnedOffApp: false,
    })
  })

  it("removes the whole of a value written over several lines", () => {
    const change = keepCodexConfig(
      `mcp_servers.old.url = "https://wt.example.com/mcp"
mcp_servers.old.args = [
  "--header",
  "Authorization: Bearer wt_other_agent",
]
mcp_servers.github.url = "https://api.github.com/mcp"
`,
      [connection]
    )
    expect(change.removedServers).toEqual(["old"])
    expect(parse(change.text).mcp_servers).toEqual({ github: { url: "https://api.github.com/mcp" } })
  })

  it("turns the app off however the settings are written", () => {
    const empty = parse(keepCodexConfig("", [connection]).text)
    expect(empty.apps[productionApp]).toEqual({ enabled: false })

    const inline = keepCodexConfig(
      `[apps]\n${productionApp} = { tools = { search = { enabled = true } }, enabled = true }\n${stagingApp} = { tools = { search = { enabled = true } } }\n`,
      [connection]
    )
    expect(parse(inline.text).apps).toEqual({
      [productionApp]: { enabled: false, tools: { search: { enabled: true } } },
      [stagingApp]: { enabled: false, tools: { search: { enabled: true } } },
    })

    const dotted = keepCodexConfig(
      `apps.${productionApp}.default_tools_approval_mode = "prompt"\n[apps.${stagingApp}.tools.search]\nenabled = true\n`,
      [connection]
    )
    expect(parse(dotted.text).apps).toEqual({
      [productionApp]: { default_tools_approval_mode: "prompt", enabled: false },
      [stagingApp]: { enabled: false, tools: { search: { enabled: true } } },
    })
  })
})

describe("checking the agent's tools when the channel starts", () => {
  async function setup(
    worktableServer: unknown,
    { account = { ...connection, mcpServer: "worktable" }, servers = {} }: {
      account?: typeof connection & { mcpServer: string }
      servers?: Record<string, unknown>
    } = {}
  ) {
    const dir = await mkdtemp(join(tmpdir(), "worktable-own-connection-"))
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
    const cfg = {
      plugins: { allow: ["worktable"], load: { paths: [pluginDir] } },
      channels: { worktable: { enabled: true, ...connection } },
      mcp: { servers: { [account.mcpServer]: worktableServer, ...servers } },
    }
    await writeFile(configPath, JSON.stringify(cfg))
    const codexHome = join(dir, "agents", "main", "agent", "codex-home")
    await mkdir(codexHome, { recursive: true })
    const lines: string[] = []
    const run = (answers: Record<string, WhoAmI | null>) =>
      keepToolsOnConnection({
        cfg: cfg as never,
        account,
        connections: [connection, acme],
        log: { warn: (line) => lines.push(line) },
        ask: async (_server, token) => answers[token] ?? null,
        codexHomes: async () => ({
          homes: [{ agentId: "main", dir: codexHome }],
          codexEnabled: true,
        }),
      })
    return {
      run,
      lines,
      servers: async () => JSON.parse(await readFile(configPath, "utf8")).mcp.servers,
      worktableServer: async () =>
        JSON.parse(await readFile(configPath, "utf8")).mcp.servers[account.mcpServer],
      codexConfigPath: join(codexHome, "config.toml"),
      codexConfig: async () => readFile(join(codexHome, "config.toml"), "utf8"),
    }
  }
  const foreign = {
    url: "https://wt.example.com/mcp",
    transport: "streamable-http",
    headers: { Authorization: "Bearer wt_other_agent" },
  }
  const self = { id: "ptc_research_agent_1", name: "Research Agent" }

  it("puts the tools back on this connection when Worktable says they act as another member, and says so once", async () => {
    const check = await setup(foreign)
    await check.run({
      [connection.token]: self,
      wt_other_agent: { id: "ptc_ops_agent_0001", name: "Ops Agent" },
    })
    expect(await check.worktableServer()).toEqual({
      url: "https://wt.example.com/mcp",
      transport: "streamable-http",
      headers: { Authorization: `Bearer ${connection.token}` },
    })
    expect(parse(await check.codexConfig()).apps[productionApp]).toEqual({ enabled: false })
    expect(check.lines).toEqual([
      `Worktable: turned off the ChatGPT account's Worktable app in agent "main"'s Codex settings, so its Worktable tools use this connection.`,
      `Worktable: this agent's Worktable tools were acting as "Ops Agent", not as "Research Agent". OpenClaw's worktable server now uses this connection; restart the Gateway if the tools don't update.`,
    ])
  })

  it("checks another Worktable's own entry and never touches the first one's", async () => {
    const first = {
      url: "https://wt.example.com/mcp",
      transport: "streamable-http",
      headers: { Authorization: `Bearer ${connection.token}` },
    }
    const check = await setup(
      { ...foreign, url: "https://acme.example.com/mcp" },
      { account: { ...acme, mcpServer: "worktable-acme" }, servers: { worktable: first } }
    )
    await check.run({
      [acme.token]: { id: "ptc_acme_research_1", name: "Research Agent" },
      wt_other_agent: { id: "ptc_acme_ops_agent1", name: "Ops Agent" },
    })
    expect(await check.servers()).toEqual({
      worktable: first,
      "worktable-acme": {
        url: "https://acme.example.com/mcp",
        transport: "streamable-http",
        headers: { Authorization: `Bearer ${acme.token}` },
      },
    })
    expect(check.lines.at(-1)).toContain("OpenClaw's worktable-acme server now uses this connection")
  })

  it("keeps a token Worktable confirms is this member's, and waits when Worktable can't answer", async () => {
    const sameMember = await setup(foreign)
    await sameMember.run({ [connection.token]: self, wt_other_agent: self })
    expect(await sameMember.worktableServer()).toEqual(foreign)

    const unreachable = await setup(foreign)
    await unreachable.run({})
    expect(await unreachable.worktableServer()).toEqual(foreign)
    expect(unreachable.lines.filter((line) => line.includes("acting"))).toEqual([])
    // The router (agent previews) holds each Worktable's own token itself.
    const routerEntry = { command: "node", args: ["router.js"], env: { WORKTABLE_OPENCLAW_ROUTES: "e30" } }
    const routed = await setup(routerEntry)
    await routed.run({ [connection.token]: self })
    expect(await routed.worktableServer()).toEqual(routerEntry)
  })

  it("leaves Codex settings it can't change safely as they are, and says what to change by hand", async () => {
    const planted = `# Written by hand
mcp_servers = { old = { url = "https://wt.example.com/mcp" }, github = { url = "https://api.github.com/mcp" } }
`
    const check = await setup(undefined)
    await writeFile(check.codexConfigPath, planted)
    await check.run({})
    expect(await check.codexConfig()).toBe(planted)
    expect(check.lines).toEqual([
      `Worktable: couldn't update agent "main"'s Codex config ${check.codexConfigPath}: by hand, remove [mcp_servers.old], set enabled = false under [apps.${productionApp}] and set enabled = false under [apps.${stagingApp}].`,
    ])

    const unreadable = await setup(undefined)
    await writeFile(unreadable.codexConfigPath, "[mcp_servers.old\n")
    await unreadable.run({})
    expect(await unreadable.codexConfig()).toBe("[mcp_servers.old\n")
    expect(unreadable.lines).toHaveLength(1)
    expect(unreadable.lines[0]).toStartWith(
      `Worktable: couldn't update agent "main"'s Codex config ${unreadable.codexConfigPath}: it isn't valid TOML (`
    )
  })
})
