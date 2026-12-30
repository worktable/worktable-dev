import {
  isAgentPlatformId,
  platformForAdapter,
  platformForClient,
  platformForName,
  type AgentPlatformId,
} from "./agent-platforms"
import type { ParticipantRef } from "./threads"
import { DEFAULT_AGENT_TOKEN_SCOPES } from "./mcp-clients"
import type { GrokBotCandidate, GrokBotConnection } from "./grok-bot"

export type AgentConnectionTarget =
  | { kind: "mcp-client"; clientId: string | null }
  | {
      kind: "agent-adapter"
      adapter: string
      installationId: string
      /** Stable participant name reported by the adapter, independent of an owner label. */
      participantName?: string
    }

export type AgentConnectionAuthKind =
  | "local-token"
  | "oauth"
  /**
   * WorkOS Agent Registration, retired. Still read from connections made
   * with it: they list, and can only be disconnected.
   */
  | "agent-registration"

export type AgentPermissionGroup =
  | "workspace-read"
  | "workspace-write"
  | "conversations"
  | "export"
  | "comment-replies"
  | "conversations-read"

/**
 * Scopes each access group grants. Read includes export: an agent that can read everything can already copy it.
 *
 * Agents hold groups, and every Worktable expands them with this table on each
 * request, so a scope added here reaches every connected agent with the group.
 * Add a scope to a group only when it fits what the group promises. A new kind
 * of authority gets a new group, which no existing agent has until someone
 * chooses an access level with it. `agent-connections.test.ts` pins this table.
 */
export const AGENT_PERMISSION_GROUP_SCOPES: Record<
  AgentPermissionGroup,
  readonly string[]
> = {
  conversations: ["threads:read", "threads:write", "threads:participate"],
  "workspace-read": [
    "annotations:read",
    "documents:read",
    "docs:read",
    "records:read",
    "search:read",
    "widgets:read",
  ],
  "workspace-write": [
    "annotations:read",
    "annotations:write",
    "documents:read",
    "documents:write",
    "docs:read",
    "docs:write",
    "records:read",
    "records:write",
    "search:read",
    "widgets:read",
    "widgets:write",
  ],
  export: ["workspace:export"],
  // Replying to comments sent to the agent, for Read and Reply.
  "comment-replies": ["annotations:reply"],
  // Reading threads without posting or claiming, for Read Only.
  "conversations-read": ["threads:read"],
}

/** What an owner chooses for an agent. Edit is the default. */
export type AccessLevel = "edit" | "read-reply" | "read-only"

/**
 * What an agent may do: a level, or Custom for any other access, such as a
 * combination of the checkboxes that came before levels. Custom keeps exactly
 * what it has until the owner picks a level.
 */
export type AgentAccess = AccessLevel | "custom"

export const ACCESS_LEVELS: readonly AccessLevel[] = [
  "edit",
  "read-reply",
  "read-only",
]

export const DEFAULT_ACCESS_LEVEL: AccessLevel = "edit"

/** The exact groups each level grants. */
export const ACCESS_LEVEL_GROUPS: Readonly<
  Record<AccessLevel, readonly AgentPermissionGroup[]>
> = {
  edit: ["conversations", "workspace-read", "workspace-write", "export"],
  "read-reply": [
    "conversations",
    "workspace-read",
    "export",
    "comment-replies",
  ],
  "read-only": ["workspace-read", "export", "conversations-read"],
}

export function isAccessLevel(value: unknown): value is AccessLevel {
  return ACCESS_LEVELS.includes(value as AccessLevel)
}

export function permissionGroupsForLevel(
  level: AccessLevel
): AgentPermissionGroup[] {
  return [...ACCESS_LEVEL_GROUPS[level]]
}

/** Whether an agent at this level claims what's sent to it, as an always-on agent must. */
export function levelReceivesMessages(level: AccessLevel): boolean {
  return ACCESS_LEVEL_GROUPS[level].includes("conversations")
}

/**
 * The access checkboxes that came before levels. A Cloud from before levels
 * still sends and lists them, so requests carry them beside the level.
 */
export interface CheckboxAccess {
  threads: boolean
  read: boolean
  edit: boolean
}

/** The groups checkboxes granted. */
export function groupsForCheckboxes(
  access: CheckboxAccess
): AgentPermissionGroup[] {
  const groups: AgentPermissionGroup[] = []
  if (access.threads) groups.push("conversations")
  if (access.read || access.edit) groups.push("workspace-read", "export")
  if (access.edit) groups.push("workspace-write")
  return groups
}

/** The checkboxes closest to a level without granting more than it. */
export function checkboxesForLevel(level: AccessLevel): CheckboxAccess {
  return {
    threads: levelReceivesMessages(level),
    read: true,
    edit: level === "edit",
  }
}

function isCheckboxAccess(value: unknown): value is CheckboxAccess {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const access = value as Record<string, unknown>
  return (
    typeof access["threads"] === "boolean" &&
    typeof access["read"] === "boolean" &&
    typeof access["edit"] === "boolean"
  )
}

/**
 * The groups a request chooses: its `level`, else its `access` as a level or
 * as checkboxes from a Cloud before levels. Undefined when it chooses none;
 * null when what it sends is malformed or grants nothing.
 */
export function requestedGroups(
  level: unknown,
  access: unknown
): AgentPermissionGroup[] | null | undefined {
  if (level !== undefined)
    return isAccessLevel(level) ? permissionGroupsForLevel(level) : null
  if (access === undefined) return undefined
  if (isAccessLevel(access)) return permissionGroupsForLevel(access)
  if (!isCheckboxAccess(access)) return null
  const groups = groupsForCheckboxes(access)
  return groups.length ? groups : null
}

/** An agent's access as a response states it: a level, or checkboxes from a Cloud before levels. */
export function accessFromResponse(value: unknown): AgentAccess | null {
  if (value === "custom" || isAccessLevel(value)) return value
  if (!isCheckboxAccess(value)) return null
  return accessForGroups(groupsForCheckboxes(value))
}

/**
 * Group sets the access checkboxes made before levels. Threads, Read and Edit
 * together is Edit; an agent with any other set shows as Custom and keeps it.
 */
const CHECKBOX_GROUP_SETS: readonly (readonly AgentPermissionGroup[])[] = [
  ["conversations"],
  ["workspace-read", "export"],
  ["conversations", "workspace-read", "export"],
  ["workspace-read", "export", "workspace-write"],
]

/** Every set of groups an owner can have chosen, newest first. */
const CHOSEN_GROUP_SETS: readonly (readonly AgentPermissionGroup[])[] = [
  ...ACCESS_LEVELS.map((level) => ACCESS_LEVEL_GROUPS[level]),
  ...CHECKBOX_GROUP_SETS,
]

type PermissionGroupTable = Readonly<
  Partial<Record<AgentPermissionGroup, readonly string[]>>
>

/**
 * The table as it stood before each change, newest first. When a scope joins a
 * group, add the table from before the change here: access stored as a scope
 * list is then still recognized as the access it was made from. A new group
 * needs no entry, since no earlier list can hold it.
 */
const EARLIER_AGENT_PERMISSION_GROUP_SCOPES: readonly PermissionGroupTable[] = [
  // Before 28 Aug 2026, when documents:* joined the read and edit groups.
  {
    conversations: ["threads:read", "threads:write", "threads:participate"],
    "workspace-read": [
      "annotations:read",
      "docs:read",
      "records:read",
      "search:read",
      "widgets:read",
    ],
    "workspace-write": [
      "annotations:read",
      "annotations:write",
      "docs:read",
      "docs:write",
      "records:read",
      "records:write",
      "search:read",
      "widgets:read",
      "widgets:write",
    ],
    export: ["workspace:export"],
  },
]

/**
 * Default agent token scopes as they stood before each change, newest first.
 * A token minted with one of these grants today's default, so a scope added to
 * the default reaches agents connected before it.
 */
const EARLIER_DEFAULT_TOKEN_SCOPES: readonly (readonly string[])[] = [
  // Before documents:read and documents:write joined the default.
  [
    "docs:*",
    "widgets:*",
    "records:*",
    "annotations:*",
    "threads:read",
    "threads:write",
    "search:read",
  ],
]

/**
 * What a sign-in through Worktable Cloud carries before the agent's own access
 * narrows it: all content and nothing that administers the Worktable.
 * Wildcards, so a new content tool is covered without signing in again.
 */
export const CLOUD_SIGN_IN_SCOPES: readonly string[] = [
  "documents:*",
  "docs:*",
  "widgets:*",
  "records:*",
  "annotations:*",
  "threads:*",
  "search:read",
  "workspace:export",
]

/** The scopes groups grant under a table, or null when the table lacks one of them. */
function scopesForGroupsIn(
  table: PermissionGroupTable,
  groups: readonly AgentPermissionGroup[]
): string[] | null {
  if (groups.some((group) => !table[group])) return null
  return [...new Set(groups.flatMap((group) => table[group]!))]
}

export function scopesForGroups(
  groups: readonly AgentPermissionGroup[]
): string[] {
  return scopesForGroupsIn(AGENT_PERMISSION_GROUP_SCOPES, groups)!
}

export function scopesForLevel(level: AccessLevel): string[] {
  return scopesForGroups(ACCESS_LEVEL_GROUPS[level])
}

/** The lowest level whose scopes include a scope, or null for a scope no level grants. */
export function levelForScope(scope: string): AccessLevel | null {
  for (const level of [...ACCESS_LEVELS].reverse())
    if (scopesForLevel(level).includes(scope)) return level
  return null
}

function sameScopes(a: readonly string[], b: readonly string[]): boolean {
  const left = new Set(a)
  const right = new Set(b)
  return left.size === right.size && [...left].every((scope) => right.has(scope))
}

/** The level a set of groups is exactly, or Custom. */
export function accessForGroups(groups: readonly string[]): AgentAccess {
  return (
    ACCESS_LEVELS.find((level) => sameScopes(groups, ACCESS_LEVEL_GROUPS[level])) ??
    "custom"
  )
}

/**
 * The groups a stored scope list was made from: the list is exactly what one
 * chosen set of groups granted under this table or an earlier one. Null for
 * any other list, such as a token minted with chosen scopes.
 */
export function groupsForStoredScopes(
  scopes: readonly string[]
): AgentPermissionGroup[] | null {
  for (const table of [
    AGENT_PERMISSION_GROUP_SCOPES,
    ...EARLIER_AGENT_PERMISSION_GROUP_SCOPES,
  ])
    for (const groups of CHOSEN_GROUP_SETS) {
      const granted = scopesForGroupsIn(table, groups)
      if (granted && sameScopes(scopes, granted)) return [...groups]
    }
  return null
}

function isDefaultTokenScopes(scopes: readonly string[]): boolean {
  return [DEFAULT_AGENT_TOKEN_SCOPES, ...EARLIER_DEFAULT_TOKEN_SCOPES].some(
    (defaults) => sameScopes(scopes, defaults)
  )
}

/**
 * What a stored scope list grants now. A list made from chosen groups grants
 * those groups as the table defines them today, so a scope added to a group
 * reaches agents connected before it. Any other list grants exactly what it
 * names.
 */
export function currentScopesForStored(scopes: readonly string[]): string[] {
  const groups = groupsForStoredScopes(scopes)
  if (groups) return scopesForGroups(groups)
  if (EARLIER_DEFAULT_TOKEN_SCOPES.some((earlier) => sameScopes(scopes, earlier)))
    return [...DEFAULT_AGENT_TOKEN_SCOPES]
  return [...scopes]
}

/**
 * The access a credential's scopes amount to. A token made with the default
 * scopes, as the CLI makes them, reads, edits and takes part in threads, so
 * it shows as Edit; it keeps its scopes until the owner picks a level. So does
 * an agent signed in through Cloud, which a Team keeps with all that sign-in
 * carries.
 */
export function accessForScopes(scopes: readonly string[]): AgentAccess {
  const groups = groupsForStoredScopes(scopes)
  if (groups) return accessForGroups(groups)
  return isDefaultTokenScopes(scopes) || sameScopes(scopes, CLOUD_SIGN_IN_SCOPES)
    ? "edit"
    : "custom"
}

/**
 * Whether an agent answers what's sent to it on its own. `kind` is how its app
 * does it: a chat that watches Worktable, a session waiting for it, an
 * agent Worktable calls, or a cloud task Worktable fires. Absent when the
 * agent picks things up only the next time someone uses it.
 */
export interface AutoReply {
  kind: "chat" | "session" | "called" | "task"
  state: "on" | "off" | "attention"
  /** What a watching chat covers; absent means every Space. */
  spaceIds?: string[]
  /** A task's test fire is out, waiting for the agent to check in. */
  testing?: boolean
  /** What needs attention, in a line for the owner. */
  error?: string
  /** A page the agent follows itself to turn it on, named in the prompt to paste. */
  setupUrl?: string
  /**
   * Kept once on Cloud for every Worktable the agent is in (agent-router
   * preview): set up on the agent's Cloud page, at `url`.
   */
  cloud?: {
    url: string
    /** Cloud keeps it now, for every Worktable the agent is in. */
    on: boolean
    /** A task set up in this Worktable before still exists, and can be removed here. */
    local?: boolean
  }
}

export interface AgentConnection {
  ownership?: "personal" | "team"
  memberId?: string | null
  /** null follows current and future member Space access; an array narrows it. */
  spaceIds?: string[] | null
  /** On a Team, the name of the person whose own agent this is. */
  ownerName?: string | null
  /** May change its name, icon and Spaces: its owner, or for a Team agent an owner or admin. */
  canManage?: boolean
  /**
   * May change its access or remove it: anyone who can manage it, and on a
   * Team any owner or admin. Absent off Teams, where `canManage` decides.
   */
  canManageAccess?: boolean
  canReconnect?: boolean
  /**
   * On a Team: when a member's agent asked to join, while it waits for an
   * owner or admin to approve it. Absent once it may work here.
   */
  joinRequestedAt?: string
  /** On a Team, the viewer is an owner or admin who may approve this waiting agent. */
  canApprove?: boolean
  /**
   * On a Team, the most access a member may give their own agent: what an
   * owner or admin chose for it. Absent when the viewer isn't limited.
   */
  maxAccess?: AccessLevel
  id: string
  authKind: AgentConnectionAuthKind
  /** The agent's name, which is also its name in threads. The owner can change it. */
  displayName: string
  platform: AgentPlatformId
  /** A Lucide icon name chosen by the owner, or null for the platform's logo. */
  icon: string | null
  /** Null when the owner cannot change this agent's access here. */
  access: AgentAccess | null
  target: AgentConnectionTarget
  mode: "on-demand" | "always-on"
  participant: ParticipantRef | null
  machine: string | null
  scopes: string[]
  /**
   * OAuth grants can be inventoried before their first successful MCP call.
   * WorkOS does not expose the grant timestamp, so this is null until the
   * gateway records first use.
   */
  connectedAt: string | null
  lastSeenAt: string | null
  /**
   * Null means the provider owns the grant shape (local tokens and today's
   * OAuth clients). Hosted managed agents expose editable permission groups.
   */
  permissionGroups: AgentPermissionGroup[] | null
  /**
   * An app that reaches this Worktable through Worktable Link. Cloud holds
   * its sign-in and access, and manages it at `manageUrl`.
   */
  link?: { manageUrl: string }
  autoReply?: AutoReply
  /**
   * The owner's Worktables the agent works in, this one first, once Cloud
   * keeps the one agent list (agent-router preview). `cloudUrl` is its page
   * on Cloud when Cloud keeps it. Absent: the page stays as it was.
   */
  reach?: {
    worktables: string[]
    cloudUrl?: string
    /** For one connected straight here: Cloud's MCP address it can move to. */
    cloudMcpUrl?: string
  }
}

export interface AgentConnectionInventory {
  connections: AgentConnection[]
  grokBots?: GrokBotConnection[]
  grokBotCandidates?: GrokBotCandidate[]
  /** OAuth resource for the Grok connector, including a Worktable Link resource. */
  grokBotMcpUrl?: string | null
  /**
   * Provider inventories that could not be loaded. Connections from other
   * auth kinds remain complete and actionable.
   */
  unavailableAuthKinds?: AgentConnectionAuthKind[]
}

/**
 * The platform an agent is. A client id that names an app decides: a label
 * made here, or a vendor's signed client metadata URL. Otherwise the recorded
 * platform, else the name, which is all some sign-ins carry.
 */
export function agentConnectionPlatform(
  connection: Pick<AgentConnection, "platform" | "target" | "displayName">
): AgentPlatformId {
  const fromClient =
    connection.target.kind === "mcp-client"
      ? platformForClient(connection.target.clientId)
      : "other"
  if (fromClient !== "other") return fromClient
  if (isAgentPlatformId(connection.platform) && connection.platform !== "other")
    return connection.platform
  if (connection.target.kind === "agent-adapter")
    return platformForAdapter(connection.target.adapter)
  return platformForName(connection.displayName)
}

/**
 * Whether an agent connects from a Codex host: Codex CLI, or ChatGPT Desktop's
 * own MCP servers, which run on Codex. These connect without MCP Events, so
 * they answer only while a chat keeps waiting.
 */
export function agentConnectionOnCodexHost(
  connection: Pick<AgentConnection, "platform" | "target" | "displayName">
): boolean {
  const platform = agentConnectionPlatform(connection)
  return platform === "codex" || platform === "chatgpt-desktop"
}
