import { managesTeam } from "@worktable/types"
import { noteRevocation } from "./backup-urgency.ts"
import { APIError } from "better-auth/api"
import {
  ACCESS_LEVELS,
  accessForScopes,
  scopesForLevel,
  agentConnectionPlatform,
  clientIdForAgentLabel,
  clientIdForSignInPrincipal,
  defaultAgentNameForLabel,
  installForSignInPrincipal,
  isAgentPlatformId,
  scopesForGroups,
  type AgentConnection,
  type AgentPermissionGroup,
  type DirectAgentLabel,
} from "@worktable/types"
import { currentTeamWorktable, requireTeamDatabase } from "./team-database.ts"
import {
  bindTeamAgentCredential,
  changesOnlyAccess,
  createTeamAgent,
  currentRequestIdentity,
  listTeamAgents,
  requireTeamAgentAccessManager,
  requireTeamAgentAdministrator,
  requireTeamHuman,
  resolveTeamAgentCredential,
  teamMemberForIdentity,
  teamScopeCeiling,
  updateTeamAgent,
} from "./team-policy.ts"
import {
  hasScope,
  createToken,
  listTokens,
  revokeToken,
  setTokenScopes,
} from "./token-store.ts"
import { participantsByKey, resolveParticipant } from "./participant-store.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { teamDatabasePath } from "./team-database.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import { findTeamMemberById } from "./team-members.ts"

function credentialAgentId(key: string): string | null {
  const worktable = currentTeamWorktable()!
  return (
    requireTeamDatabase()
      .query<{ agent_id: string }, [string, string]>(
        `
    SELECT c.agent_id FROM wt_agent_credentials c JOIN wt_agents a ON a.id = c.agent_id
    WHERE c.credential_key = ? AND a.worktable_id = ? AND c.active = 1 AND a.active = 1
  `
      )
      .get(key, worktable.id)?.agent_id ?? null
  )
}

export async function listTeamAgentConnections(): Promise<AgentConnection[]> {
  const identity = currentRequestIdentity()
  // The management UI uses a human context. Internal name/delivery catalogs
  // read the same durable agents without inventing label-based identities.
  const db = requireTeamDatabase()
  const worktable = currentTeamWorktable()!
  const member = identity ? teamMemberForIdentity(identity) : null
  const allowed =
    identity?.principal.type === "human"
      ? new Set(listTeamAgents(identity).map((agent) => agent.id))
      : null
  const rows = db
    .query<
      {
        id: string
        actor_id: string
        participant_key: string
        name: string
        platform: string
        ownership: "personal" | "team"
        member_id: string | null
        owner_user_id: string | null
        active: number
        scope_ceiling: string | null
        space_ids: string | null
        mode: "on-demand" | "always-on"
        icon: string | null
        machine: string | null
        install_id: string | null
        join_requested_at: number | null
        access_cap: string | null
      },
      [string]
    >(
      `SELECT a.*, e.user_id AS owner_user_id, i.machine AS machine, i.id AS install_id FROM wt_agents a
       LEFT JOIN wt_enrollments e ON e.id = a.member_id AND e.worktable_id = a.worktable_id
       LEFT JOIN wt_agent_installs i ON i.agent_id = a.id AND i.worktable_id = a.worktable_id
       WHERE a.worktable_id = ? ORDER BY a.name, a.id`
    )
    .all(worktable.id)
  const [tokens, participants] = await Promise.all([
    listTokens(),
    participantsByKey(),
  ])
  return rows
    .filter((row) =>
      row.active === 1
        ? !allowed || allowed.has(row.id)
        : Boolean(
            member &&
            row.ownership === "personal" &&
            row.owner_user_id === member.userId &&
            db
              .query(
                "SELECT credential_key FROM wt_agent_credentials WHERE agent_id = ? AND credential_key LIKE 'oauth:%'"
              )
              .get(row.id)
          )
    )
    .map<AgentConnection>((row) => {
      const credentials = tokens.filter(
        (token) =>
          token.workspace === getWorkspaceRoot() &&
          !token.revokedAt &&
          credentialAgentId(token.principal.id) === row.id
      )
      // A row from WorkOS Agent Registration (retired) is still read, so an
      // agent with nothing else lists as what it was. Nothing can sign in
      // with it, so an agent that also has a token is that token's agent.
      const resource = db
        .query<
          { credential_key: string; active: number },
          [string]
        >("SELECT credential_key, active FROM wt_agent_credentials WHERE agent_id = ? AND (credential_key LIKE 'oauth:%' OR credential_key LIKE 'workos-agent:%') ORDER BY credential_key LIKE 'oauth:%' DESC, active DESC LIMIT 1")
        .get(row.id)
      const signIn = resource?.credential_key.startsWith("oauth:") ?? false
      const canManage = Boolean(
        row.active === 1 &&
        member &&
        (row.ownership === "personal"
          ? row.member_id === member.id
          : managesTeam(member.role))
      )
      const retiredOnly = Boolean(resource) && !signIn && !credentials.length
      const rawScopes = [
        ...new Set(credentials.flatMap((token) => token.scopes)),
      ]
      const scopes: string[] = teamScopeCeiling(row.scope_ceiling) ?? rawScopes
      // A sign-in's signed client id says which app it is; a token's label
      // does, and so does the app chosen for an agent's own address, since
      // Codex shares its signed client with ChatGPT Desktop.
      const target = {
        kind: "mcp-client" as const,
        clientId:
          (row.install_id ? clientIdForAgentLabel(row.platform) : null) ??
          (resource && signIn
            ? clientIdForSignInPrincipal(resource.credential_key)
            : null) ??
          clientIdForAgentLabel(row.platform),
      }
      return {
        id: row.id,
        displayName: row.name,
        platform: agentConnectionPlatform({
          platform: isAgentPlatformId(row.platform) ? row.platform : "other",
          target,
          displayName: row.name,
        }),
        icon: row.icon,
        ownership: row.ownership,
        memberId: row.member_id,
        ownerName:
          row.ownership === "personal" && row.member_id
            ? (findTeamMemberById(row.member_id)?.name ?? null)
            : null,
        spaceIds: row.space_ids === null ? null : JSON.parse(row.space_ids),
        canManage,
        canManageAccess:
          canManage ||
          Boolean(row.active === 1 && member && managesTeam(member.role)),
        authKind: signIn
          ? "oauth"
          : retiredOnly
            ? "agent-registration"
            : "local-token",
        canReconnect: Boolean(
          resource &&
          signIn &&
          (!resource.active || !row.active) &&
          row.ownership === "personal" &&
          row.owner_user_id === member?.userId
        ),
        access: accessForScopes(scopes),
        ...(row.join_requested_at !== null
          ? { joinRequestedAt: new Date(row.join_requested_at).toISOString() }
          : {}),
        ...(row.join_requested_at !== null &&
        row.active === 1 &&
        member &&
        managesTeam(member.role)
          ? { canApprove: true }
          : {}),
        ...(() => {
          // What an owner or admin chose holds for its member.
          const cap = teamScopeCeiling(row.access_cap)
          if (!cap || !member || managesTeam(member.role)) return {}
          const level = ACCESS_LEVELS.find((candidate) =>
            scopesForLevel(candidate).every((scope) => hasScope(cap, scope))
          )
          return level ? { maxAccess: level } : {}
        })(),
        target,
        mode: row.mode,
        participant: participants.get(row.participant_key) ?? null,
        machine: row.machine,
        scopes,
        connectedAt: credentials[0]?.createdAt ?? null,
        // Its latest use by any of its sign-ins.
        lastSeenAt:
          credentials
            .map((token) => token.lastUsedAt)
            .filter((at): at is string => at !== null)
            .sort()
            .at(-1) ?? null,
        permissionGroups: null,
      }
    })
}

export async function createTeamAgentConnection(input: {
  label: DirectAgentLabel | null
  displayName?: string
  icon?: string | null
  /** What its credential and ceiling grant. */
  scopes: string[]
}): Promise<{ token: string; connection: AgentConnection }> {
  const identity = currentRequestIdentity()!
  const member = requireTeamHuman(identity)
  const { scopes } = input
  if (!scopes.length)
    throw new APIError("BAD_REQUEST", {
      message: "Choose at least one kind of access",
    })
  return withCrossProcessLock(
    `${teamDatabasePath()}.agent-connections.lock`,
    { label: "Agent connection" },
    async () => {
      const previous = input.label
        ? listTeamAgents(identity).find(
            (agent) =>
              agent.active &&
              agent.ownership === "personal" &&
              agent.memberId === member.id &&
              agent.platform === input.label
          )
        : undefined
      const agent =
        previous ??
        createTeamAgent(
          {
            name:
              input.displayName ??
              defaultAgentNameForLabel(input.label) ??
              "My agent",
            platform: input.label ?? "other",
            ownership: "personal",
          },
          identity
        )
      let minted: Awaited<ReturnType<typeof createToken>> | undefined
      try {
        minted = await createToken({
          agent: agent.platform,
          scopes,
          user: member.userId,
        })
        bindTeamAgentCredential(
          agent.id,
          minted.metadata.principal.id,
          identity
        )
        updateTeamAgent(
          agent.id,
          {
            ...(input.displayName ? { name: input.displayName } : {}),
            ...(input.icon !== undefined ? { icon: input.icon } : {}),
            scopeCeiling: scopes,
          },
          identity
        )
        const resolved = resolveTeamAgentCredential(minted.metadata)!
        await resolveParticipant(resolved, {
          name: resolved.principal.displayName,
        })
        const connection = (await listTeamAgentConnections()).find(
          (item) => item.id === agent.id
        )!
        return { token: minted.token, connection }
      } catch (error) {
        if (minted) await revokeToken(minted.metadata.id)
        if (!previous) updateTeamAgent(agent.id, { active: false }, identity)
        throw error
      }
    }
  )
}

export async function updateTeamAgentConnection(
  id: string,
  changes: {
    displayName?: string
    icon?: string | null
    groups?: AgentPermissionGroup[]
    spaceIds?: string[] | null
  }
): Promise<AgentConnection | null> {
  const identity = currentRequestIdentity()!
  // Owners and admins set any agent's access; the rest stays with its owner.
  if (changesOnlyAccess(changes)) requireTeamAgentAccessManager(id, identity)
  else requireTeamAgentAdministrator(id, identity)
  const tokens = (await listTokens()).filter(
    (token) =>
      token.workspace === getWorkspaceRoot() &&
      !token.revokedAt &&
      credentialAgentId(token.principal.id) === id
  )
  const previousScopes: Array<{ id: string; scopes: string[] }> = []
  let agent: ReturnType<typeof updateTeamAgent>
  try {
    if (changes.groups)
      for (const token of tokens) {
        if (await setTokenScopes(token.id, scopesForGroups(changes.groups)))
          previousScopes.push({ id: token.id, scopes: token.scopes })
      }
    agent = updateTeamAgent(
      id,
      {
        ...(changes.displayName ? { name: changes.displayName } : {}),
        ...(changes.icon !== undefined ? { icon: changes.icon } : {}),
        ...(changes.spaceIds !== undefined
          ? { spaceIds: changes.spaceIds }
          : {}),
        ...(changes.groups
          ? { scopeCeiling: scopesForGroups(changes.groups) }
          : {}),
      },
      identity
    )
  } catch (error) {
    for (const token of previousScopes)
      await setTokenScopes(token.id, token.scopes).catch(() => false)
    throw error
  }
  if (changes.displayName) {
    const binding = requireTeamDatabase()
      .query<
        { participant_key: string },
        [string]
      >("SELECT participant_key FROM wt_agents WHERE id = ?")
      .get(agent.id)!
    await resolveParticipant(
      {
        agent: agent.platform,
        principal: {
          id: agent.actorId,
          type: "agent",
          displayName: agent.name,
          participantKey: binding.participant_key,
        },
      },
      { name: agent.name }
    )
  }
  return (
    (await listTeamAgentConnections()).find((item) => item.id === id) ?? null
  )
}

export function disconnectTeamAgentConnection(id: string): boolean {
  updateTeamAgent(id, { active: false }, currentRequestIdentity()!)
  // A member's own Cloud sign-in remembers when it was disconnected, so
  // signing in again afterwards can reconnect it (see team-cloud.ts).
  requireTeamDatabase()
    .query(
      "UPDATE wt_agent_credentials SET disconnected_at = ? WHERE agent_id = ? AND credential_key LIKE 'oauth:%' AND agent_id IN (SELECT id FROM wt_agents WHERE ownership = 'personal')"
    )
    .run(Math.floor(Date.now() / 1000) * 1000, id)
  noteRevocation()
  return true
}

/**
 * The Cloud sign-ins a disconnect ended, for the gateway to revoke. An agent
 * at its own install address isn't one: its WorkOS consent is shared by every
 * install of that app, so disconnecting it here ends only this one.
 */
export function disconnectedSignIns(id: string): string[] {
  if (!currentTeamWorktable()) return []
  return requireTeamDatabase()
    .query<{ credential_key: string }, [string]>(
      "SELECT credential_key FROM wt_agent_credentials WHERE agent_id = ? AND disconnected_at IS NOT NULL AND credential_key LIKE 'oauth:%'"
    )
    .all(id)
    .map((row) => row.credential_key)
    .filter((key) => !installForSignInPrincipal(key))
}
