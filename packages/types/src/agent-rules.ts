import type { AgentPlatformId } from "./agent-platforms"
import type { ConnectorInstallableMcpClientId } from "./mcp-clients"

// A chat draft can still be worth keeping. Give the user the draft before
// offering to save it, and keep the offer separate from permission to write.
const SAVE_WORK =
  "I keep my work in Worktable. When I ask for a draft, plan or other reusable result “here” or “in chat”, deliver it first, then ask “Want me to save this in Worktable?” and wait for my answer. Skip saving and offers for “chat only”, “don’t save”, quick answers and code snippets. When I specify no destination for writing, plans, research or tracking, save the work in Worktable without asking. Check Worktable for missing context before asking me."

/**
 * The line people keep in their agent's own rules, which the agent reads in
 * every session. It is what makes an agent save work in Worktable without
 * being asked, so setup offers to add it and the web shows it to copy.
 */
export const AGENT_RULES_LINE =
  `${SAVE_WORK} When I ask you to create or change something, first check whether my team has a Worktable skill for that specific deliverable. Use the descriptions in context or, if none are visible, check worktable_state once. Read only a direct match by exact name and respect its approval instructions. Skip this for casual conversation, explanations and topic overlap alone. No need to announce the check.`

// Codex can call a routine search or save a "skill" in progress messages.
// Giving examples of updates made Claude Code start announcing more checks.
export const CODEX_AGENT_RULES_LINE =
  `Describe Worktable actions plainly in updates (“I’ll look up the notes”, “I’ll save the draft”). Reserve the word “skill” for an exact Library name you have read. ${SAVE_WORK} When I ask you to create or change something, including a small code or copy edit, first check whether my team has a Worktable skill for that specific deliverable. Use the descriptions in context or, if none are visible, check worktable_state once. For a direct match, read it by exact name with worktable_skills_read and follow it subject to its approval instructions. Skip this for casual conversation, explanations and topic overlap alone.`

export const CLAUDE_CODE_AGENT_RULES_LINE =
  `${SAVE_WORK} Silently apply team skills that directly match what I ask you to create or edit. Use descriptions in context. Read each match by exact name and respect its approval instructions. Skip chat, explanations and topic overlap. Keep routine checks and formatting choices out of replies. Explain unexpected effects or conflicts with my request. Mention skills only when I ask or need to approve one. Don’t guess to fill a template.`

/** A single line copied for different agents must work for all of them. */
export function agentRulesLineFor(platforms: readonly AgentPlatformId[] = []): string {
  const [first] = platforms
  if (!first || platforms.some((id) => id !== first)) return AGENT_RULES_LINE
  if (first === "codex") return CODEX_AGENT_RULES_LINE
  if (first === "claude-code") return CLAUDE_CODE_AGENT_RULES_LINE
  return AGENT_RULES_LINE
}

/**
 * Every line Worktable has offered before, oldest first. Setup replaces an
 * exact copy of one of these with the current line; an edited copy is the
 * person's own and stays.
 */
export const EARLIER_AGENT_RULES_LINES: readonly string[] = [
  "I keep my work in Worktable. When I ask you to write, plan, research or track something, save it in Worktable without me saying so, and look there for context before asking me.",
  "I keep my work in Worktable. When I ask you to write, plan, research or track something, save it in Worktable without me saying so, and look there for context before asking me. Before a task, check whether my team has a Worktable skill for it.",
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
