import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  AGENT_RULES_LINE,
  CLAUDE_CODE_AGENT_RULES_LINE,
  CODEX_AGENT_RULES_LINE,
  EARLIER_AGENT_RULES_LINES,
  agentRulesLineFor,
} from "@worktable/types/agent-rules"
import type { ConnectorInstallableMcpClientId } from "@worktable/types/mcp-clients"
import {
  AGENT_RULES_END,
  AGENT_RULES_START,
  agentRulesPath,
  offerAgentRules,
  removeAgentRules,
} from "./agent-rules.ts"

const ENV = ["HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "XDG_CONFIG_HOME"] as const
let root: string
let saved: Partial<Record<(typeof ENV)[number], string>>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "worktable-agent-rules-"))
  saved = Object.fromEntries(ENV.map((name) => [name, process.env[name]]))
  process.env["HOME"] = root
  process.env["CLAUDE_CONFIG_DIR"] = join(root, ".claude")
  process.env["CODEX_HOME"] = join(root, ".codex")
  process.env["COPILOT_HOME"] = join(root, ".copilot")
  process.env["XDG_CONFIG_HOME"] = join(root, ".config")
})

afterEach(() => {
  for (const name of ENV) {
    if (saved[name] === undefined) delete process.env[name]
    else process.env[name] = saved[name]
  }
  rmSync(root, { recursive: true, force: true })
})

const claudeBlock = `${AGENT_RULES_START}\n${CLAUDE_CODE_AGENT_RULES_LINE}\n${AGENT_RULES_END}`
const codexBlock = `${AGENT_RULES_START}\n${CODEX_AGENT_RULES_LINE}\n${AGENT_RULES_END}`
const claudeRules = () => join(root, ".claude", "CLAUDE.md")

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

async function offer(
  answer: boolean | null,
  clients: readonly ConnectorInstallableMcpClientId[] = ["claude-code"],
  choice?: boolean
) {
  const asked: string[] = []
  const log: string[] = []
  const added = await offerAgentRules(clients, {
    ...(choice !== undefined ? { choice } : {}),
    log: (line) => log.push(line),
    ask: (question) => {
      asked.push(question)
      return answer
    },
  })
  return { added, asked, log }
}

describe("Worktable in an agent's rules", () => {
  it("asks once, leaves the file alone on No, and adds the block after the person's rules on Yes", async () => {
    const own = "# My rules\r\n\nUse tabs.\n"
    write(claudeRules(), own)

    const declined = await offer(false)
    expect(declined.asked).toEqual(["Add Worktable to Claude Code's rules (~/.claude/CLAUDE.md)?"])
    expect(declined.added).toEqual([])
    expect(readFileSync(claudeRules(), "utf8")).toBe(own)

    const accepted = await offer(true)
    expect(accepted.added).toEqual(["claude-code"])
    expect(readFileSync(claudeRules(), "utf8")).toBe(`${own}\n${claudeBlock}\n`)

    // Removing Worktable takes out the block and gives back the file as it was.
    expect(removeAgentRules("claude-code")).toBe(true)
    expect(readFileSync(claudeRules(), "utf8")).toBe(own)
  })

  it("creates a missing file, and a later connect updates the block in place without asking", async () => {
    expect((await offer(true, ["claude-code"])).added).toEqual(["claude-code"])
    expect(readFileSync(claudeRules(), "utf8")).toBe(`${claudeBlock}\n`)

    const older = `Before.\n\n${AGENT_RULES_START}\n${EARLIER_AGENT_RULES_LINES.at(-1)}\n${AGENT_RULES_END}\n\nAfter.\n`
    write(claudeRules(), older)
    const again = await offer(null)
    expect(again.asked).toEqual([])
    expect(again.added).toEqual(["claude-code"])
    expect(readFileSync(claudeRules(), "utf8")).toBe(`Before.\n\n${claudeBlock}\n\nAfter.\n`)

    expect(removeAgentRules("claude-code")).toBe(true)
    expect(readFileSync(claudeRules(), "utf8")).toBe("Before.\n\nAfter.\n")
  })

  it("turns a pasted official line into the block and leaves an edited one", async () => {
    write(claudeRules(), `# Rules\n${EARLIER_AGENT_RULES_LINES[0]}\nUse tabs.\n`)
    await offer(true)
    expect(readFileSync(claudeRules(), "utf8")).toBe(`# Rules\n${claudeBlock}\nUse tabs.\n`)

    const edited = `${CLAUDE_CODE_AGENT_RULES_LINE.replace("research", "draft")}\n`
    write(claudeRules(), edited)
    await offer(true)
    expect(readFileSync(claudeRules(), "utf8")).toBe(`${edited}\n${claudeBlock}\n`)
  })

  it("keeps a personal skill rule inside intact markers on reconnect and removal", async () => {
    const custom = `${AGENT_RULES_START}\nOnly check Worktable skills when I ask.\n${AGENT_RULES_END}\n`
    write(claudeRules(), custom)
    await offer(true)
    expect(removeAgentRules("claude-code")).toBe(false)
    expect(readFileSync(claudeRules(), "utf8")).toBe(custom)
  })

  it("leaves a file alone when its markers were changed", async () => {
    const changed = `${AGENT_RULES_START}\nMine.\n${claudeBlock}\n`
    write(claudeRules(), changed)
    const result = await offer(true)
    expect(result.added).toEqual([])
    expect(removeAgentRules("claude-code")).toBe(false)
    expect(readFileSync(claudeRules(), "utf8")).toBe(changed)
  })

  it("writes nothing without a terminal unless --rules says so, and nothing with --no-rules", async () => {
    const noTerminal = await offer(null, ["codex"])
    expect(noTerminal.added).toEqual([])
    expect(existsSync(join(root, ".codex", "AGENTS.md"))).toBe(false)

    expect((await offer(null, ["codex"], false)).asked).toEqual([])
    expect(existsSync(join(root, ".codex", "AGENTS.md"))).toBe(false)

    const flagged = await offer(null, ["codex"], true)
    expect(flagged.asked).toEqual([])
    expect(flagged.added).toEqual(["codex"])
    expect(readFileSync(join(root, ".codex", "AGENTS.md"), "utf8")).toBe(`${codexBlock}\n`)
  })

  it("shows and installs each agent’s own rule when connecting Codex and Claude Code together", async () => {
    const path = join(root, ".codex", "AGENTS.md")
    write(path, `My rules.\n${AGENT_RULES_LINE}\n`)
    const { log } = await offer(true, ["claude-code", "codex"])
    expect(log).toContain(`  ${CLAUDE_CODE_AGENT_RULES_LINE}`)
    expect(log).toContain(`  ${CODEX_AGENT_RULES_LINE}`)
    expect(readFileSync(claudeRules(), "utf8")).toBe(`${claudeBlock}\n`)
    expect(readFileSync(path, "utf8")).toBe(`My rules.\n${codexBlock}\n`)
    expect(removeAgentRules("codex")).toBe(true)
    expect(readFileSync(path, "utf8")).toBe("My rules.\n")
  })

  it("uses the general rule for a shared copy and the specific rule for a single client", () => {
    expect(agentRulesLineFor()).toBe(AGENT_RULES_LINE)
    expect(agentRulesLineFor(["claude-code", "codex"])).toBe(AGENT_RULES_LINE)
    expect(agentRulesLineFor(["claude-code", "claude-code"])).toBe(CLAUDE_CODE_AGENT_RULES_LINE)
    expect(agentRulesLineFor(["claude"])).toBe(AGENT_RULES_LINE)
  })

  it("asks once for agents that share a file and skips agents without one", async () => {
    const both = await offer(true, ["cursor", "vscode", "copilot"])
    expect(both.asked).toEqual(["Add Worktable to VS Code's rules (~/.copilot/copilot-instructions.md)?"])
    expect(both.added).toEqual(["vscode", "copilot"])
    expect(agentRulesPath("cursor")).toBeNull()
  })

  it("follows Codex to AGENTS.override.md, which it reads instead", () => {
    write(join(root, ".codex", "AGENTS.override.md"), "Override.\n")
    expect(agentRulesPath("codex")).toBe(join(root, ".codex", "AGENTS.override.md"))
  })

  it("removes a file of its own once only the block was in it", async () => {
    await offer(true, ["kiro"])
    const path = join(root, ".kiro", "steering", "worktable.md")
    expect(readFileSync(path, "utf8")).toBe(`${AGENT_RULES_START}\n${AGENT_RULES_LINE}\n${AGENT_RULES_END}\n`)
    expect(removeAgentRules("kiro")).toBe(true)
    expect(existsSync(path)).toBe(false)
  })
})
