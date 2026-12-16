import { getAppDir } from "@worktable/server/app-storage"
import { configuredMcpSurface } from "@worktable/server/mcp-surface"
import { existsSync } from "node:fs"

// The programs the routing bridge serves and whether it serves them yet. Kept
// apart from worktables.ts so `worktable mcp --client` starts without loading
// the server runtime (mcp-client.ts).

export const PREVIEW_TOOLS_SETTING = "Settings → Labs → Preview agent tools"
export const PREVIEWS_OFF_MESSAGE = `Turn on ${PREVIEW_TOOLS_SETTING} first.`

/** The programs the routing bridge serves, each its own member of a Worktable. */
export const ROUTED_PROGRAMS = ["codex", "claude-code"] as const
export type RoutedProgram = (typeof ROUTED_PROGRAMS)[number]

export const PROGRAM_LABELS: Record<RoutedProgram, string> = {
  codex: "Codex",
  "claude-code": "Claude Code",
}

/**
 * Whether agent previews are on for this computer. Before anything was set up
 * there are no settings to read, and reading them would create the app folder.
 */
export function agentPreviewsOn(): boolean {
  if (process.env["WORKTABLE_MCP_PREVIEW"] === undefined && !existsSync(getAppDir())) return false
  return configuredMcpSurface() === "preview"
}
