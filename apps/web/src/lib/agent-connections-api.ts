import { browserTeamMemberId } from "./team-context"
import {
  accessFromResponse,
  agentConnectionPlatform,
  checkboxesForLevel,
  isAccessLevel,
  levelReceivesMessages,
  type AccessLevel,
  type AgentAccess,
  type AgentConnection,
  type DirectAgentLabel,
  type AgentPlatformId,
  type AgentConnectionInventory,
} from "@worktable/types"
import { fetchJSON } from "./http"

export { agentConnectionPlatform }

/** An agent as the list reads it: on Cloud, from the gateway or the workspace. */
export type ListedAgentConnection = AgentConnection & {
  requestScope?: "workspace"
}
export type ListedAgentInventory = Omit<
  AgentConnectionInventory,
  "connections"
> & {
  connections: ListedAgentConnection[]
}

/**
 * A chosen level as requests carry it. A Cloud from before levels reads the
 * checkboxes beside it, which never grant more than the level.
 */
export function accessRequest(level: AccessLevel): {
  level: AccessLevel
  access: ReturnType<typeof checkboxesForLevel>
} {
  return { level, access: checkboxesForLevel(level) }
}

/**
 * An agent's access as a level or Custom, whichever shape it came in. Cloud
 * lists a `level` beside the checkboxes that Worktables before levels read.
 */
function responseAccess(connection: AgentConnection) {
  const { level } = connection as AgentConnection & { level?: unknown }
  return accessFromResponse(level ?? connection.access)
}

/** An inventory with each agent's access as a level or Custom. */
function withAccessLevels<T extends { connections: AgentConnection[] }>(
  inventory: T
): T {
  return {
    ...inventory,
    connections: inventory.connections.map((connection) => ({
      ...connection,
      access: responseAccess(connection),
    })),
  }
}

export function connectionsQuery(cloud: boolean) {
  return {
    queryKey: ["agent-connections", cloud],
    queryFn: () => listAgentConnections({ workspaceAgentsOnCloud: cloud }),
  }
}

function connectionPath(id: string, scope?: "workspace"): string {
  return `/api/agent-connections/${encodeURIComponent(id)}${scope ? "?scope=workspace" : ""}`
}

/**
 * Every agent connected to this Worktable. On Cloud, sign-ins such as Claude
 * and ChatGPT come from the gateway, and agents paired with the workspace from
 * the workspace itself (`scope=workspace`), so the two lists are merged.
 */
export async function listAgentConnections(
  options: { workspaceAgentsOnCloud?: boolean } = {}
): Promise<ListedAgentInventory> {
  if (!options.workspaceAgentsOnCloud || browserTeamMemberId()) {
    return withAccessLevels(
      await fetchJSON<ListedAgentInventory>("/api/agent-connections")
    )
  }
  const [signIns, paired] = await Promise.all([
    fetchJSON<AgentConnectionInventory>("/api/agent-connections"),
    fetchJSON<AgentConnectionInventory>(
      "/api/agent-connections?scope=workspace"
    ).catch(() => null),
  ])
  return withAccessLevels({
    grokBots: paired?.grokBots,
    grokBotCandidates: paired?.grokBotCandidates,
    grokBotMcpUrl: paired?.grokBotMcpUrl,
    connections: [
      ...(paired?.connections ?? []).map((connection) => ({
        ...connection,
        requestScope: "workspace" as const,
      })),
      ...signIns.connections,
    ],
    unavailableAuthKinds: [
      ...(signIns.unavailableAuthKinds ?? []),
      ...(paired ? [] : (["local-token"] as const)),
    ],
  })
}

/** A coding agent's own address on Cloud, for the command its Add step shows. */
export function createInstallAddress(input: {
  platform: "codex" | "claude-code"
  name: string
}): Promise<{ id: string; mcpUrl: string }> {
  return fetchJSON("/api/agent-connections/installs", {
    method: "POST",
    body: JSON.stringify(input),
  })
}

export function disconnectAgentConnection(
  connection: ListedAgentConnection
): Promise<{ ok: true }> {
  return fetchJSON(connectionPath(connection.id, connection.requestScope), {
    method: "DELETE",
  })
}

/**
 * On a Team, an owner or admin lets a member's agent that asked to join work
 * here, at the access chosen. Declining is removing it.
 */
export function approveAgentConnection(
  connection: ListedAgentConnection,
  level: AccessLevel
): Promise<{ ok: true; connection: AgentConnection | null }> {
  return fetchJSON(
    `/api/agent-connections/${encodeURIComponent(connection.id)}/approve`,
    { method: "POST", body: JSON.stringify({ level }) }
  )
}

function cloudTaskPath(connection: ListedAgentConnection, action = ""): string {
  return `/api/agent-connections/${encodeURIComponent(connection.id)}/cloud-task${action}${connection.requestScope ? "?scope=workspace" : ""}`
}

/**
 * Save the API trigger of Claude's scheduled task and test it. A field left
 * out keeps the saved one; the server never sends either back.
 */
export function saveCloudTask(
  connection: ListedAgentConnection,
  trigger: { url?: string; token?: string }
): Promise<{ ok: true }> {
  return fetchJSON(cloudTaskPath(connection), {
    method: "PUT",
    body: JSON.stringify(trigger),
  })
}

/** Test the saved trigger again. */
export function testCloudTask(
  connection: ListedAgentConnection
): Promise<{ ok: true }> {
  return fetchJSON(cloudTaskPath(connection, "/test"), { method: "POST" })
}

export function removeCloudTask(
  connection: ListedAgentConnection
): Promise<{ ok: true }> {
  return fetchJSON(cloudTaskPath(connection), { method: "DELETE" })
}

export function renameAgentConnection(
  connectionId: string,
  displayName: string
): Promise<{ ok: true }> {
  return fetchJSON(
    `/api/agent-connections/${encodeURIComponent(connectionId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ displayName }),
    }
  )
}

/** The owner's changes to an agent: its name, its icon (null for its platform's logo), and its access. */
export function updateAgentConnection(
  connectionId: string,
  changes: {
    displayName?: string
    icon?: string | null
    access?: AccessLevel
    spaceIds?: string[] | null
  },
  scope?: "workspace"
): Promise<{ ok: true; connection: AgentConnection }> {
  const { access, ...rest } = changes
  return fetchJSON(connectionPath(connectionId, scope), {
    method: "PATCH",
    body: JSON.stringify({ ...rest, ...(access ? accessRequest(access) : {}) }),
  })
}

/** On Cloud, how a sign-in agent such as Claude or ChatGPT appears in threads. */
export function updateSignInAgent(
  clientId: string,
  changes: {
    displayName?: string
    icon?: string | null
    platform?: AgentPlatformId
    threads?: boolean
  }
): Promise<{ ok: true }> {
  return fetchJSON(
    `/api/agent-connections/sign-ins/${encodeURIComponent(clientId)}`,
    { method: "PUT", body: JSON.stringify(changes) }
  )
}

/** The agent an app already is here, if it was connected before. */
export async function getAppAgent(
  label: DirectAgentLabel
): Promise<{ connection: AgentConnection | null }> {
  const { connection } = await fetchJSON<{
    connection: AgentConnection | null
  }>(`/api/agent-connections/apps/${encodeURIComponent(label)}`)
  return {
    connection: connection && {
      ...connection,
      access: responseAccess(connection),
    },
  }
}

/**
 * Connect an app with a credential made here, named and with the access its
 * owner chose. The token is returned once.
 */
export function connectAgentApp(input: {
  client: DirectAgentLabel | null
  displayName?: string
  icon?: string | null
  /** Absent, an app connected before keeps its access; a new one gets Edit. */
  access?: AccessLevel
}): Promise<{ token: string; connection: AgentConnection }> {
  const { access, ...rest } = input
  return fetchJSON("/api/agent-connections", {
    method: "POST",
    body: JSON.stringify({ ...rest, ...(access ? accessRequest(access) : {}) }),
  })
}

/**
 * Save an owner's changes to an agent. A sign-in agent on Cloud also appears
 * in this workspace's threads: its name and icon go there first, so if Cloud
 * then fails, saving again completes both, and its Threads access only once
 * Cloud has accepted it, so a refused change never hides an agent that can
 * still take part.
 */
export async function saveAgentChanges(
  connection: ListedAgentConnection,
  changes: {
    name: string
    icon: string | null
    access: AgentAccess | null
    spaceIds?: string[] | null
  }
): Promise<void> {
  const name = changes.name.trim()
  const renamed = name !== connection.displayName
  const iconChanged = changes.icon !== (connection.icon ?? null)
  const shownPlatform = agentConnectionPlatform(connection)
  // A Worktable Link app is an OAuth client too, but Cloud holds its sign-in:
  // only its Spaces change here.
  const signInClient =
    !connection.link &&
    connection.requestScope !== "workspace" &&
    connection.ownership === undefined &&
    connection.authKind === "oauth" &&
    connection.target.kind === "mcp-client"
      ? connection.target.clientId
      : null
  if (signInClient) {
    await updateSignInAgent(signInClient, {
      displayName: name,
      icon: changes.icon,
      // Never record "other" over a platform the workspace already knows.
      platform: shownPlatform === "other" ? undefined : shownPlatform,
    })
  }
  // A connection reports access only where it can be changed; Custom stays
  // until a level is picked.
  const level = isAccessLevel(changes.access) ? changes.access : null
  const accessChanged =
    level !== null && connection.access != null && level !== connection.access
  const spacesChanged =
    changes.spaceIds !== undefined &&
    JSON.stringify(changes.spaceIds) !==
      JSON.stringify(connection.spaceIds ?? null)
  if (renamed || iconChanged || accessChanged || spacesChanged) {
    await updateAgentConnection(
      connection.id,
      {
        ...(renamed ? { displayName: name } : {}),
        ...(spacesChanged ? { spaceIds: changes.spaceIds } : {}),
        ...(iconChanged ? { icon: changes.icon } : {}),
        ...(accessChanged && level ? { access: level } : {}),
      },
      connection.requestScope
    )
  }
  // In Threads unless it can't reply there; Custom keeps what it has.
  const shown = changes.access ?? connection.access
  if (signInClient && shown !== "custom") {
    await updateSignInAgent(signInClient, {
      threads: isAccessLevel(shown) ? levelReceivesMessages(shown) : true,
    })
  }
}
