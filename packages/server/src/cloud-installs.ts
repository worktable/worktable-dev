// ============================================================
// One member per install for coding agents on Worktable Cloud
// ============================================================
//
// A WorkOS token never says which computer it came from, so each install of
// a coding agent (Codex, Claude Code, Hermes) gets its own MCP address,
// `<resource>/i/<install>`. The token's signed audience names that address
// across refreshes, and its principal ends `:i:<install>` (oauth-jwt.ts).
//
// Settings' Add step makes the install for a member, with the agent's name.
// The first sign-in at its address from that member becomes the agent; the
// connector names the computer in a header the agent sends. An install id
// Worktable never made is refused. Behind WORKTABLE_CLOUD_INSTALL_MEMBERS.

import { randomBytes } from "node:crypto"
import {
  INSTALL_MACHINE_HEADER,
  installResourceUrl,
} from "@worktable/hosted-contract"
import { AGENT_PLATFORMS, type AgentPlatformId } from "@worktable/types"
import { isHosted } from "./hosted.ts"
import {
  cloudInstallMembersEnabled,
  getExpectedAudience,
} from "./oauth-jwt.ts"
import { currentTeamWorktable, requireTeamDatabase } from "./team-database.ts"
import { requireTeamHuman, TeamAccessError } from "./team-policy.ts"
import type { TokenIdentity } from "./token-store.ts"

/** Agents Settings can give their own address. */
export const INSTALL_AGENT_PLATFORMS = [
  "codex",
  "claude-code",
  "hermes",
] as const satisfies readonly AgentPlatformId[]
export type InstallAgentPlatform = (typeof INSTALL_AGENT_PLATFORMS)[number]

export function isInstallAgentPlatform(
  value: unknown
): value is InstallAgentPlatform {
  return (INSTALL_AGENT_PLATFORMS as readonly unknown[]).includes(value)
}

/** An install nobody signed in at is forgotten after this long. */
const UNUSED_INSTALL_MS = 30 * 24 * 60 * 60 * 1000

export const UNKNOWN_INSTALL_MESSAGE =
  "Add this agent in Worktable first: open Settings, then Agents, and run the command it shows."

/** Whether this Worktable gives coding agents their own address. */
export function installAddressesOffered(): boolean {
  return (
    cloudInstallMembersEnabled() &&
    isHosted() &&
    currentTeamWorktable() !== null &&
    getExpectedAudience() !== null
  )
}

/** Make an install for the signed-in member: its id and its address. */
export function createCloudInstall(
  input: { platform: InstallAgentPlatform; name?: string },
  identity: TokenIdentity
): { id: string; mcpUrl: string } {
  const resource = getExpectedAudience()
  if (!installAddressesOffered() || !resource)
    throw new TeamAccessError("Agents can't get their own address here")
  const member = requireTeamHuman(identity)
  const worktable = currentTeamWorktable()!
  const id = randomBytes(18).toString("base64url")
  const now = Date.now()
  const db = requireTeamDatabase()
  db.transaction(() => {
    db.query(
      "DELETE FROM wt_agent_installs WHERE worktable_id = ? AND agent_id IS NULL AND created_at < ?"
    ).run(worktable.id, now - UNUSED_INSTALL_MS)
    db.query(
      "INSERT INTO wt_agent_installs(id, worktable_id, member_id, name, platform, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(
      id,
      worktable.id,
      member.id,
      input.name?.trim() || AGENT_PLATFORMS[input.platform].name,
      input.platform,
      now
    )
  })()
  return { id, mcpUrl: installResourceUrl(resource, id) }
}

export interface PendingInstall {
  id: string
  memberId: string
  name: string
  platform: string
}

/** An install of this Worktable no agent has signed in at yet, or null. */
export function pendingInstall(id: string): PendingInstall | null {
  const worktable = currentTeamWorktable()
  if (!worktable) return null
  const row = requireTeamDatabase()
    .query<
      { id: string; member_id: string; name: string; platform: string },
      [string, string]
    >(
      "SELECT id, member_id, name, platform FROM wt_agent_installs WHERE id = ? AND worktable_id = ? AND agent_id IS NULL"
    )
    .get(id, worktable.id)
  return row
    ? {
        id: row.id,
        memberId: row.member_id,
        name: row.name,
        platform: row.platform,
      }
    : null
}

/** The install becomes the agent that signed in at it, on that machine. */
export function completeInstall(
  id: string,
  agentId: string,
  machine: string | null
): void {
  requireTeamDatabase()
    .query(
      "UPDATE wt_agent_installs SET agent_id = ?, machine = ? WHERE id = ? AND agent_id IS NULL"
    )
    .run(agentId, machine, id)
}

/**
 * The machine a coding agent names in its requests, from the connector's
 * header. Only a short host name is kept; anything else is no machine.
 */
export function installMachine(request: Request | undefined): string | null {
  const raw = request?.headers.get(INSTALL_MACHINE_HEADER)?.trim()
  return raw && /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(raw) ? raw : null
}
