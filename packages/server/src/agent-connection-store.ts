import { requireTeamDatabase, teamsEnabled } from "./team-database.ts"
import {
  createTeamAgentConnection,
  disconnectTeamAgentConnection,
  listTeamAgentConnections,
  updateTeamAgentConnection,
} from "./team-agent-connections.ts"
import {
  approveTeamAgent,
  currentRequestIdentity,
  requireWaitingTeamAgent,
} from "./team-policy.ts"
import { createHash, randomUUID } from "node:crypto"
import { chmod, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import type {
  AgentConnection,
  AgentConnectionTarget,
  AgentPermissionGroup,
  AgentPlatformId,
  DirectAgentLabel,
  ParticipantRef,
} from "@worktable/types"
import {
  accessForScopes,
  AGENT_PLATFORMS,
  agentConnectionPlatform,
  clientIdForAgentLabel,
  clientIdForSignInPrincipal,
  defaultAgentNameForLabel,
  isAgentPlatformId,
  platformForAdapter,
  DEFAULT_ACCESS_LEVEL,
  permissionGroupsForLevel,
  platformForClient,
  scopesForGroups,
} from "@worktable/types"
import { ensureAppDir } from "./app-storage.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import {
  participantKey,
  participantsByKey,
  resolveParticipant,
} from "./participant-store.ts"
import {
  createToken,
  listTokens,
  revokeToken,
  rotateAgentToken,
  setTokenScopes,
  verifyToken,
  type TokenIdentity,
  type TokenMetadata,
} from "./token-store.ts"
import { linkedManagementUrl } from "./linked-runtime.ts"
import { linkedCloudOrigin } from "./cloud-account.ts"
import { listSpaces } from "./store.ts"
import { ensureWorkspaceManifest, getWorkspaceRoot } from "./workspace.ts"
import { cloudMembers, forgetCloudMembers } from "./cloud-agent-list.ts"
import type { LinkedMember } from "@worktable/hosted-contract"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { logError } from "./debug-log.ts"
import { readGrokBots } from "./grok-bot-store.ts"
import {
  localSpaceLimit,
  noteAgentConnectionsWritten,
} from "./local-agent-spaces.ts"

interface StoredAgentConnection {
  id: string
  workspace: string
  target: AgentConnectionTarget
  mode: AgentConnection["mode"]
  participant: ParticipantRef | null
  machine: string | null
  credentialId: string
  connectedAt: string
  displayName?: string
  /** Recorded when the agent first connects; never taken from later requests. */
  platform?: AgentPlatformId
  /** A Lucide icon name the owner chose instead of the platform's logo. */
  icon?: string
  /**
   * An agent set up outside pairing is its label: the record follows the
   * label's newest active credential when setup issues a new one.
   */
  agentLabel?: string
  /**
   * The only Spaces its owner lets it work in; absent means every Space.
   * Kept when it reconnects or its credential rotates.
   */
  spaceIds?: string[]
  /** Its participant key, recorded with `spaceIds` so policy finds the limit. */
  participantKey?: string
}

/**
 * How a sign-in agent (Claude or ChatGPT on Worktable Cloud) appears here.
 * Its access and grant live with Cloud; its thread name lives with its
 * participant.
 */
interface StoredSignInPresentation {
  principalId: string
  platform?: AgentPlatformId
  icon?: string
  /**
   * False when its owner took Threads away on Cloud, which enforces it; here
   * it only keeps the agent out of thread recipients.
   */
  threads?: boolean
  /** The only Spaces its owner lets it work in here; absent means every Space. */
  spaceIds?: string[]
}

/**
 * An app that reached this Worktable through Worktable Link, recorded on its
 * first request. Cloud holds its sign-in and access, so it is managed there.
 */
interface StoredLinkedApp {
  workspace: string
  principalId: string
  displayName: string
  /** Its thread participant's key, so it shows under its thread name. */
  participantKey: string
  platform: AgentPlatformId
  connectedAt: string
  /** The only Spaces its owner lets it work in here; absent means every Space. */
  spaceIds?: string[]
  /** The direct connection it took over with Add to Your Worktables. */
  movedFrom?: string
  /**
   * That connection's credential, retired then. Connected again, the
   * connection has a new one, and its own Spaces again.
   */
  movedCredential?: string
  /** The picture its owner chose for that connection. */
  icon?: string
}

interface AgentConnectionFile {
  type: "worktable.agent-connections"
  version: 1
  connections: StoredAgentConnection[]
  signIns?: StoredSignInPresentation[]
  linkedApps?: StoredLinkedApp[]
}

let mutationQueue: Promise<unknown> = Promise.resolve()
let tmpCounter = 0

function connectionFile(): string {
  return join(ensureAppDir(), "agent-connections.json")
}

function serialized<T>(run: () => Promise<T>): Promise<T> {
  const locked = () =>
    withCrossProcessLock(
      `${connectionFile()}.lock`,
      { label: "Agent connection state" },
      run
    )
  const next = mutationQueue.then(locked, locked)
  mutationQueue = next.catch(() => undefined)
  return next
}

function emptyFile(): AgentConnectionFile {
  return {
    type: "worktable.agent-connections",
    version: 1,
    connections: [],
  }
}

async function loadFile(): Promise<AgentConnectionFile> {
  try {
    const parsed = JSON.parse(
      await readFile(connectionFile(), "utf8")
    ) as Partial<AgentConnectionFile>
    if (
      parsed.type !== "worktable.agent-connections" ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.connections)
    ) {
      throw new Error("Invalid agent connection file")
    }
    return parsed as AgentConnectionFile
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyFile()
    throw error
  }
}

async function saveFile(file: AgentConnectionFile): Promise<void> {
  const path = connectionFile()
  const tmp = `${path}.tmp-${process.pid}-${tmpCounter++}`
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8")
  await chmod(tmp, 0o600)
  await rename(tmp, path)
  noteAgentConnectionsWritten()
}

async function notifyThreadParticipantsChanged(): Promise<void> {
  try {
    notifyWorkspaceChange({ type: "participants" })
    for (const space of await listSpaces()) {
      notifyWorkspaceChange({ type: "participants", spaceId: space.id })
    }
  } catch (error) {
    console.error(
      "[agent-connections] connection state changed, but participant invalidation failed:",
      logError(error)
    )
  }
}

function stableConnectionKey(
  target: AgentConnectionTarget,
  machine: string | null,
  credentialId: string
): string {
  return target.kind === "agent-adapter"
    ? `adapter:${target.adapter}:${target.installationId}`
    : `mcp:${target.clientId ?? "agent"}:${
        machine?.toLowerCase() ?? `credential:${credentialId}`
      }`
}

function connectionId(
  target: AgentConnectionTarget,
  machine: string | null,
  workspace: string,
  credentialId: string
): string {
  return `acn_${createHash("sha256")
    .update(
      `${workspace}\0${stableConnectionKey(target, machine, credentialId)}`
    )
    .digest("base64url")
    .slice(0, 20)}`
}

/** The id of the connection `upsertAgentConnection` records for these inputs. */
export function agentConnectionIdFor(
  target: AgentConnectionTarget,
  machine: string | null,
  credentialId: string
): string {
  return connectionId(target, machine, getWorkspaceRoot(), credentialId)
}

export async function upsertAgentConnection(input: {
  target: AgentConnectionTarget
  mode: AgentConnection["mode"]
  participant: ParticipantRef | null
  machine: string | null
  credentialId: string
  displayName?: string
  /** Applied to a new agent only; the owner changes it afterwards. */
  icon?: string
}): Promise<boolean> {
  let carryName: { token: TokenMetadata; name: string } | undefined
  const stored = await serialized(async () => {
    const file = await loadFile()
    const workspace = getWorkspaceRoot()
    const id = connectionId(
      input.target,
      input.machine,
      workspace,
      input.credentialId
    )
    const tokens = await listTokens()
    const tokenById = new Map(tokens.map((token) => [token.id, token]))
    const tokenIndexById = new Map(
      tokens.map((token, index) => [token.id, index])
    )
    const existing = file.connections.find((connection) => connection.id === id)
    const participantsChanged =
      !existing ||
      existing.mode !== input.mode ||
      existing.participant?.id !== input.participant?.id
    if (existing) {
      const incomingToken = tokenById.get(input.credentialId)
      const existingTokenIndex = tokenIndexById.get(existing.credentialId)
      const incomingTokenIndex = tokenIndexById.get(input.credentialId)
      if (
        !incomingToken ||
        incomingToken.workspace !== workspace ||
        incomingToken.revokedAt !== null ||
        (existingTokenIndex !== undefined &&
          incomingTokenIndex !== undefined &&
          existingTokenIndex > incomingTokenIndex)
      ) {
        // A delayed completion may arrive after a newer pairing has already
        // installed and recorded its credential. Never point the semantic
        // connection back at an older or concurrently revoked token.
        return false
      }
      if (
        existing.participant === null &&
        existing.displayName &&
        input.participant &&
        input.participant.name !== existing.displayName
      ) {
        carryName = { token: incomingToken, name: existing.displayName }
      }
      existing.id = id
      existing.workspace = workspace
      existing.target = input.target
      existing.mode = input.mode
      existing.participant = input.participant
      existing.machine = input.machine
      // Credential rotation is not a rename. The explicit rename route owns
      // later changes, but an unlabeled legacy row can accept its first name.
      existing.displayName ??= input.displayName
      const replacedCredentialId =
        existing.credentialId === input.credentialId
          ? undefined
          : existing.credentialId
      existing.credentialId = input.credentialId
      // Its limit follows it to the new credential.
      if (existing.spaceIds)
        existing.participantKey = participantKey(incomingToken)
      await saveFile(file)
      if (replacedCredentialId) await revokeToken(replacedCredentialId)
      if (participantsChanged) await notifyThreadParticipantsChanged()
      return true
    } else {
      const incomingToken = tokenById.get(input.credentialId)
      if (
        !incomingToken ||
        incomingToken.workspace !== workspace ||
        incomingToken.revokedAt !== null
      ) {
        return false
      }
      file.connections.push({
        id,
        workspace,
        ...input,
        platform: platformForTarget(input.target),
        connectedAt: new Date().toISOString(),
      })
    }
    await saveFile(file)
    if (participantsChanged) await notifyThreadParticipantsChanged()
    return true
  })
  if (carryName) {
    // Its first connection since agents have one name: the name its owner
    // gave it becomes its thread name. Outside the lock, like any rename.
    await resolveParticipant(
      { agent: carryName.token.agent, principal: carryName.token.principal },
      { name: carryName.name }
    )
  }
  return stored
}

function platformForTarget(target: AgentConnectionTarget): AgentPlatformId {
  return target.kind === "agent-adapter"
    ? platformForAdapter(target.adapter)
    : platformForClient(target.clientId)
}

const LABELED_PREFIX = "acn_agent_"

function labeledConnectionId(workspace: string, label: string): string {
  return `${LABELED_PREFIX}${createHash("sha256")
    .update(`${workspace}\0${label}`)
    .digest("hex")
    .slice(0, 24)}`
}

/**
 * Active credentials of agents set up outside pairing (`worktable mcp setup`,
 * the Desktop and manual setup panels, or a token made by hand with an agent
 * label), by label, oldest first. Pairing labels (`client@host`,
 * `adapter@install`) are recorded when they connect.
 */
function labeledCredentials(
  tokens: TokenMetadata[],
  workspace: string
): Map<string, TokenMetadata[]> {
  const byLabel = new Map<string, TokenMetadata[]>()
  for (const token of tokens) {
    if (
      !token.agent ||
      token.agent.includes("@") ||
      token.revokedAt !== null ||
      token.workspace !== workspace
    ) {
      continue
    }
    byLabel.set(token.agent, [...(byLabel.get(token.agent) ?? []), token])
  }
  return byLabel
}

/** An agent set up outside pairing, before its owner first edits it. */
function unrecordedConnection(
  label: string,
  credentials: TokenMetadata[],
  workspace: string
): StoredAgentConnection {
  const clientId = clientIdForAgentLabel(label)
  return {
    id: labeledConnectionId(workspace, label),
    workspace,
    target: { kind: "mcp-client", clientId },
    mode: "on-demand",
    participant: null,
    machine: null,
    credentialId: credentials.at(-1)!.id,
    connectedAt: credentials[0]!.createdAt,
    platform: platformForClient(clientId),
    agentLabel: label,
  }
}

/**
 * Recorded connections plus agents set up outside pairing that have no
 * record yet. One agent per label, however many credentials it holds.
 */
function allConnections(
  file: AgentConnectionFile,
  tokens: TokenMetadata[],
  workspace: string
): StoredAgentConnection[] {
  const byLabel = labeledCredentials(tokens, workspace)
  const recorded = file.connections
    .filter((connection) => connection.workspace === workspace)
    .map((connection) => {
      const newest = connection.agentLabel
        ? byLabel.get(connection.agentLabel)?.at(-1)
        : undefined
      return newest ? { ...connection, credentialId: newest.id } : connection
    })
  const recordedLabels = new Set(
    recorded.flatMap((connection) =>
      connection.agentLabel ? [connection.agentLabel] : []
    )
  )
  return [
    ...recorded,
    ...[...byLabel].flatMap(([label, credentials]) =>
      recordedLabels.has(label)
        ? []
        : [unrecordedConnection(label, credentials, workspace)]
    ),
  ]
}

/** Every credential an agent holds: one for a pairing, any for a label. */
function credentialsOf(
  connection: StoredAgentConnection,
  tokens: TokenMetadata[],
  workspace: string,
  includeRevoked = false
): TokenMetadata[] {
  return tokens.filter(
    (token) =>
      token.workspace === workspace &&
      (includeRevoked || token.revokedAt === null) &&
      (connection.agentLabel
        ? token.agent === connection.agentLabel
        : token.id === connection.credentialId)
  )
}

function publicConnection(
  stored: StoredAgentConnection,
  token: TokenMetadata,
  participants: Map<string, ParticipantRef>
): AgentConnection {
  const platform = agentConnectionPlatform({
    platform: stored.platform ?? platformForTarget(stored.target),
    target: stored.target,
    displayName: stored.displayName ?? "",
  })
  // The participant's current record, not the copy saved when it connected:
  // the agent itself may have renamed it since.
  const participant =
    participants.get(
      participantKey({ agent: token.agent, principal: token.principal })
    ) ?? stored.participant
  // A pairing recorded before agents had one name keeps the name its owner
  // gave it until reconnecting or renaming carries that name into threads.
  const legacyName =
    stored.participant === null ? stored.displayName : undefined
  return {
    id: stored.id,
    authKind: "local-token",
    // One name: the agent's thread participant carries it once it has one.
    displayName:
      legacyName ??
      participant?.name ??
      stored.displayName ??
      (platform === "other"
        ? (defaultAgentNameForLabel(token.agent) ??
          token.agent ??
          AGENT_PLATFORMS.other.name)
        : AGENT_PLATFORMS[platform].name),
    platform,
    icon: stored.icon ?? null,
    access: accessForScopes(token.scopes),
    target: stored.target,
    mode: stored.mode,
    participant,
    machine: stored.machine,
    connectedAt: stored.connectedAt,
    scopes: token.scopes,
    lastSeenAt: token.lastUsedAt,
    permissionGroups: null,
    spaceIds: stored.spaceIds ?? null,
  }
}

/**
 * Current agent names keyed by the principal ID their writes carry. Revoked
 * credentials stay in the map so earlier activity keeps a readable name.
 */
export async function agentNamesByPrincipal(): Promise<Map<string, string>> {
  const [file, tokens, participants] = await Promise.all([
    loadFile(),
    listTokens(),
    participantsByKey(),
  ])
  const workspace = getWorkspaceRoot()
  const tokensById = new Map(tokens.map((token) => [token.id, token]))
  const names = new Map<string, string>()
  for (const connection of allConnections(file, tokens, workspace)) {
    const token = tokensById.get(connection.credentialId)
    if (!token) continue
    const name = publicConnection(connection, token, participants).displayName
    for (const credential of credentialsOf(
      connection,
      tokens,
      workspace,
      true
    )) {
      names.set(`local-token:${credential.id}`, name)
    }
    names.set(`local-token:${token.id}`, name)
  }
  return names
}

/** When each linked app was last seen by this process, by Worktable and principal. */
const linkedAppsSeen = new Map<string, string>()

/**
 * A request from an app through Worktable Link. Its first request in this
 * process checks it is recorded; later ones only note the time, in memory.
 * Never rejects, so a failure to record never fails the request.
 */
export async function noteLinkedApp(identity: TokenIdentity): Promise<void> {
  const workspace = getWorkspaceRoot()
  const principalId = identity.principal.id
  const key = `${workspace}\0${principalId}`
  const known = linkedAppsSeen.has(key)
  linkedAppsSeen.set(key, new Date().toISOString())
  if (known) return
  try {
    await serialized(async () => {
      const file = await loadFile()
      const apps = (file.linkedApps ??= [])
      if (
        apps.some(
          (app) =>
            app.workspace === workspace && app.principalId === principalId
        )
      )
        return
      const displayName = identity.principal.displayName
      apps.push({
        workspace,
        principalId,
        displayName,
        participantKey: participantKey(identity),
        platform: agentConnectionPlatform({
          platform: "other",
          target: {
            kind: "mcp-client",
            clientId: clientIdForSignInPrincipal(principalId),
          },
          displayName,
        }),
        connectedAt: new Date().toISOString(),
      })
      await saveFile(file)
    })
  } catch (error) {
    // Its next request tries again.
    linkedAppsSeen.delete(key)
    console.warn(
      "[agent-connections] could not record a linked app:",
      logError(error)
    )
  }
}

/** Per workspace, the participant each app that took over a direct agent keeps. */
const movedKeys = new Map<string, Map<string, string>>()

async function movedKeysHere(): Promise<Map<string, string>> {
  const workspace = getWorkspaceRoot()
  let keys = movedKeys.get(workspace)
  if (!keys) {
    keys = new Map(
      ((await loadFile()).linkedApps ?? [])
        .filter((app) => app.workspace === workspace && app.movedFrom)
        .map((app) => [app.principalId, app.participantKey])
    )
    movedKeys.set(workspace, keys)
  }
  return keys
}

/**
 * The participant an app through Link answers as, when it took over an agent
 * connected straight here: that agent's, so its threads carry on.
 */
export async function movedParticipantKey(
  principalId: string
): Promise<string | undefined> {
  return (await movedKeysHere()).get(principalId)
}

/**
 * Add to Your Worktables: an agent's first request through Cloud names the
 * direct connection it takes over. The app keeps that agent's participant,
 * so its name, picture and threads carry on, and the Spaces it was limited
 * to; then the direct credential is retired. Returns the participant key, or
 * undefined when there is nothing here to take over.
 */
export async function carryOverDirectAgent(
  principalId: string,
  connectionId: string
): Promise<string | undefined> {
  if (teamsEnabled()) return undefined
  const workspace = getWorkspaceRoot()
  const key = await serialized(async () => {
    const [file, tokens] = await Promise.all([loadFile(), listTokens()])
    const stored = allConnections(file, tokens, workspace).find(
      (candidate) => candidate.id === connectionId
    )
    const token = stored
      ? tokens.find(
          (candidate) =>
            candidate.id === stored.credentialId &&
            candidate.revokedAt === null &&
            candidate.workspace === workspace
        )
      : undefined
    if (!stored || !token) return undefined
    const participant = participantKey({
      agent: token.agent,
      principal: token.principal,
    })
    const apps = (file.linkedApps ??= [])
    const at = apps.findIndex(
      (app) => app.workspace === workspace && app.principalId === principalId
    )
    const app: StoredLinkedApp = {
      workspace,
      principalId,
      displayName:
        stored.participant?.name ?? stored.displayName ?? token.agent ?? "",
      participantKey: participant,
      platform: stored.platform ?? platformForTarget(stored.target),
      connectedAt: at >= 0 ? apps[at]!.connectedAt : new Date().toISOString(),
      ...(stored.spaceIds ? { spaceIds: stored.spaceIds } : {}),
      ...(stored.icon ? { icon: stored.icon } : {}),
      movedFrom: connectionId,
      movedCredential: token.id,
    }
    if (at >= 0) apps[at] = app
    else apps.push(app)
    await saveFile(file)
    return participant
  })
  if (!key) return undefined
  ;(await movedKeysHere()).set(principalId, key)
  linkedAppsSeen.set(`${workspace}\0${principalId}`, new Date().toISOString())
  await disconnectAgentConnection(connectionId)
  await notifyThreadParticipantsChanged()
  return key
}

/** Unlinking ends every app's way in, so none of them is listed after. */
export async function forgetLinkedApps(): Promise<void> {
  await forgetCloudMembers()
  const workspace = getWorkspaceRoot()
  movedKeys.delete(workspace)
  for (const key of linkedAppsSeen.keys())
    if (key.startsWith(`${workspace}\0`)) linkedAppsSeen.delete(key)
  await serialized(async () => {
    const file = await loadFile()
    const kept = (file.linkedApps ?? []).filter(
      (app) => app.workspace !== workspace
    )
    if (kept.length === (file.linkedApps ?? []).length) return
    file.linkedApps = kept
    await saveFile(file)
  })
}

function linkedAppConnection(
  app: StoredLinkedApp,
  participants: Map<string, ParticipantRef>,
  manageUrl: string
): AgentConnection {
  const participant = participants.get(app.participantKey) ?? null
  // Its signed client id, which says which app it is better than its name.
  const target = {
    kind: "mcp-client" as const,
    clientId: clientIdForSignInPrincipal(app.principalId),
  }
  const displayName = participant?.name ?? app.displayName
  return {
    id: linkedAppId(app),
    authKind: "oauth",
    displayName,
    platform: agentConnectionPlatform({
      platform: app.platform,
      target,
      displayName,
    }),
    icon: app.icon ?? null,
    access: null,
    target,
    mode: "on-demand",
    participant,
    machine: null,
    scopes: [],
    connectedAt: app.connectedAt,
    lastSeenAt:
      linkedAppsSeen.get(`${app.workspace}\0${app.principalId}`) ??
      app.connectedAt,
    permissionGroups: null,
    spaceIds: app.spaceIds ?? null,
    // No access to change here (`access` is null), but a Grok Bot's local
    // routine stays editable.
    link: { manageUrl },
  }
}

export async function listAgentConnections(): Promise<AgentConnection[]> {
  const connections = teamsEnabled()
    ? await listTeamAgentConnections()
    : await listLocalAgentConnections()
  const grok = new Map((await readGrokBots()).map((c) => [c.participantId, c]))
  return connections.map<AgentConnection>((connection) =>
    connection.participant && grok.has(connection.participant.id)
      ? {
          ...connection,
          platform: "grok-bot",
          displayName: connection.participant.name,
          mode: grok.get(connection.participant.id)!.removed
            ? connection.mode
            : "always-on",
        }
      : connection
  )
}

/**
 * The agents Settings lists. A direct agent a Cloud member signed in to take
 * over is listed as that member until its first request here lands the move.
 * Only for showing: lookups by id use listAgentConnections, which keeps it.
 */
export async function listedAgentConnections(): Promise<AgentConnection[]> {
  const [connections, members] = await Promise.all([listAgentConnections(), cloudMembers()])
  const replaced = new Set(members?.flatMap((member) => member.replaces ?? []))
  return replaced.size ? connections.filter((connection) => !replaced.has(connection.id)) : connections
}

async function listLocalAgentConnections(): Promise<AgentConnection[]> {
  const [file, tokens, participants, members] = await Promise.all([
    loadFile(),
    listTokens(),
    participantsByKey(),
    cloudMembers(),
  ])
  const workspace = getWorkspaceRoot()
  const activeById = new Map(
    tokens
      .filter(
        (token) => token.revokedAt === null && token.workspace === workspace
      )
      .map((token) => [token.id, token])
  )
  const apps = (file.linkedApps ?? []).filter(
    (app) => app.workspace === workspace
  )
  // Apps that reach it through Link; unlinking forgets them. Once Cloud
  // keeps the agent list, its members stand in for them.
  const manageUrl = linkedManagementUrl()
  const linked = members
    ? members.map((member) => memberConnection(member, apps, participants))
    : apps.map((app) => linkedAppConnection(app, participants, manageUrl))
  const here = members
    ? [ensureWorkspaceManifest().name.trim() || "This Worktable"]
    : null
  return [
    ...allConnections(file, tokens, workspace).flatMap((connection) => {
      const token = activeById.get(connection.credentialId)
      if (!token) return []
      const listed = publicConnection(connection, token, participants)
      return [
        here
          ? { ...listed, reach: { worktables: here, cloudMcpUrl: cloudMcp() } }
          : listed,
      ]
    }),
    ...linked,
  ].sort((a, b) => (b.connectedAt ?? "").localeCompare(a.connectedAt ?? ""))
}

/** Cloud's MCP address, where an agent connected straight here can move. */
function cloudMcp(): string | undefined {
  try {
    return `${linkedCloudOrigin()}/api/mcp`
  } catch {
    return undefined
  }
}

/**
 * An agent that reaches this Worktable through Cloud, as Cloud lists it.
 * Once it has called here, it is the app recorded then, so it keeps its
 * thread name and the Spaces its owner limited it to.
 */
function memberConnection(
  member: LinkedMember,
  apps: StoredLinkedApp[],
  participants: Map<string, ParticipantRef>
): AgentConnection {
  const reach = { worktables: member.worktables, cloudUrl: member.url }
  // Cloud ends the key with `:w:<Worktable>` or `:d:<destination>` here.
  const app = apps.find(
    (candidate) =>
      candidate.principalId.replace(/:[wd]:[^:]+$/, "") === member.key
  )
  const platform = isAgentPlatformId(member.platform)
    ? member.platform
    : undefined
  if (app) {
    const seen = linkedAppConnection(app, participants, member.url)
    return {
      ...seen,
      ...(platform && !seen.participant ? { platform } : {}),
      machine: member.machine,
      lastSeenAt:
        [seen.lastSeenAt, member.lastUsedAt]
          .filter((at): at is string => Boolean(at))
          .sort()
          .at(-1) ?? null,
      reach,
    }
  }
  const target = {
    kind: "mcp-client" as const,
    clientId: clientIdForSignInPrincipal(member.key),
  }
  return {
    id: `acn_cloud_${createHash("sha256")
      .update(`${getWorkspaceRoot()}\0${member.key}`)
      .digest("base64url")
      .slice(0, 20)}`,
    authKind: "oauth",
    displayName: member.name,
    platform:
      platform ??
      agentConnectionPlatform({
        platform: "other",
        target,
        displayName: member.name,
      }),
    icon: null,
    access: null,
    target,
    mode: "on-demand",
    participant: null,
    machine: member.machine,
    scopes: [],
    connectedAt: null,
    lastSeenAt: member.lastUsedAt,
    permissionGroups: null,
    link: { manageUrl: member.url },
    reach,
  }
}

/** The agent an app connected with a credential made here is, if any. */
/** The agent connected straight here that signs in with this key. */
export async function directAgentForKey(
  key: string
): Promise<AgentConnection | null> {
  const id = /^wt_([0-9a-f]{12})_/.exec(key)?.[1]
  if (!id || teamsEnabled() || !(await verifyToken(key))) return null
  const [file, tokens] = await Promise.all([loadFile(), listTokens()])
  const workspace = getWorkspaceRoot()
  // A labeled agent may hold an older key that still works.
  const stored = allConnections(file, tokens, workspace).find((connection) =>
    credentialsOf(connection, tokens, workspace).some(
      (credential) => credential.id === id
    )
  )
  if (!stored) return null
  return (
    (await listAgentConnections()).find(
      (connection) => connection.id === stored.id && !connection.link
    ) ?? null
  )
}

export async function findAppAgent(
  label: DirectAgentLabel
): Promise<AgentConnection | null> {
  if (teamsEnabled())
    return (
      (await listTeamAgentConnections()).find(
        (connection) =>
          connection.platform === label &&
          connection.ownership === "personal" &&
          connection.canManage
      ) ?? null
    )
  const id = labeledConnectionId(getWorkspaceRoot(), label)
  return (
    (await listAgentConnections()).find((connection) => connection.id === id) ??
    null
  )
}

export async function disconnectAgentConnection(id: string): Promise<boolean> {
  if (teamsEnabled()) return disconnectTeamAgentConnection(id)
  return serialized(async () => {
    const [file, tokens] = await Promise.all([loadFile(), listTokens()])
    const workspace = getWorkspaceRoot()
    const tokenById = new Map(tokens.map((token) => [token.id, token]))
    const connection = allConnections(file, tokens, workspace).find(
      (candidate) =>
        candidate.id === id &&
        tokenById.get(candidate.credentialId)?.workspace === workspace
    )
    if (!connection) return false
    const credentials = credentialsOf(connection, tokens, workspace)
    if (credentials.length === 0) {
      await revokeToken(connection.credentialId)
    }
    for (const credential of credentials) await revokeToken(credential.id)
    return true
  })
}

/**
 * Re-issue the credential of an agent set up outside pairing (`worktable mcp
 * setup --with-token`). It stays the same agent: its record follows its
 * label, and access its owner narrowed stays narrowed. `scopes` applies only
 * to an agent set up for the first time.
 */
export async function rotateAgentCredential(options: {
  agent: string
  scopes: string[]
}): Promise<{ token: string; metadata: TokenMetadata }> {
  return rotateAgentToken({
    agent: options.agent,
    scopes: (await currentAgentScopes(options.agent)) ?? options.scopes,
  })
}

/**
 * The scopes an agent set up outside pairing holds now, so setting it up
 * again keeps what its owner chose. Null for an agent not set up yet.
 */
export async function currentAgentScopes(
  agent: string
): Promise<string[] | null> {
  const workspace = getWorkspaceRoot()
  return (
    labeledCredentials(await listTokens(), workspace)
      .get(agent)
      ?.at(-1)?.scopes ?? null
  )
}

/**
 * Connect an app with a credential made here (the Claude and ChatGPT desktop
 * apps, or an MCP client configured by hand), with the name and access its
 * owner chose. Connecting the same app again is the same agent, so its
 * other credentials take the same access. Returns the credential once.
 */
export async function createAgentCredential(input: {
  label: DirectAgentLabel | null
  displayName?: string
  icon?: string | null
  /**
   * The permission groups chosen: a level's, or checkboxes from a Cloud
   * before levels. Absent, an app connected before keeps its access, and a
   * new one gets Edit.
   */
  groups?: AgentPermissionGroup[]
}): Promise<{ token: string; connection: AgentConnection }> {
  const existing =
    !input.groups && input.label ? await findAppAgent(input.label) : null
  const groups =
    input.groups ??
    (existing ? undefined : permissionGroupsForLevel(DEFAULT_ACCESS_LEVEL))
  const scopes = groups ? scopesForGroups(groups) : existing!.scopes
  if (scopes.length === 0) {
    throw new AgentConnectionUpdateError("Choose at least one kind of access")
  }
  if (teamsEnabled()) return createTeamAgentConnection({ ...input, scopes })
  const { token, metadata } = await createToken({
    agent: input.label ?? `manual@${randomUUID()}`,
    scopes,
  })
  try {
    if (input.label === null) {
      const { participant } = await resolveParticipant(metadata, {
        name: input.displayName ?? "My agent",
      })
      const target = { kind: "mcp-client" as const, clientId: null }
      await upsertAgentConnection({
        target,
        mode: "on-demand",
        participant,
        machine: null,
        credentialId: metadata.id,
        ...(input.icon ? { icon: input.icon } : {}),
      })
      const connection = (await listAgentConnections()).find(
        (entry) =>
          entry.id ===
          connectionId(target, null, getWorkspaceRoot(), metadata.id)
      )
      if (!connection) throw new Error("The new credential was revoked")
      return { token, connection }
    }
    const connection = await updateAgentConnection(
      labeledConnectionId(getWorkspaceRoot(), input.label),
      {
        ...(groups ? { groups } : {}),
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.icon !== undefined ? { icon: input.icon } : {}),
      }
    )
    if (!connection) throw new Error("The new credential was revoked")
    return { token, connection }
  } catch (error) {
    // Its secret is never delivered, so it must not stay valid.
    await revokeToken(metadata.id).catch(() => false)
    throw error
  }
}

export class AgentConnectionUpdateError extends Error {}

/** Why an always-on agent can't be Read Only: replying is how it answers what's sent to it. */
export const ALWAYS_ON_NEEDS_REPLIES =
  "An always-on agent needs to reply: that is how it answers what's sent to it"

/**
 * The Spaces an owner chose for an agent, once each, all of them Spaces this
 * Worktable has. Null keeps every Space.
 */
async function chosenSpaceIds(
  spaceIds: string[] | null
): Promise<string[] | null> {
  if (spaceIds === null) return null
  const known = new Set((await listSpaces()).map((space) => space.id))
  const unknown = spaceIds.find((id) => !known.has(id))
  if (unknown !== undefined)
    throw new AgentConnectionUpdateError(`No Space has the id ${unknown}`)
  return [...new Set(spaceIds)]
}

function applySpaceIds(
  record: { spaceIds?: string[] },
  spaceIds: string[] | null
): void {
  if (spaceIds === null) delete record.spaceIds
  else record.spaceIds = spaceIds
}

function linkedAppId(app: StoredLinkedApp): string {
  return `acn_link_${createHash("sha256")
    .update(`${app.workspace}\0${app.principalId}`)
    .digest("base64url")
    .slice(0, 20)}`
}

/**
 * The Spaces an app through Link may work in here. Cloud holds its name and
 * access, so that is all that changes here.
 */
async function updateLinkedAppSpaces(
  id: string,
  spaceIds: string[] | null
): Promise<boolean> {
  return serialized(async () => {
    const file = await loadFile()
    const workspace = getWorkspaceRoot()
    const app = (file.linkedApps ?? []).find(
      (candidate) =>
        candidate.workspace === workspace && linkedAppId(candidate) === id
    )
    if (!app) return false
    applySpaceIds(app, spaceIds)
    await saveFile(file)
    return true
  })
}

/**
 * The owner's changes to an agent: its name (also its name in threads), its
 * icon, its access, and the Spaces it may work in (null for every Space).
 * Returns the updated agent, or null if it is gone.
 */
/**
 * On a Team, an owner or admin approves a member's agent that asked to join,
 * at the access chosen. The access is saved first, so it never works with
 * more. Declining is removing it.
 */
export async function approveAgentConnection(
  id: string,
  groups: AgentPermissionGroup[]
): Promise<AgentConnection | null> {
  if (!teamsEnabled())
    throw new AgentConnectionUpdateError("Only a Team's agents wait for approval")
  const identity = currentRequestIdentity()!
  requireWaitingTeamAgent(id, identity)
  await updateAgentConnection(id, { groups })
  approveTeamAgent(id, identity)
  await notifyThreadParticipantsChanged()
  return (
    (await listAgentConnections()).find((connection) => connection.id === id) ??
    null
  )
}

export async function updateAgentConnection(
  id: string,
  changes: {
    displayName?: string
    icon?: string | null
    /** The permission groups chosen: a level's, or checkboxes from a Cloud before levels. */
    groups?: AgentPermissionGroup[]
    spaceIds?: string[] | null
  }
): Promise<AgentConnection | null> {
  const receives = changes.groups?.includes("conversations")
  if (
    receives === false &&
    (await listAgentConnections()).find((connection) => connection.id === id)
      ?.mode === "always-on"
  ) {
    throw new AgentConnectionUpdateError(ALWAYS_ON_NEEDS_REPLIES)
  }
  if (teamsEnabled()) {
    // The same rules as a one-person Worktable, checked before the team store
    // applies anything.
    if (changes.groups) {
      const mode = requireTeamDatabase()
        .query<
          { mode: string },
          [string]
        >("SELECT mode FROM wt_agents WHERE id = ?")
        .get(id)?.mode
      if (mode === "always-on" && !receives)
        throw new AgentConnectionUpdateError(ALWAYS_ON_NEEDS_REPLIES)
      if (scopesForGroups(changes.groups).length === 0)
        throw new AgentConnectionUpdateError(
          "Choose at least one kind of access"
        )
    }
    return updateTeamAgentConnection(id, changes)
  }
  const spaceIds =
    changes.spaceIds === undefined
      ? undefined
      : await chosenSpaceIds(changes.spaceIds)
  if (id.startsWith("acn_link_")) {
    // An app through Link: Cloud holds its name and access.
    if (
      changes.displayName !== undefined ||
      changes.icon !== undefined ||
      changes.groups
    )
      throw new AgentConnectionUpdateError(
        "Change this app's name and access in Worktable Cloud"
      )
    if (spaceIds !== undefined && !(await updateLinkedAppSpaces(id, spaceIds)))
      return null
    await notifyThreadParticipantsChanged()
    return (
      (await listAgentConnections()).find(
        (connection) => connection.id === id
      ) ?? null
    )
  }
  const token = await serialized(async () => {
    const [file, tokens] = await Promise.all([loadFile(), listTokens()])
    const workspace = getWorkspaceRoot()
    const previousScopes = new Map<string, string[]>()
    const current = allConnections(file, tokens, workspace).find(
      (candidate) => candidate.id === id
    )
    let connection = file.connections.find(
      (candidate) => candidate.id === id && candidate.workspace === workspace
    )
    if (!connection && current?.agentLabel) {
      // First edit of an agent set up outside pairing: record it.
      connection = current
      file.connections.push(current)
    }
    if (!connection || !current) return null
    // A labeled agent's record follows its newest credential.
    connection.credentialId = current.credentialId
    const token = tokens.find(
      (candidate) =>
        candidate.id === connection.credentialId &&
        candidate.workspace === workspace &&
        candidate.revokedAt === null
    )
    if (!token) return null
    if (changes.groups) {
      if (connection.mode === "always-on" && !receives) {
        throw new AgentConnectionUpdateError(ALWAYS_ON_NEEDS_REPLIES)
      }
      const scopes = scopesForGroups(changes.groups)
      if (scopes.length === 0) {
        throw new AgentConnectionUpdateError(
          "Choose at least one kind of access"
        )
      }
      // Every credential the agent holds gets the access. Revoked meanwhile
      // (token management has its own lock): nothing to edit.
      for (const credential of credentialsOf(connection, tokens, workspace)) {
        if (await setTokenScopes(credential.id, scopes)) {
          previousScopes.set(credential.id, credential.scopes)
        } else if (credential.id === token.id) {
          for (const [restoreId, restore] of previousScopes) {
            await setTokenScopes(restoreId, restore).catch(() => false)
          }
          return null
        }
      }
    }
    if (changes.icon !== undefined) {
      if (changes.icon === null) delete connection.icon
      else connection.icon = changes.icon
    }
    if (changes.displayName !== undefined) {
      connection.displayName = changes.displayName
    }
    if (spaceIds !== undefined) {
      applySpaceIds(connection, spaceIds)
      if (spaceIds === null) delete connection.participantKey
      else connection.participantKey = participantKey(token)
    }
    try {
      await saveFile(file)
    } catch (error) {
      // The edit applies whole or not at all.
      for (const [restoreId, restore] of previousScopes) {
        await setTokenScopes(restoreId, restore).catch(() => false)
      }
      throw error
    }
    return token
  })
  if (!token) return null
  if (changes.displayName !== undefined) {
    // Outside the connection lock: the rename rewrites every thread the
    // agent is in, and other processes should not wait on that.
    const { participant } = await resolveParticipant(
      { agent: token.agent, principal: token.principal },
      { name: changes.displayName }
    )
    // From now on its participant carries its name.
    await serialized(async () => {
      const file = await loadFile()
      const connection = file.connections.find(
        (candidate) => candidate.id === id && candidate.participant === null
      )
      if (!connection) return
      connection.participant = participant
      await saveFile(file)
    })
  }
  await notifyThreadParticipantsChanged()
  return (
    (await listAgentConnections()).find((connection) => connection.id === id) ??
    null
  )
}

/**
 * The owner names a sign-in agent, picks its icon (null for its platform's
 * logo), and records its platform. Its thread participant takes the name.
 */
export async function updateSignInAgent(
  principalId: string,
  changes: {
    displayName?: string
    icon?: string | null
    platform?: AgentPlatformId
    threads?: boolean
    spaceIds?: string[] | null
  }
): Promise<void> {
  const spaceIds =
    changes.spaceIds === undefined
      ? undefined
      : await chosenSpaceIds(changes.spaceIds)
  if (
    changes.threads === false &&
    (await readGrokBots()).some(
      (c) => c.principalId === principalId && !c.removed
    )
  ) {
    throw new AgentConnectionUpdateError(
      "An always-on agent needs threads: that is how it receives messages"
    )
  }
  await serialized(async () => {
    const file = await loadFile()
    const signIns = (file.signIns ??= [])
    let record = signIns.find((entry) => entry.principalId === principalId)
    if (!record) {
      record = { principalId }
      signIns.push(record)
    }
    if (changes.platform) record.platform = changes.platform
    if (changes.icon === null) delete record.icon
    else if (changes.icon !== undefined) record.icon = changes.icon
    if (changes.threads === true) delete record.threads
    else if (changes.threads === false) record.threads = false
    if (spaceIds !== undefined) applySpaceIds(record, spaceIds)
    await saveFile(file)
  })
  if (changes.displayName !== undefined) {
    // Outside the connection lock: a rename rewrites the agent's threads.
    await resolveParticipant(
      {
        agent: null,
        principal: {
          id: principalId,
          type: "agent",
          displayName: changes.displayName,
        },
      },
      { name: changes.displayName }
    )
  }
  await notifyThreadParticipantsChanged()
}

/**
 * A limited agent made a Space: it may work in what it made. Nobody else
 * limited gains it. Returns whether a limit took it, so a creation that
 * fails can take it back.
 */
export async function addCreatedSpaceToAgentLimit(
  identity: TokenIdentity,
  spaceId: string
): Promise<boolean> {
  if (teamsEnabled() || !localSpaceLimit(identity)) return false
  const key = participantKey(identity)
  const principalId = identity.principal.id
  return serialized(async () => {
    const file = await loadFile()
    const workspace = getWorkspaceRoot()
    const records: Array<{ spaceIds?: string[] }> = [
      ...file.connections.filter(
        (record) =>
          record.workspace === workspace && record.participantKey === key
      ),
      ...(file.linkedApps ?? []).filter(
        (app) =>
          app.workspace === workspace &&
          (app.participantKey === key || app.principalId === principalId)
      ),
      ...(file.signIns ?? []).filter(
        (signIn) => signIn.principalId === principalId
      ),
    ].filter((record) => record.spaceIds && !record.spaceIds.includes(spaceId))
    if (records.length === 0) return false
    for (const record of records) record.spaceIds = [...record.spaceIds!, spaceId]
    await saveFile(file)
    return true
  })
}

/**
 * A Space is gone: no limit names it, so a later Space with the same id
 * starts with no agent limited to it.
 */
export async function removeSpaceFromAgentLimits(spaceId: string): Promise<void> {
  const names = (record: { spaceIds?: string[] }) =>
    record.spaceIds?.includes(spaceId) === true
  await serialized(async () => {
    const file = await loadFile()
    const workspace = getWorkspaceRoot()
    const records = [
      ...file.connections.filter((record) => record.workspace === workspace),
      ...(file.linkedApps ?? []).filter((app) => app.workspace === workspace),
      ...(file.signIns ?? []),
    ].filter(names)
    if (records.length === 0) return
    for (const record of records)
      record.spaceIds = record.spaceIds!.filter((id) => id !== spaceId)
    await saveFile(file)
  })
}

/**
 * Platform, icon, and Threads access of sign-in agents, keyed by their
 * participant's key.
 */
export async function signInPresentations(): Promise<
  Map<string, { platform?: AgentPlatformId; icon?: string; threads?: false }>
> {
  const file = await loadFile()
  return new Map(
    (file.signIns ?? []).map((entry) => [
      `principal:${entry.principalId}`,
      {
        platform: entry.platform,
        icon: entry.icon,
        ...(entry.threads === false ? { threads: false as const } : {}),
      },
    ])
  )
}

// ── In a backup ──────────────────────────────────────────────
//
// A rebuild on another machine keeps this Worktable's agent connections:
// its connections and Link apps, filed under its path, and how sign-in agents
// appear, which on Cloud belong to the one Worktable a machine serves.

export interface AgentConnectionsBackup {
  connections: unknown[]
  linkedApps: unknown[]
  signIns: unknown[]
}

export async function agentConnectionsForBackup(): Promise<AgentConnectionsBackup> {
  const workspace = getWorkspaceRoot()
  const file = await loadFile()
  return {
    connections: file.connections.filter((row) => row.workspace === workspace),
    linkedApps: (file.linkedApps ?? []).filter(
      (row) => row.workspace === workspace
    ),
    signIns: file.signIns ?? [],
  }
}

const isRow = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value)

/** A rebuild: this Worktable's rows come back under its path now. */
export async function restoreAgentConnectionsFromBackup(
  backup: AgentConnectionsBackup
): Promise<void> {
  const workspace = getWorkspaceRoot()
  const connections = backup.connections
    .filter((row) => isRow(row) && typeof row["id"] === "string")
    .map((row) => {
      const connection = {
        ...(row as object),
        workspace,
      } as StoredAgentConnection
      // Ids made from the Worktable's path are made again from its path now,
      // so the agent is found, and reconnects, as before.
      if (connection.id.startsWith(LABELED_PREFIX) && connection.agentLabel)
        connection.id = labeledConnectionId(workspace, connection.agentLabel)
      else if (
        connection.id.startsWith("acn_") &&
        !connection.id.startsWith(LABELED_PREFIX)
      )
        connection.id = connectionId(
          connection.target,
          connection.machine,
          workspace,
          connection.credentialId
        )
      return connection
    })
  const linkedApps = backup.linkedApps
    .filter((row) => isRow(row) && typeof row["principalId"] === "string")
    .map((row) => ({ ...(row as object), workspace }) as StoredLinkedApp)
  const signIns = backup.signIns.filter(
    (row): row is StoredSignInPresentation =>
      isRow(row) && typeof row["principalId"] === "string"
  )
  await serialized(async () => {
    const file = await loadFile()
    const restoredSignIns = new Set(signIns.map((row) => row.principalId))
    await saveFile({
      ...file,
      connections: [
        ...file.connections.filter((row) => row.workspace !== workspace),
        ...connections,
      ],
      linkedApps: [
        ...(file.linkedApps ?? []).filter((row) => row.workspace !== workspace),
        ...linkedApps,
      ],
      signIns: [
        ...(file.signIns ?? []).filter(
          (row) => !restoredSignIns.has(row.principalId)
        ),
        ...signIns,
      ],
    })
  })
}
