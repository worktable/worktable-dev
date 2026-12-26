import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  CLAUDE_CODE_AGENT_RULES_LINE,
  EARLIER_AGENT_RULES_LINES,
} from "@worktable/types/agent-rules"
import {
  AGENT_RULES_END,
  AGENT_RULES_START,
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
const claudeRules = () => join(root, ".claude", "CLAUDE.md")

function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text)
}

async function offer(answer: boolean | null) {
  const asked: string[] = []
  const added = await offerAgentRules(["claude-code"], {
    log: () => {},
    ask: (question) => {
      asked.push(question)
      return answer
    },
  })
  return { added, asked }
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
    expect((await offer(true)).added).toEqual(["claude-code"])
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
})
