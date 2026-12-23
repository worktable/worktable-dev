import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  runConnector,
  type ConnectorDependencies,
  type ConnectorIo,
} from "./connector.ts"
import { setUpCatalogSkills } from "./skill-catalog.ts"
import { offerAgentRules } from "./agent-rules.ts"
import { CODEX_AGENT_RULES_LINE } from "@worktable/types/agent-rules"

interface FakeHostOptions {
  client?: string
  completeFailures?: number
  redeemStatus?: number
  verification?: { ok: boolean; toolCount?: number; message?: string }
  progressFailures?: number
}

let root: string
let configPath: string
let previousConfigEnv: string | undefined

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "worktable-connector-model-"))
  configPath = join(root, "codex", "config.toml")
  mkdirSync(join(root, "codex"), { recursive: true })
  previousConfigEnv = process.env["WORKTABLE_CODEX_CONFIG"]
  process.env["WORKTABLE_CODEX_CONFIG"] = configPath
})

afterEach(() => {
  if (previousConfigEnv === undefined) {
    delete process.env["WORKTABLE_CODEX_CONFIG"]
  } else {
    process.env["WORKTABLE_CODEX_CONFIG"] = previousConfigEnv
  }
  rmSync(root, { recursive: true, force: true })
})

function fakeHost(options: FakeHostOptions = {}): {
  dependencies: Partial<ConnectorDependencies>
  requests: { path: string; body: Record<string, unknown> }[]
  delays: number[]
} {
  const requests: { path: string; body: Record<string, unknown> }[] = []
  const delays: number[] = []
  let completeAttempts = 0
  let progressAttempts = 0
  return {
    requests,
    delays,
    dependencies: {
      hostname: () => "test-agent",
      detectClient: (id) => id === "codex",
      // Each test that offers the rules line sets this up itself.
      offerAgentRules: async () => [],
      noteAgentRulesAdded: async () => true,
      setUpSkills: async () => ({
        outcome: { via: "plugin", alreadyInstalled: false },
        lines: ["  Codex: Worktable skills plugin installed"],
        restartHint: "Start a new Codex session to load Worktable.",
      }),
      sleep: async (delayMs) => {
        delays.push(delayMs)
      },
      verifyMcpEndpoint: async () =>
        options.verification ?? { ok: true, toolCount: 17 },
      postJson: async (url, body) => {
        const path = new URL(url).pathname
        requests.push({ path, body })
        if (path === "/api/pairing/target") {
          return {
            status: 200,
            json: {
              client: options.client ?? "codex",
              mcpUrl: "https://worktable.example/mcp",
              name: "Acme",
            },
          }
        }
        if (path === "/api/pairing/redeem") {
          const status = options.redeemStatus ?? 200
          return status === 200
            ? {
                status,
                json: {
                  mcpUrl: "https://worktable.example/mcp",
                  token: "wt_replacement",
                  client: options.client ?? "codex",
                  scopes: ["docs:*"],
                  workspaceName: "Test workspace",
                },
              }
            : { status, json: { error: "Unknown or invalid code" } }
        }
        if (path === "/api/pairing/complete") {
          completeAttempts += 1
          return completeAttempts <= (options.completeFailures ?? 0)
            ? { status: 503, json: {} }
            : { status: 200, json: {} }
        }
        if (path === "/api/pairing/progress") {
          progressAttempts += 1
          return progressAttempts <= (options.progressFailures ?? 0)
            ? { status: 503, json: {} }
            : { status: 200, json: {} }
        }
        throw new Error(`Unexpected fake connector request: ${path}`)
      },
    },
  }
}

function captureIo(): {
  io: ConnectorIo
  stdout: string[]
  stderr: string[]
} {
  const stdout: string[] = []
  const stderr: string[] = []
  return {
    stdout,
    stderr,
    io: {
      log: (line) => stdout.push(line),
      error: (line) => stderr.push(line),
    },
  }
}

describe("connector transaction model", () => {
  it("writes a tokenless Cloud config, adds the skills, signs the client in, and runs again as already set up", async () => {
    const host = fakeHost()
    const signIns: string[] = []
    const skillCalls: unknown[][] = []
    const setUpSkills: ConnectorDependencies["setUpSkills"] = async (...args) => {
      skillCalls.push(args)
      return {
        outcome: { via: "plugin", alreadyInstalled: skillCalls.length > 1 },
        lines: ["  Codex: Worktable skills plugin installed"],
        restartHint: "Start a new Codex session to load Worktable.",
      }
    }
    const cloud = [
      "--oauth",
      "--server",
      "https://app.worktable.cloud",
      "--client",
      "codex",
    ]
    const first = captureIo()
    expect(
      await runConnector(cloud, first.io, {
        ...host.dependencies,
        setUpSkills,
        signInClient: async (id, onStart) => {
          onStart?.()
          signIns.push(id)
          return "signed-in"
        },
        connectClientOnce: async () => true,
      })
    ).toBe(0)
    const config = readFileSync(configPath, "utf8")
    expect(config).toContain('url = "https://app.worktable.cloud/api/mcp"')
    expect(config).not.toContain("Authorization")
    expect(host.requests).toEqual([])
    expect(signIns).toEqual(["codex"])
    // Cloud's own address needs a sign-in, so the skills come from the
    // public one, before the browser opens.
    expect(skillCalls).toEqual([["codex", {}, "https://docs.worktable.dev"]])
    const lines = first.stdout
    expect(lines.indexOf("  Codex: Worktable skills plugin installed")).toBeLessThan(
      lines.findIndex((line) => line.startsWith("Signing Codex CLI in"))
    )
    expect(lines.slice(-2)).toEqual([
      "Codex CLI is connected to Worktable.",
      "  Note: Start a new Codex session to load Worktable.",
    ])

    // The entry an earlier version wrote, with the ChatGPT account's
    // Worktable app still on: running again turns it off without --replace.
    expect(config).toContain("enabled = false")
    writeFileSync(configPath, config.slice(0, config.indexOf("\n[apps.")))
    expect(
      await runConnector(cloud, captureIo().io, {
        ...host.dependencies,
        setUpSkills,
        signInClient: async () => "no-terminal",
      })
    ).toBe(0)
    expect(readFileSync(configPath, "utf8")).toBe(config)

    // Run again, as someone does when they aren't sure it worked. Without a
    // terminal to sign in on, it says how to finish.
    const again = captureIo()
    expect(
      await runConnector(cloud, again.io, {
        ...host.dependencies,
        setUpSkills,
        signInClient: async () => "no-terminal",
      })
    ).toBe(0)
    expect(readFileSync(configPath, "utf8")).toBe(config)
    expect(again.stdout.join("\n")).toContain("already set up")
    expect(again.stdout.join("\n")).toContain("To finish, sign in:")
    expect(again.stdout.at(-1)).toBe(
      "    Note: Start a new Codex session to load Worktable."
    )
    expect(again.stderr).toEqual([])
    expect(skillCalls).toHaveLength(3)

    // With several agents, sign-ins run one at a time. Ctrl+C in one stops
    // the rest, and each still gets the step that finishes it.
    process.env["WORKTABLE_OPENCODE_CONFIG"] = join(root, "opencode.json")
    const attempted: string[] = []
    const stopped = captureIo()
    try {
      expect(
        await runConnector(cloud.slice(0, 3), stopped.io, {
          ...host.dependencies,
          setUpSkills,
          detectClient: (id) => id === "codex" || id === "opencode",
          signInClient: async (id) => {
            attempted.push(id)
            return "cancelled"
          },
        })
      ).toBe(1)
    } finally {
      delete process.env["WORKTABLE_OPENCODE_CONFIG"]
    }
    expect(attempted).toEqual(["codex"])
    // Several agents at once get the connection only, as with a pairing code.
    expect(skillCalls).toHaveLength(3)
    const steps = stopped.stdout.join("\n")
    expect(steps).toContain("Signing in didn't finish.")
    expect(steps).toContain("Codex CLI: ")
    expect(steps).toContain("opencode: ")
  })

  it("adds another Worktable beside the first under its own name, and updates only its own entry", async () => {
    const first = '[mcp_servers.worktable]\nurl = "https://other.example/mcp"\n'
    writeFileSync(configPath, first)
    const cloud = [
      "--oauth",
      "--server",
      "https://app.worktable.cloud",
      "--mcp-url",
      "https://app.worktable.cloud/api/mcp/w/team_one",
      "--name",
      "Acme Team",
      "--client",
      "codex",
    ]
    const signIns: unknown[][] = []
    const dependencies: Partial<ConnectorDependencies> = {
      ...fakeHost().dependencies,
      signInClient: async (...args) => {
        signIns.push([args[0], args[2]])
        return "no-terminal"
      },
    }
    const output = captureIo()
    expect(await runConnector(cloud, output.io, dependencies)).toBe(0)
    const named =
      '[mcp_servers.worktable-acme-team]\nurl = "https://app.worktable.cloud/api/mcp/w/team_one"\n'
    const app = "[apps.asdk_app_6ac4b8759d30819186ae134d52d04610]\nenabled = false\n"
    expect(readFileSync(configPath, "utf8")).toBe(`${first}\n${named}\n${app}`)
    // The person sees which entry it is, and signs that one in.
    expect(output.stdout).toContain(`  Codex CLI: configured as worktable-acme-team (${configPath})`)
    expect(signIns).toEqual([["codex", "worktable-acme-team"]])
    // Worded by whether this machine has the codex command; either names the entry.
    expect(output.stdout.join("\n")).toMatch(
      /Run: codex mcp login worktable-acme-team|sign in to worktable-acme-team/
    )

    // The same Worktable again finds its own entry, set up differently here.
    writeFileSync(configPath, `${first}\n${named}enabled = false\n${app}`)
    expect(await runConnector(cloud, captureIo().io, dependencies)).toBe(0)
    expect(readFileSync(configPath, "utf8")).toBe(`${first}\n${named}${app}`)
  })

  it("preserves a selected Cloud Worktable and rejects a resource on another server before touching configs", async () => {
    const host = fakeHost()
    const output = captureIo()
    expect(
      await runConnector(
        [
          "--oauth",
          "--server",
          "https://app.worktable.cloud",
          "--mcp-url",
          "https://app.worktable.cloud/api/mcp/w/team_one",
          "--client",
          "codex",
        ],
        output.io,
        { ...host.dependencies, signInClient: async () => "no-terminal" }
      )
    ).toBe(0)
    const config = readFileSync(configPath, "utf8")
    expect(config).toContain(
      'url = "https://app.worktable.cloud/api/mcp/w/team_one"'
    )
    expect(
      await runConnector(
        [
          "--oauth",
          "--server",
          "https://app.worktable.cloud",
          "--mcp-url",
          "https://other.example/api/mcp/w/team_one",
          "--client",
          "codex",
        ],
        output.io,
        host.dependencies
      )
    ).toBe(2)
    expect(readFileSync(configPath, "utf8")).toBe(config)

    // An agent's own address names this computer in each request, so
    // Worktable shows the agent with the machine it was set up on.
    expect(
      await runConnector(
        [
          "--oauth",
          "--server",
          "https://app.worktable.cloud",
          "--mcp-url",
          "https://app.worktable.cloud/api/mcp/w/team_one/i/abcdefghijklmnop",
          "--client",
          "codex",
        ],
        output.io,
        { ...host.dependencies, signInClient: async () => "no-terminal" }
      )
    ).toBe(0)
    // It takes the place of this Worktable's entry rather than adding one.
    const installed = readFileSync(configPath, "utf8")
    expect(installed).toContain(
      '[mcp_servers.worktable]\nurl = "https://app.worktable.cloud/api/mcp/w/team_one/i/abcdefghijklmnop"\nhttp_headers = { X-Worktable-Machine = "test-agent" }\n'
    )
    expect(installed).not.toContain("api/mcp/w/team_one\"")
  })

  it("writes a real client config and retries only idempotent completion", async () => {
    writeFileSync(configPath, 'model = "gpt-test"\n')
    const host = fakeHost({ completeFailures: 1 })
    const output = captureIo()

    expect(
      await runConnector(
        ["PAIR-CODE", "--server", "https://worktable.example"],
        output.io,
        host.dependencies
      )
    ).toBe(0)
    const config = readFileSync(configPath, "utf8")
    expect(config).toContain('model = "gpt-test"')
    expect(config).toContain('url = "https://worktable.example/mcp"')
    expect(config).toContain("Bearer wt_replacement")
    expect(
      host.requests.filter((request) => request.path.endsWith("/complete"))
    ).toHaveLength(2)
    expect(
      host.requests.find((request) => request.path.endsWith("/redeem"))?.body
    ).toMatchObject({ hostname: "test-agent" })
    expect(host.delays).toEqual([250])
    expect(output.stderr).toEqual([])
    expect(output.stdout).toContain("  Codex: Worktable skills plugin installed")
    expect(output.stdout.at(-1)).toBe(
      "  Note: Start a new Codex session to load Worktable."
    )
  })

  it("adds the line to the agent's rules with --rules and tells the Worktable with the new key", async () => {
    const codexHome = join(root, "codex-home")
    const previous = process.env["CODEX_HOME"]
    process.env["CODEX_HOME"] = codexHome
    try {
      const host = fakeHost()
      const notes: [string, string | undefined][] = []
      const output = captureIo()
      expect(
        await runConnector(
          ["PAIR-CODE", "--server", "https://worktable.example", "--rules"],
          output.io,
          {
            ...host.dependencies,
            offerAgentRules,
            noteAgentRulesAdded: async (origin, token) => {
              notes.push([origin, token])
              return true
            },
          }
        )
      ).toBe(0)
      expect(readFileSync(join(codexHome, "AGENTS.md"), "utf8")).toContain(
        CODEX_AGENT_RULES_LINE
      )
      expect(notes).toEqual([["https://worktable.example", "wt_replacement"]])

      // Without a terminal and without --rules, nothing is asked or written.
      rmSync(codexHome, { recursive: true, force: true })
      notes.length = 0
      expect(
        await runConnector(
          ["PAIR-CODE", "--server", "https://worktable.example"],
          captureIo().io,
          {
            ...host.dependencies,
            offerAgentRules: (clients, offer) =>
              offerAgentRules(clients, { ...offer, ask: () => null }),
            noteAgentRulesAdded: async (origin, token) => {
              notes.push([origin, token])
              return true
            },
          }
        )
      ).toBe(0)
      expect(existsSync(join(codexHome, "AGENTS.md"))).toBe(false)
      expect(notes).toEqual([])
    } finally {
      if (previous === undefined) delete process.env["CODEX_HOME"]
      else process.env["CODEX_HOME"] = previous
    }
  })

  it("keeps a verified connection when adding the skills breaks", async () => {
    const host = fakeHost()
    const output = captureIo()
    expect(
      await runConnector(
        ["PAIR-CODE", "--server", "https://worktable.example", "--client", "codex"],
        output.io,
        {
          ...host.dependencies,
          setUpSkills: async () => {
            throw new Error("plugin list hung")
          },
        }
      )
    ).toBe(0)
    expect(readFileSync(configPath, "utf8")).toContain("Bearer wt_replacement")
    expect(output.stdout.join("\n")).toContain(
      "Couldn't add Worktable's skills: plugin list hung"
    )
  })

  it("moves OpenCode to mcp.servers and points it at the Worktable's skills once", async () => {
    const opencodePath = join(root, "opencode", "opencode.json")
    mkdirSync(join(root, "opencode"), { recursive: true })
    const other = { type: "remote", url: "https://other.example/mcp" }
    writeFileSync(
      opencodePath,
      JSON.stringify({
        // This Worktable's entry, where an earlier version wrote it.
        mcp: { other, worktable: { type: "remote", url: "https://worktable.example/mcp", enabled: true } },
        skills: ["./team-skills"],
      })
    )
    process.env["WORKTABLE_OPENCODE_CONFIG"] = opencodePath
    const checked: string[] = []
    const dependencies: Partial<ConnectorDependencies> = {
      ...fakeHost({ client: "opencode" }).dependencies,
      detectClient: (id) => id === "opencode",
      setUpCatalogSkills: (client, target) =>
        setUpCatalogSkills(client, target, {
          checkCatalog: async (url) => {
            checked.push(url)
            return null
          },
          projectSkills: async () => {
            throw new Error("copied instead")
          },
        }),
    }
    const command = ["PAIR-CODE", "--server", "https://worktable.example", "--client", "opencode"]
    try {
      for (const run of [1, 2]) {
        const output = captureIo()
        expect(await runConnector(command, output.io, dependencies)).toBe(0)
        expect(output.stdout).toContain(
          run === 1
            ? "  OpenCode: Worktable skills added from https://worktable.example/.well-known/skills/"
            : "  OpenCode: Worktable skills already added"
        )
        expect(output.stdout.at(-1)).toBe("  Note: Restart OpenCode to load Worktable.")
      }
    } finally {
      delete process.env["WORKTABLE_OPENCODE_CONFIG"]
    }
    expect(checked).toEqual([
      "https://worktable.example/.well-known/skills/",
      "https://worktable.example/.well-known/skills/",
    ])
    expect(JSON.parse(readFileSync(opencodePath, "utf8"))).toEqual({
      mcp: {
        other,
        servers: {
          worktable: {
            type: "remote",
            url: "https://worktable.example/mcp",
            headers: { Authorization: "Bearer wt_replacement" },
          },
        },
      },
      skills: ["./team-skills", "https://worktable.example/.well-known/skills/"],
    })

    // On Cloud, whose own address needs a sign-in, OpenCode gets the public skills address.
    process.env["WORKTABLE_OPENCODE_CONFIG"] = opencodePath
    try {
      const cloud = ["--oauth", "--server", "https://app.worktable.cloud", "--client", "opencode", "--replace"]
      expect(
        await runConnector(cloud, captureIo().io, { ...dependencies, signInClient: async () => "no-terminal" })
      ).toBe(0)
    } finally {
      delete process.env["WORKTABLE_OPENCODE_CONFIG"]
    }
    expect(checked.at(-1)).toBe("https://docs.worktable.dev/.well-known/skills/")
    expect(JSON.parse(readFileSync(opencodePath, "utf8")).skills).toEqual([
      "./team-skills",
      "https://worktable.example/.well-known/skills/",
      "https://docs.worktable.dev/.well-known/skills/",
    ])
  })

  it("copies Kilo's skills when the Worktable's skills address can't be used", async () => {
    const kiloPath = join(root, "kilo", "kilo.jsonc")
    process.env["WORKTABLE_KILO_CONFIG"] = kiloPath
    const copied: string[] = []
    const output = captureIo()
    try {
      expect(
        await runConnector(
          ["PAIR-CODE", "--server", "https://worktable.example", "--client", "kilo"],
          output.io,
          {
            ...fakeHost({ client: "kilo" }).dependencies,
            setUpCatalogSkills: (client, target) =>
              setUpCatalogSkills(client, target, {
                checkCatalog: async () => "its skills address returned HTTP 404",
                projectSkills: async (skillTarget) => {
                  copied.push(skillTarget)
                  return null
                },
              }),
          }
        )
      ).toBe(0)
    } finally {
      delete process.env["WORKTABLE_KILO_CONFIG"]
    }
    expect(copied).toEqual(["agents"])
    const config = JSON.parse(readFileSync(kiloPath, "utf8"))
    expect(config.mcp.servers.worktable.url).toBe("https://worktable.example/mcp")
    expect(config.skills).toBeUndefined()
    expect(output.stdout).toContain(
      "  Couldn't add Worktable's skills address to Kilo (its skills address returned HTTP 404), so its skills were copied to ~/.agents/skills instead."
    )
  })

  it("writes Antigravity's serverUrl beside its other servers and gives its skills step this Worktable", async () => {
    const antigravityPath = join(root, ".gemini", "config", "mcp_config.json")
    mkdirSync(join(root, ".gemini", "config"), { recursive: true })
    writeFileSync(antigravityPath, JSON.stringify({ mcpServers: { fs: { command: "npx" } } }))
    process.env["WORKTABLE_ANTIGRAVITY_MCP_CONFIG"] = antigravityPath
    const skillCalls: unknown[][] = []
    const output = captureIo()
    try {
      expect(
        await runConnector(
          ["PAIR-CODE", "--server", "https://worktable.example", "--client", "antigravity"],
          output.io,
          {
            ...fakeHost({ client: "antigravity" }).dependencies,
            setUpSkills: async (...args) => {
              skillCalls.push(args)
              return { outcome: { via: "worktable", reason: "offline" }, lines: [], restartHint: "Start a new Antigravity conversation to load Worktable." }
            },
          }
        )
      ).toBe(0)
    } finally {
      delete process.env["WORKTABLE_ANTIGRAVITY_MCP_CONFIG"]
    }
    expect(JSON.parse(readFileSync(antigravityPath, "utf8"))).toEqual({
      mcpServers: {
        fs: { command: "npx" },
        worktable: {
          serverUrl: "https://worktable.example/mcp",
          headers: { Authorization: "Bearer wt_replacement" },
        },
      },
    })
    expect(skillCalls).toEqual([["antigravity", {}, "https://worktable.example"]])
    expect(output.stdout.at(-1)).toBe("  Note: Start a new Antigravity conversation to load Worktable.")
  })

  it("gives a paired Worktable its own entry beside another, and a new code for it updates that one", async () => {
    const original =
      '[mcp_servers.worktable]\nurl = "https://old.example/mcp"\n'
    writeFileSync(configPath, original)
    for (const run of [1, 2]) {
      const host = fakeHost()
      const output = captureIo()
      expect(
        await runConnector(
          ["PAIR-CODE", "--server", "https://worktable.example"],
          output.io,
          host.dependencies
        )
      ).toBe(0)
      expect(output.stdout).toContain(
        `  Codex CLI: configured as worktable-acme (${configPath})`
      )
      const config = readFileSync(configPath, "utf8")
      expect(config.startsWith(original)).toBe(true)
      expect(config.match(/\[mcp_servers\.worktable-acme\]/g)).toHaveLength(1)
      expect(config).toContain(
        '[mcp_servers.worktable-acme]\nurl = "https://worktable.example/mcp"\nhttp_headers = { Authorization = "Bearer wt_replacement" }\n'
      )
      expect(run).toBeGreaterThan(0)
    }
  })

  it("restores exact client bytes and confirms revocation after verification fails", async () => {
    const original = 'model = "gpt-test"\n'
    writeFileSync(configPath, original)
    const host = fakeHost({
      verification: { ok: false, message: "scope refused" },
      progressFailures: 1,
    })
    const output = captureIo()

    expect(
      await runConnector(
        ["PAIR-CODE", "--server", "https://worktable.example"],
        output.io,
        host.dependencies
      )
    ).toBe(1)
    expect(readFileSync(configPath, "utf8")).toBe(original)
    expect(
      host.requests.some(
        (request) =>
          request.path.endsWith("/progress") &&
          request.body["event"] === "rolled_back"
      )
    ).toBe(true)
    expect(output.stderr.join("\n")).toContain(
      "original client configs were restored"
    )
  })

  it("does not create a config when redemption fails", async () => {
    const host = fakeHost({ redeemStatus: 404 })
    const output = captureIo()

    expect(
      await runConnector(
        [
          "BAD-CODE",
          "--server",
          "https://worktable.example",
          "--client",
          "codex",
        ],
        output.io,
        host.dependencies
      )
    ).toBe(1)
    expect(existsSync(configPath)).toBe(false)
    expect(output.stderr).toEqual(["Unknown or invalid code"])
  })
})
