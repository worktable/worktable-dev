import type { ConnectorInstallableMcpClientId } from "./mcp-clients"

/**
 * The line people keep in their agent's own rules, which the agent reads in
 * every session. It is what makes an agent save work in Worktable without
 * being asked, so setup offers to add it and the web shows it to copy. The
 * web keeps its own copy (help/registry.ts), so its Home doesn't load one
 * more chunk; keep the two the same.
 */
export const AGENT_RULES_LINE =
  "I keep my work in Worktable. When I ask you to write, plan, research or track something, save it in Worktable without me saying so, and look there for context before asking me. Before a task, check whether my team has a Worktable skill for it."

/**
 * Every line Worktable has offered before, oldest first. Setup replaces an
 * exact copy of one of these with the current line; an edited copy is the
 * person's own and stays.
 */
export const EARLIER_AGENT_RULES_LINES: readonly string[] = [
  "I keep my work in Worktable. When I ask you to write, plan, research or track something, save it in Worktable without me saying so, and look there for context before asking me.",
]

/**
 * Where each agent setup connects reads its user-level rules, as shown to a
 * person. Setup resolves the real path, with the agent's own folder
 * overrides, in @worktable/mcp-connect. Cursor keeps its user rules in its
 * settings, so it has none and keeps the line to copy.
 */
export const AGENT_RULES_FILES = {
  "claude-code": "~/.claude/CLAUDE.md",
  codex: "~/.codex/AGENTS.md",
  opencode: "~/.config/opencode/AGENTS.md",
  kilo: "~/.config/kilo/AGENTS.md",
  // VS Code's Copilot reads the same file as Copilot CLI.
  vscode: "~/.copilot/copilot-instructions.md",
  copilot: "~/.copilot/copilot-instructions.md",
  antigravity: "~/.gemini/GEMINI.md",
  devin: "~/.config/devin/AGENTS.md",
  junie: "~/.junie/AGENTS.md",
  zed: "~/.config/zed/AGENTS.md",
  // Cline and Kiro read every file in a folder; Worktable's is its own file.
  cline: "~/.cline/rules/worktable.md",
  warp: "~/.agents/AGENTS.md",
  pi: "~/.pi/agent/AGENTS.md",
  droid: "~/.factory/AGENTS.md",
  amp: "~/.config/amp/AGENTS.md",
  kiro: "~/.kiro/steering/worktable.md",
} as const satisfies Partial<Record<ConnectorInstallableMcpClientId, string>>

export type AgentRulesClientId = keyof typeof AGENT_RULES_FILES

export function hasAgentRulesFile(
  id: ConnectorInstallableMcpClientId
): id is AgentRulesClientId {
  return Object.hasOwn(AGENT_RULES_FILES, id)
}

/** The flag that adds the line without asking, for a connect command. */
export const AGENT_RULES_FLAG = "--rules"
