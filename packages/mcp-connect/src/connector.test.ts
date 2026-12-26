import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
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

interface FakeHostOptions {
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
} {
  const requests: { path: string; body: Record<string, unknown> }[] = []
  let progressAttempts = 0
  return {
    requests,
    dependencies: {
      hostname: () => "test-agent",
      detectClient: (id) => id === "codex",
      offerAgentRules: async () => [],
      noteAgentRulesAdded: async () => true,
      setUpSkills: async () => ({
        outcome: { via: "plugin", alreadyInstalled: false },
        lines: ["  Codex: Worktable skills plugin installed"],
        restartHint: "Start a new Codex session to load Worktable.",
      }),
      sleep: async () => {},
      verifyMcpEndpoint: async () =>
        options.verification ?? { ok: true, toolCount: 17 },
      postJson: async (url, body) => {
        const path = new URL(url).pathname
        requests.push({ path, body })
        if (path === "/api/pairing/target") {
          return {
            status: 200,
            json: {
              client: "codex",
              mcpUrl: "https://worktable.example/mcp",
              name: "Acme",
            },
          }
        }
        if (path === "/api/pairing/redeem") {
          return {
            status: 200,
            json: {
              mcpUrl: "https://worktable.example/mcp",
              token: "wt_replacement",
              client: "codex",
              scopes: ["docs:*"],
              workspaceName: "Test workspace",
            },
          }
        }
        if (path === "/api/pairing/complete") {
          return { status: 200, json: {} }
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
})
