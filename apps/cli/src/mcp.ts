import { chmodSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  antigravityEntry,
  antigravityPath,
  captureClientConfigMutation,
  type ClientConfigSnapshot,
  claudeCodeAdd,
  claudeCodeRemove,
  codexCliAdd,
  codexPath,
  commandExists,
  copilotEntry,
  copilotPath,
  cursorEntry,
  DEFAULT_ENTRY,
  entryFor,
  entryStanding,
  cursorPath,
  defaultVscodePath,
  detectClient,
  devinEntry,
  devinPath,
  installClient,
  JSON_CLIENT_ENTRY_PLACES,
  junieEntry,
  juniePath,
  type JsonEntryPlaces,
  kiloPath,
  LISTED_PATHS,
  listedEntry,
  opencodeEntry,
  opencodePath,
  preflightClient,
  readCodexAuth,
  readCodexConfigError,
  readCodexUrl,
  readJsonAuth,
  readJsonUrl,
  readWorktableEntryConfigs,
  removeCodex,
  removeWorktableEntry,
  removeJsonUrl,
  restoreClientConfig,
  setupJsonUrl,
  turnOffAccountWorktable,
  turnOnAccountWorktable,
  vscodeEntry,
  vscodePath,
  validateClientConfigSnapshot,
  worktableEntries,
  writeCodexUrl,
  writeStdioEntry,
  hasStdioEntry,
  agentsSharingRules,
  removeAgentRules,
} from "@worktable/mcp-connect"
import {
  applyRuntimeConfig,
  isLoopbackHost,
  type McpClientId,
  type McpClientState,
  noteEntry,
  PLANNED_MCP_CLIENT_IDS,
  readConfig,
  setClientState,
  SUPPORTED_MCP_CLIENT_IDS,
  type WorktableConfig,
  updateConfig,
} from "./config.ts"
import { UsageError } from "./style.ts"
import { adoptTurnedOff, forgetTurnedOff, rememberTurnedOff, turnedOffIn } from "./turned-off.ts"
import {
  foldWanted,
  hasBridgeEntry,
  isBridgeEntry,
  planFold,
  settleBridgeEntry,
  settleKeyStore,
  type FoldPlan,
} from "./agent-entries.ts"
import { AgentKeysUnavailableError, openAgentKeyStore, type AgentKeyStore } from "./agent-keys.ts"
import { repairKeyStore } from "./key-repair.ts"
import {
  handleElsewhere,
  readRouterState,
  routerStatePath,
  sameAddress,
  updateRouterState,
  type RouterState,
  type RouterWorktable,
} from "./router-state.ts"
import { agentPreviewsOn, PROGRAM_LABELS, ROUTED_PROGRAMS, type RoutedProgram } from "./worktables.ts"
import {
  createToken,
  currentWorktable,
  getAppDir,
  teamsEnabled,
  currentAgentScopes,
  finalizeAgentTokenRotations,
  getWorkspaceManifestPath,
  getWorkspaceRoot,
  listTokens,
  revokeToken,
  VERSION,
} from "@worktable/server/runtime"
import {
  DEFAULT_AGENT_TOKEN_SCOPES,
  CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS,
  MCP_CLIENTS,
  mcpClientSnippet,
  type ConnectorInstallableMcpClientId,
  type McpSnippetClientId,
} from "@worktable/types"

// The agent label stamped on tokens auto-minted for same-machine managed
// configs. Used to find and revoke prior managed tokens before minting a
// fresh one, bounding credential accumulation across repeated setup/repair.
export const MANAGED_AGENT_LABEL = "managed"

function managedClientAgentLabel(
  clientId: ConnectorInstallableMcpClientId
): string {
  return `${MANAGED_AGENT_LABEL}:${clientId}`
}

function isManagedAgentLabel(agent: string | null): boolean {
  return (
    agent === MANAGED_AGENT_LABEL ||
    agent?.startsWith(`${MANAGED_AGENT_LABEL}:`) === true
  )
}

// Least-privilege resource scopes for managed-config credentials: the shared
// agent-token scope set (see DEFAULT_AGENT_TOKEN_SCOPES). Each credential
// intentionally retains full content read/write: its least-privilege boundary
// is "no token minting / no owner-only ops", not "no content writes" (an
// agent must be able to do the work).
const MANAGED_TOKEN_SCOPES = [...DEFAULT_AGENT_TOKEN_SCOPES]

/**
 * Revoke every prior managed token, then mint one fresh scoped managed token.
 * The raw token is only recoverable at mint, so re-injection always re-mints.
 * Returns the raw token string to inject into agent configs.
 */
export async function rotateManagedToken(): Promise<string> {
  if (teamsEnabled()) throw new UsageError("Connect your agents from Settings → Agents when Teams is enabled.")
  const existing = await listTokens()
  // Re-issuing keeps the access its owner chose in Settings.
  const scopes =
    (await currentAgentScopes(MANAGED_AGENT_LABEL)) ?? MANAGED_TOKEN_SCOPES
  for (const meta of existing) {
    if (meta.agent === MANAGED_AGENT_LABEL && !meta.revokedAt) {
      await revokeToken(meta.id)
    }
  }
  const { token } = await createToken({ scopes, agent: MANAGED_AGENT_LABEL })
  return token
}

/**
 * Ensure a managed token exists for clients of a reachable bearer-required bind.
 * Unlike rotateManagedToken, this does NOT revoke or replace an
 * existing active managed token — so a token already minted (and injected into
 * agent configs / printed in the remote snippet) by `setup` keeps working when a
 * follow-up launch runs. Mints only when no active managed token is present. The
 * raw token cannot be recovered, so this returns nothing: callers that need the
 * raw token (to inject) must use rotateManagedToken instead.
 */
export async function ensureManagedToken(): Promise<void> {
  if (teamsEnabled()) return
  const existing = await listTokens()
  // The token must be valid for the CURRENT workspace: tokens are workspace-bound
  // (verifyToken rejects a token whose workspace != getWorkspaceRoot()). A managed
  // token left over from a different workspace would 401 every MCP client, so only
  // an active managed token bound to this workspace counts as "present".
  const workspace = getWorkspaceRoot()
  const hasActiveManaged = existing.some(
    (meta) =>
      isManagedAgentLabel(meta.agent) &&
      !meta.revokedAt &&
      meta.workspace === workspace
  )
  if (hasActiveManaged) return
  await createToken({
    scopes: MANAGED_TOKEN_SCOPES,
    agent: MANAGED_AGENT_LABEL,
  })
}

export interface McpClientInfo<T extends McpClientId = McpClientId> {
  id: T
  label: string
  maturity: "supported" | "planned" | "experimental"
}

export interface McpClientStatus {
  id: ConnectorInstallableMcpClientId
  label: string
  /** This Worktable's server entry in the client. */
  entry: string
  desired: boolean
  state: McpClientState
  configuredUrl?: string
  expectedUrl: string
  configPath?: string
  message?: string
}

/** Each takes the entry this Worktable has in the client (`ownEntry`). */
interface Adapter extends McpClientInfo<ConnectorInstallableMcpClientId> {
  configPath(): string | null
  detect(): boolean
  status(config: WorktableConfig, entry?: string): McpClientStatus
  setup(config: WorktableConfig, entry: string, token?: string): McpClientStatus
  repair(config: WorktableConfig, entry: string, token?: string): McpClientStatus
  remove(config: WorktableConfig, entry: string): McpClientStatus
  printConfig(config: WorktableConfig, token?: string, entry?: string): string
}

// Label + maturity come from the shared MCP_CLIENTS registry in @worktable/types
// (single source of truth). The CLI's McpClientInfo keeps only id/label/maturity;
// config-file path resolution stays local to the adapters below.
const CLIENTS = Object.fromEntries(
  (Object.keys(MCP_CLIENTS) as McpClientId[]).map((id) => {
    const meta = MCP_CLIENTS[id]
    return [id, { id: meta.id, label: meta.label, maturity: meta.maturity }]
  })
) as { [K in McpClientId]: McpClientInfo<K> }

/** This Worktable's name, which names its entry in an agent that has another Worktable first. */
function worktableName(): string | undefined {
  try {
    const { name } = JSON.parse(readFileSync(getWorkspaceManifestPath(), "utf8")) as { name?: unknown }
    return typeof name === "string" ? name : undefined
  } catch {
    return undefined
  }
}

/**
 * The entry this Worktable has in a client: the one setup recorded, or
 * `worktable` for a client an earlier version set up. Otherwise the one that
 * already calls this Worktable, or a free one named after it, so it never
 * takes another Worktable's.
 */
export function ownEntry(
  config: WorktableConfig,
  clientId: ConnectorInstallableMcpClientId
): string {
  const record = config.mcp.clients[clientId]
  if (record?.entry) return record.entry
  if (record?.desired && (record.state === "configured" || record.state === "drift")) return DEFAULT_ENTRY
  try {
    return entryFor(clientId, { endpoint: config.mcp.endpoint, name: worktableName() })
  } catch {
    // A config that doesn't read is reported by status and fails setup's own checks.
    return DEFAULT_ENTRY
  }
}

/**
 * Turn the account's Worktable off in a Codex or Claude Code this setup
 * wrote, and remember what it turned off so removing the client undoes it.
 */
function turnOffAccount(
  config: WorktableConfig,
  clientId: ConnectorInstallableMcpClientId
): void {
  rememberTurnedOff(config, clientId, turnOffAccountWorktable(clientId, config.mcp.endpoint))
}

/**
 * Whether setup gives each agent on this machine its own key, so each is its
 * own member. A team Worktable connects agents from Settings instead, so a
 * local one keeps its keyless entries.
 */
export function agentsGetOwnKeys(config: WorktableConfig): boolean {
  return !isLoopbackHost(config.service.host) || !teamsEnabled()
}

/** Whether agents connected on this machine hold keys, which a workspace switch leaves behind. */
export function connectedAgentsHoldKeys(config: WorktableConfig): boolean {
  return (
    agentsGetOwnKeys(config) &&
    Object.values(config.mcp.clients).some(
      (client) =>
        client?.desired &&
        (client.state === "configured" || client.state === "drift")
    )
  )
}

// Config-file manipulation (JSON/TOML read/write, claude/codex CLI shells)
// lives in @worktable/mcp-connect — the SAME code the remote-agent connector
// bundle runs on agent machines, so the two paths can never drift. This file
// keeps the CLI-only orchestration: WorktableConfig state, desired flags,
// managed tokens, and status derivation.

function baseStatus(
  adapter: McpClientInfo<ConnectorInstallableMcpClientId>,
  config: WorktableConfig,
  entry: string,
  configuredUrl?: string,
  configPath?: string,
  message?: string,
  hasBearer?: boolean
): McpClientStatus {
  const desired = Boolean(config.mcp.clients[adapter.id]?.desired)
  let state: McpClientState = "missing"
  if (!desired) state = "removed"
  else if (configuredUrl === config.mcp.endpoint) state = "configured"
  else if (configuredUrl) state = "drift"
  else state = "pending"
  // On a reachable install /mcp requires a bearer, so a client whose URL matches
  // but lacks the Authorization header (never injected, or stale) would 401 — report
  // drift, not configured. hasBearer===undefined means the adapter can't introspect
  // the header (e.g. CLI-managed claude-code); leave the URL-based state as-is.
  if (
    state === "configured" &&
    config.service.reachable &&
    hasBearer === false
  ) {
    state = "drift"
    message =
      message ??
      "Reachable install requires a bearer token, but this config has none — run `worktable mcp setup` to inject it."
  }
  return {
    id: adapter.id,
    label: adapter.label,
    entry,
    desired,
    state,
    configuredUrl,
    expectedUrl: config.mcp.endpoint,
    configPath: configPath ?? undefined,
    message,
  }
}

function makeJsonAdapter(
  info: McpClientInfo<ConnectorInstallableMcpClientId>,
  path: () => string,
  places: JsonEntryPlaces,
  entryShape: (endpoint: string, token?: string) => Record<string, unknown>
): Adapter {
  const write = (config: WorktableConfig, entry: string, token?: string) => {
    setupJsonUrl(path(), places, entryShape(config.mcp.endpoint, token), entry)
    return baseStatus(info, config, entry, config.mcp.endpoint, path())
  }
  return {
    ...info,
    configPath: path,
    // The connector's own check: the client's command or its folder, so a
    // client installed before it has a config file is found too.
    detect: () => detectClient(info.id) || existsSync(path()),
    status: (config, entry = ownEntry(config, info.id)) =>
      baseStatus(
        info,
        config,
        entry,
        readJsonUrl(path(), places, entry),
        path(),
        undefined,
        readJsonAuth(path(), places, entry)
      ),
    setup: write,
    repair: write,
    remove: (config, entry) => {
      removeJsonUrl(path(), places, entry)
      return baseStatus(info, config, entry, undefined, path())
    },
    printConfig: (config, token, entry) =>
      mcpClientSnippet(info.id, {
        endpoint: config.mcp.endpoint,
        token,
        reachable: config.service.reachable,
        entry,
      }).body,
  }
}

const codexAdapter: Adapter = {
  ...CLIENTS.codex,
  configPath: codexPath,
  detect: () => commandExists("codex") || existsSync(codexPath()),
  status: (config, entry = ownEntry(config, "codex")) => {
    const configError = readCodexConfigError()
    // The routing bridge's entry has no address: it reaches this Worktable through the bridge.
    if (!configError && hasBridgeEntry("codex", entry)) {
      return baseStatus(CLIENTS.codex, config, entry, config.mcp.endpoint, codexPath())
    }
    return baseStatus(
      CLIENTS.codex,
      config,
      entry,
      readCodexUrl(codexPath(), entry),
      codexPath(),
      configError ? `Invalid Codex config: ${configError}` : undefined,
      readCodexAuth(codexPath(), entry)
    )
  },
  setup: (config, entry, token) => {
    // The `codex mcp add` CLI path can't inject an Authorization header, so a
    // tokened setup must write the file directly (the header lands in TOML).
    if (token || !codexCliAdd(config.mcp.endpoint, entry)) {
      writeCodexUrl(config.mcp.endpoint, token, codexPath(), entry)
    }
    turnOffAccount(config, "codex")
    return baseStatus(CLIENTS.codex, config, entry, config.mcp.endpoint, codexPath())
  },
  repair: (config, entry, token) => {
    writeCodexUrl(config.mcp.endpoint, token, codexPath(), entry)
    turnOffAccount(config, "codex")
    return baseStatus(CLIENTS.codex, config, entry, config.mcp.endpoint, codexPath())
  },
  remove: (config, entry) => {
    removeCodex(codexPath(), entry)
    return baseStatus(CLIENTS.codex, config, entry, undefined, codexPath())
  },
  printConfig: (config, token, entry) =>
    mcpClientSnippet("codex", {
      endpoint: config.mcp.endpoint,
      token,
      reachable: config.service.reachable,
      entry,
    }).body,
}

const claudeCodeAdapter: Adapter = {
  ...CLIENTS["claude-code"],
  configPath: () => null,
  detect: () => commandExists("claude"),
  status: (config, entry = ownEntry(config, "claude-code")) => {
    const stored = config.mcp.clients["claude-code"]
    const configuredUrl =
      stored?.desired && stored.state === "configured"
        ? config.mcp.endpoint
        : undefined
    return baseStatus(
      CLIENTS["claude-code"],
      config,
      entry,
      configuredUrl,
      undefined,
      commandExists("claude")
        ? "Use setup/repair to verify via Claude Code CLI."
        : "Claude Code CLI not found."
    )
  },
  setup: (config, entry, token) => {
    // Command shape (URL before --header) lives in the shared claudeCodeAdd.
    const result = claudeCodeAdd(config.mcp.endpoint, token, entry)
    if (result.ok) turnOffAccount(config, "claude-code")
    return baseStatus(
      CLIENTS["claude-code"],
      config,
      entry,
      result.ok ? config.mcp.endpoint : undefined,
      undefined,
      result.ok ? undefined : result.message
    )
  },
  repair: (config, entry, token) => claudeCodeAdapter.setup(config, entry, token),
  remove: (config, entry) => {
    claudeCodeRemove(entry)
    return baseStatus(CLIENTS["claude-code"], config, entry)
  },
  printConfig: (config, token, entry) =>
    mcpClientSnippet("claude-code", {
      endpoint: config.mcp.endpoint,
      token,
      reachable: config.service.reachable,
      entry,
    }).body,
}

export const adapters: Record<ConnectorInstallableMcpClientId, Adapter> = {
  "claude-code": claudeCodeAdapter,
  codex: codexAdapter,
  cursor: makeJsonAdapter(
    CLIENTS.cursor,
    cursorPath,
    JSON_CLIENT_ENTRY_PLACES.cursor,
    cursorEntry
  ),
  opencode: makeJsonAdapter(
    CLIENTS.opencode,
    opencodePath,
    JSON_CLIENT_ENTRY_PLACES.opencode,
    opencodeEntry
  ),
  kilo: makeJsonAdapter(
    CLIENTS.kilo,
    kiloPath,
    JSON_CLIENT_ENTRY_PLACES.kilo,
    opencodeEntry
  ),
  vscode: makeJsonAdapter(
    CLIENTS.vscode,
    () => vscodePath() ?? defaultVscodePath(),
    JSON_CLIENT_ENTRY_PLACES.vscode,
    vscodeEntry
  ),
  copilot: makeJsonAdapter(
    CLIENTS.copilot,
    copilotPath,
    JSON_CLIENT_ENTRY_PLACES.copilot,
    copilotEntry
  ),
  antigravity: makeJsonAdapter(
    CLIENTS.antigravity,
    antigravityPath,
    JSON_CLIENT_ENTRY_PLACES.antigravity,
    antigravityEntry
  ),
  devin: makeJsonAdapter(
    CLIENTS.devin,
    devinPath,
    JSON_CLIENT_ENTRY_PLACES.devin,
    devinEntry
  ),
  junie: makeJsonAdapter(
    CLIENTS.junie,
    juniePath,
    JSON_CLIENT_ENTRY_PLACES.junie,
    junieEntry
  ),
  ...listedAdapters(),
}

/** Clients whose servers sit in one list of URL entries. */
function listedAdapters() {
  const ids = Object.keys(LISTED_PATHS) as (keyof typeof LISTED_PATHS)[]
  return Object.fromEntries(
    ids.map((id) => [
      id,
      makeJsonAdapter(
        CLIENTS[id],
        LISTED_PATHS[id],
        JSON_CLIENT_ENTRY_PLACES[id],
        (endpoint, token) => listedEntry(id, endpoint, token)
      ),
    ])
  ) as Record<keyof typeof LISTED_PATHS, Adapter>
}

export function listClients(includeAll = false): McpClientInfo[] {
  const supported = SUPPORTED_MCP_CLIENT_IDS.map((id) => CLIENTS[id])
  if (!includeAll) return supported
  return [...supported, ...PLANNED_MCP_CLIENT_IDS.map((id) => CLIENTS[id])]
}

export function detectInstalledClients(): ConnectorInstallableMcpClientId[] {
  return CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.filter((id) =>
    adapters[id].detect()
  )
}

export function detectDefaultClients(): ConnectorInstallableMcpClientId[] {
  return detectInstalledClients()
}

export function parseClientSelection(
  values: string[]
): ConnectorInstallableMcpClientId[] {
  const expanded = values
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean)
  const ids = expanded.includes("all")
    ? [...CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS]
    : expanded
  for (const id of ids) {
    if (
      !CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.includes(
        id as ConnectorInstallableMcpClientId
      )
    ) {
      throw new UsageError(
        `Unsupported MCP client: ${id}. This command can configure: ${CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.join(", ")}. Use print-config for manual clients or Settings for desktop extensions.`
      )
    }
  }
  return [...new Set(ids as ConnectorInstallableMcpClientId[])]
}

export function setupClients(
  clientIds: ConnectorInstallableMcpClientId[],
  quiet = false,
  token?: string
): McpClientStatus[] {
  let results: McpClientStatus[] = []
  updateConfig((config) => {
    results = clientIds.map((clientId) => {
      const entry = ownEntry(config, clientId)
      setClientState(config, clientId, true, "pending")
      noteEntry(config, clientId, entry)
      const result = adapters[clientId].setup(config, entry, token)
      setClientState(config, clientId, true, result.state)
      return result
    })
  })
  if (!quiet) printMcpStatuses(results)
  return results
}

export interface ManagedTransactionPlan {
  clientIds: ConnectorInstallableMcpClientId[]
  retireSharedToken: boolean
}

async function hasActiveSharedManagedToken(): Promise<boolean> {
  const workspace = getWorkspaceRoot()
  const tokens = await listTokens()
  return tokens.some(
    (token) =>
      token.agent === MANAGED_AGENT_LABEL &&
      token.workspace === workspace &&
      !token.revokedAt
  )
}

async function managedTransactionClients(
  config: WorktableConfig,
  requested: ConnectorInstallableMcpClientId[]
): Promise<ManagedTransactionPlan> {
  const uniqueRequested = [...new Set(requested)]
  if (!(await hasActiveSharedManagedToken())) {
    return { clientIds: uniqueRequested, retireSharedToken: false }
  }
  const desired = CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.filter((clientId) => {
    const stored = config.mcp.clients[clientId]
    return (
      stored?.desired &&
      (stored.state === "configured" || stored.state === "drift")
    )
  })
  return {
    clientIds: [...new Set([...uniqueRequested, ...desired])],
    retireSharedToken: true,
  }
}

async function rollbackManagedClientTransaction(
  snapshots: ClientConfigSnapshot[],
  candidateTokenIds: string[],
  undoKeys: () => Promise<string[]>
): Promise<string[]> {
  const errors: string[] = []
  for (const snapshot of [...snapshots].reverse()) {
    if (snapshot.mutationCaptured === undefined) continue
    if (!snapshot.mutationCaptured) {
      errors.push(
        `${MCP_CLIENTS[snapshot.id].label}: config was written but its rollback state could not be captured safely`
      )
      continue
    }
    const restored = restoreClientConfig(snapshot)
    if (!restored.ok) {
      errors.push(
        `${MCP_CLIENTS[snapshot.id].label}: ${restored.message ?? "rollback failed"}`
      )
    }
  }
  // A key the key store still holds may be the new one, so it stays valid.
  if (errors.length === 0) errors.push(...(await undoKeys()))
  if (errors.length === 0) {
    for (const candidateTokenId of candidateTokenIds) {
      if (!(await revokeToken(candidateTokenId))) {
        errors.push(
          `could not revoke uncommitted replacement token ${candidateTokenId}`
        )
      }
    }
  } else {
    errors.push(
      "replacement credentials were left active because at least one client rollback was incomplete"
    )
  }
  return errors
}

async function abortManagedClientTransaction(
  err: unknown,
  snapshots: ClientConfigSnapshot[],
  candidateTokenIds: string[],
  undoKeys: () => Promise<string[]> = async () => []
): Promise<never> {
  const rollbackErrors = await rollbackManagedClientTransaction(
    snapshots,
    candidateTokenIds,
    undoKeys
  )
  const reason = (err as Error).message
  // Only a complete undo leaves every agent as it was. Otherwise some agent
  // may hold its new token, and saying nothing changed would mislead.
  throw new UsageError(
    rollbackErrors.length === 0
      ? `No agents were changed: ${reason}. Your agents' old tokens still work.`
      : `The update stopped partway: ${reason}. Some agents could not be put back and may hold a new token: ${rollbackErrors.join("; ")}`
  )
}

/**
 * Rotate per-client same-machine credentials as a two-phase config transaction.
 * Other previously configured or drifted desired clients are included only when
 * an active legacy shared `managed` token still exists in this workspace, so
 * retiring it cannot leave them on a revoked key. Pending/missing clients have
 * no known managed bearer and must not block an unrelated repair merely because
 * their setup previously failed.
 */
export async function setupManagedClients(
  requested: ConnectorInstallableMcpClientId[],
  quiet = false,
  /** Filled with each client's key, for setup to speak to the Worktable as that agent. */
  keys?: Map<ConnectorInstallableMcpClientId, string>,
  options?: { onPlan?: (plan: ManagedTransactionPlan) => void }
): Promise<McpClientStatus[]> {
  const config = readConfig()
  applyRuntimeConfig(config)
  if (teamsEnabled()) throw new UsageError("Connect your agents from Settings → Agents when Teams is enabled.")
  const plan = await managedTransactionClients(config, requested)
  const { clientIds, retireSharedToken } = plan
  if (clientIds.length === 0) {
    return []
  }
  const given = await giveClientsOwnKeys(
    config,
    clientIds,
    clientIds.map((clientId) => ownEntry(config, clientId)),
    retireSharedToken ? [MANAGED_AGENT_LABEL] : [],
    { beforeWrite: () => options?.onPlan?.(plan) }
  )
  for (const [clientId, key] of given) keys?.set(clientId, key)
  const committed = readConfig()
  const results = clientIds.map((clientId) => adapters[clientId].status(committed))
  if (!quiet) printMcpStatuses(results)
  return results
}

function isRouted(clientId: ConnectorInstallableMcpClientId): clientId is RoutedProgram {
  return (ROUTED_PROGRAMS as readonly string[]).includes(clientId)
}

/** A self-hosted Worktable a program reaches with a key from the key store. */
export interface StoredWorktable {
  handle: string
  name: string
  address: string
  key: string
}

/**
 * How Codex and Claude Code reach their Worktables after this transaction.
 * With agent previews on, each gets one entry that runs the routing bridge
 * (`folds`). With them off, each Worktable the bridge reached gets its own
 * entry again, with the key from the key store (`unfolds`).
 */
interface Routing {
  here: { endpoint: string; handle: string; name: string }
  store?: AgentKeyStore
  folds: Map<RoutedProgram, FoldPlan>
  unfolds: Map<RoutedProgram, StoredWorktable[]>
}

async function planRouting(
  config: WorktableConfig,
  clientIds: ConnectorInstallableMcpClientId[]
): Promise<Routing | null> {
  const programs = clientIds.filter(isRouted)
  const worktable = programs.length > 0 ? currentWorktable() : null
  // Before this computer's Worktable first started there is nothing to route to.
  if (!worktable) return null
  const here = { endpoint: config.mcp.endpoint, handle: worktable.handle, name: worktable.name }
  const routing: Routing = { here, folds: new Map(), unfolds: new Map() }
  if (agentPreviewsOn()) {
    await settleKeyStore(programs)
    routing.store = openAgentKeyStore()
    const plans = await Promise.all(programs.map((program) => planFold(program, here)))
    keepHandlesToOneAddress(plans)
    for (const plan of plans) routing.folds.set(plan.program, plan)
    return routing
  }
  const state = readRouterState()
  if (!state?.keys) return routing
  try {
    routing.store = openAgentKeyStore()
    for (const program of programs) routing.unfolds.set(program, await storedWorktables(program, routing.store, state))
  } catch (error) {
    if (!(error instanceof AgentKeysUnavailableError)) throw error
    // This computer's own entry still comes back; the others need the keys.
    console.log(`Your other Worktables weren't connected again: ${error.message}`)
    delete routing.store
    routing.unfolds.clear()
  }
  return routing
}

/**
 * A Worktable names its own handle, so two addresses can claim the same one,
 * and a key stored for a handle goes to the address router.json lists for it.
 * An entry that claims a handle another address already has, here or in
 * router.json, is left as it is, so no key is sent where it didn't come from.
 */
function keepHandlesToOneAddress(plans: FoldPlan[]): void {
  const state = readRouterState()
  const claims = new Map<string, string[]>()
  for (const plan of plans) {
    for (const worktable of plan.folded) {
      if (worktable.kind !== "self-hosted" || !worktable.address) continue
      claims.set(worktable.handle, [...(claims.get(worktable.handle) ?? []), worktable.address])
    }
  }
  for (const plan of plans) {
    plan.folded = plan.folded.filter((worktable) => {
      if (worktable.kind !== "self-hosted" || !worktable.address) return true
      // The address router.json lists decides; otherwise any two claims conflict.
      const listed = state?.worktables.some((known) => known.handle === worktable.handle)
      const others = (claims.get(worktable.handle) ?? []).filter((address) => !sameAddress(address, worktable.address!))
      const elsewhere = listed ? handleElsewhere(state, worktable.handle, worktable.address) : others[0]
      if (!elsewhere) return true
      plan.left.push({ entry: worktable.entry, reason: `it answers as @${worktable.handle}, which ${elsewhere} also does` })
      return false
    })
    settleBridgeEntry(plan)
  }
}

/** The self-hosted Worktables this program reaches with a key from the key store. */
async function storedWorktables(program: RoutedProgram, store: AgentKeyStore, state: RouterState): Promise<StoredWorktable[]> {
  const stored: StoredWorktable[] = []
  for (const worktable of state.worktables) {
    if (worktable.kind !== "self-hosted" || !worktable.address) continue
    const key = await store.get(program, worktable.handle)
    if (key) stored.push({ handle: worktable.handle, name: worktable.name, address: worktable.address, key })
  }
  return stored
}

/**
 * The other Worktables a program reaches through its bridge entry, which
 * removing that entry keeps, each with an entry of its own. Read before
 * `removeClient`, which can't wait for the keychain.
 */
export async function worktablesKeptOnRemove(clientId: ConnectorInstallableMcpClientId): Promise<StoredWorktable[]> {
  if (!isRouted(clientId)) return []
  try {
    if (!hasBridgeEntry(clientId, ownEntry(readConfig(), clientId))) return []
    const state = readRouterState()
    if (!state?.keys) return []
    return await storedWorktables(clientId, openAgentKeyStore(), state)
  } catch (error) {
    // Removing the bridge without them would disconnect the others too.
    throw new UsageError(
      `${MCP_CLIENTS[clientId].label} wasn't changed: Worktable couldn't read the keys for your other Worktables (${(error as Error).message}).`
    )
  }
}

/** The key this program already has for this computer's Worktable, if it is kept. */
async function keptKey(routing: Routing | null, clientId: ConnectorInstallableMcpClientId): Promise<string | undefined> {
  if (!routing || !isRouted(clientId)) return undefined
  const inEntry = routing.folds.get(clientId)?.folded.find((worktable) => worktable.kind === "this-computer")?.key
  if (inEntry) return inEntry
  return (await routing.store?.get(clientId, routing.here.handle).catch(() => null)) ?? undefined
}

/** Replace the program's entries with the one that runs the bridge. Returns what it turned off. */
function writeFold(plan: FoldPlan, endpoint: string): string[] {
  for (const worktable of plan.folded) {
    if (worktable.entry !== plan.entry) removeWorktableEntry(plan.program, worktable.entry)
  }
  if (!hasStdioEntry(plan.program, plan.entry, plan.target)) writeStdioEntry(plan.program, plan.entry, plan.target)
  return turnOffAccountWorktable(plan.program, endpoint)
}

/** Give each Worktable the bridge reached its own entry again, beside this computer's. */
function writeUnfold(program: RoutedProgram, entry: string, stored: StoredWorktable[]): string[] {
  for (const listed of readWorktableEntryConfigs(program)) {
    if (listed.name !== entry && isBridgeEntry(listed, program)) removeWorktableEntry(program, listed.name)
  }
  const turnedOff: string[] = []
  for (const worktable of stored) {
    const installed = installClient(program, { endpoint: worktable.address, token: worktable.key, name: worktable.name })
    if (!installed.ok) throw new Error(`${worktable.name}: ${installed.message ?? "configuration failed"}`)
    turnedOff.push(...(installed.turnedOff ?? []))
  }
  return turnedOff
}

/** router.json as it was, to put back. */
function readRouterFile(): string | null {
  try {
    return readFileSync(routerStatePath(), "utf8")
  } catch {
    return null
  }
}

function restoreRouterFile(text: string | null): void {
  const path = routerStatePath()
  if (text === null) {
    rmSync(path, { force: true })
    return
  }
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, text, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

/** List this computer's Worktable and the folded ones in router.json. */
function recordFolds(routing: Routing): void {
  updateRouterState((state) => {
    const upsert = (worktable: RouterWorktable) => {
      const index = state.worktables.findIndex((listed) => listed.handle === worktable.handle)
      if (index === -1) state.worktables.push(worktable)
      else state.worktables[index] = worktable
    }
    // A workspace switch leaves this computer with another Worktable.
    state.worktables = state.worktables.filter(
      (listed) => listed.kind !== "this-computer" || listed.handle === routing.here.handle
    )
    upsert({ handle: routing.here.handle, name: routing.here.name, kind: "this-computer" })
    const folded = [...routing.folds.values()].flatMap((plan) => plan.folded)
    for (const worktable of folded) {
      if (worktable.kind === "self-hosted" && worktable.address) {
        upsert({ handle: worktable.handle, name: worktable.name, kind: "self-hosted", address: worktable.address })
      }
    }
    if (!state.worktables.some((listed) => listed.handle === state.default)) {
      // The Worktable that had the `worktable` entry stays the one agents
      // reach first, when every program had the same one there. The Default
      // is shared, so otherwise it is this computer's.
      const first = [...routing.folds.values()].map(
        (plan) => plan.folded.find((worktable) => worktable.entry === DEFAULT_ENTRY)?.handle
      )
      state.default = first.every((handle) => handle && handle === first[0]) ? first[0]! : routing.here.handle
    }
  })
}

/**
 * Write each client's entry with a key of its own and turn the account's
 * Worktable off in it, as one transaction: when any client fails, every one
 * is put back as it was, new keys are revoked and keys moved into the key
 * store are taken out again. `retireAgentLabels` names older shared keys the
 * new ones replace. With `keepKeys`, a program keeps the key it already has
 * for this computer's Worktable instead of getting a new one.
 *
 * With agent previews on, Codex and Claude Code get one entry that runs the
 * routing bridge, and their keys go to the key store: the folded entries'
 * keys as they are, and this computer's. With previews off, they get one
 * entry per Worktable again.
 */
async function giveClientsOwnKeys(
  config: WorktableConfig,
  clientIds: ConnectorInstallableMcpClientId[],
  requestedEntries: string[],
  retireAgentLabels: string[],
  options: { keepKeys?: boolean; beforeWrite?: () => void } = {}
): Promise<Map<ConnectorInstallableMcpClientId, string>> {
  const routing = await planRouting(config, clientIds)
  const foldOf = (clientId: ConnectorInstallableMcpClientId) =>
    isRouted(clientId) ? routing?.folds.get(clientId) : undefined
  const entries = clientIds.map((clientId, index) => foldOf(clientId)?.entry ?? requestedEntries[index]!)
  const preflights = clientIds.map((clientId, index) =>
    preflightClient(clientId, { replace: true, entry: entries[index]! })
  )
  const blocked = preflights.find((outcome) => !outcome.ok || !outcome.snapshot)
  if (blocked) {
    throw new UsageError(
      `No agents were changed because ${MCP_CLIENTS[blocked.id].label} could not be updated: ${blocked.message ?? "its setup could not be checked"}`
    )
  }

  options.beforeWrite?.()

  const snapshots = preflights.map((outcome) => outcome.snapshot!)
  const turnedOff = new Map<ConnectorInstallableMcpClientId, string[]>()
  const kept = new Map<ConnectorInstallableMcpClientId, string>()
  if (options.keepKeys) {
    for (const clientId of clientIds) {
      const key = await keptKey(routing, clientId)
      if (key) kept.set(clientId, key)
    }
  }
  const minted = new Map<ConnectorInstallableMcpClientId, Awaited<ReturnType<typeof createToken>>>()
  try {
    for (const clientId of clientIds) {
      if (kept.has(clientId)) continue
      const agent = managedClientAgentLabel(clientId)
      minted.set(
        clientId,
        await createToken({
          // Setting a client up again keeps the access its owner chose.
          scopes: (await currentAgentScopes(agent)) ?? MANAGED_TOKEN_SCOPES,
          agent,
        })
      )
    }
  } catch (error) {
    for (const candidate of minted.values()) {
      await revokeToken(candidate.metadata.id).catch(() => false)
    }
    throw error
  }
  const candidateTokenIds = [...minted.values()].map((candidate) => candidate.metadata.id)
  const keyOf = (clientId: ConnectorInstallableMcpClientId) => kept.get(clientId) ?? minted.get(clientId)!.token

  // Keys moved into the key store, with what each replaced, to put back.
  const stored: Array<{ program: RoutedProgram; handle: string; previous: string | null }> = []
  const routerBefore = routing && routing.folds.size > 0 ? readRouterFile() : undefined
  const undoKeys = async (): Promise<string[]> => {
    const errors: string[] = []
    for (const { program, handle, previous } of stored.reverse()) {
      try {
        if (previous) await routing!.store!.set(program, handle, previous)
        else await routing!.store!.delete(program, handle)
      } catch (error) {
        errors.push(`could not take ${PROGRAM_LABELS[program]}'s key for @${handle} out of the key store: ${(error as Error).message}`)
      }
    }
    if (routerBefore !== undefined) {
      try {
        restoreRouterFile(routerBefore)
      } catch (error) {
        errors.push(`could not put router.json back: ${(error as Error).message}`)
      }
    }
    return errors
  }

  try {
    if (routing && routing.folds.size > 0) {
      const store = routing.store!
      for (const [program, plan] of routing.folds) {
        const keys = new Map<string, string>([[routing.here.handle, keyOf(program)]])
        for (const worktable of plan.folded) {
          if (worktable.kind === "self-hosted" && worktable.key && !keys.has(worktable.handle)) {
            keys.set(worktable.handle, worktable.key)
          }
        }
        for (const [handle, key] of keys) {
          const previous = await store.get(program, handle)
          stored.push({ program, handle, previous })
          await store.set(program, handle, key)
        }
      }
      recordFolds(routing)
    }

    for (let index = 0; index < clientIds.length; index++) {
      const clientId = clientIds[index]!
      const snapshot = snapshots[index]!
      const current = validateClientConfigSnapshot(snapshot)
      if (!current.ok) {
        throw new Error(
          `${MCP_CLIENTS[clientId].label}: ${current.message ?? "config changed after preflight"}`
        )
      }

      let failure: string | undefined
      const plan = foldOf(clientId)
      if (plan) {
        try {
          turnedOff.set(clientId, writeFold(plan, config.mcp.endpoint))
        } catch (error) {
          failure = (error as Error).message
        }
      } else {
        const installed = installClient(
          clientId,
          { endpoint: config.mcp.endpoint, token: keyOf(clientId) },
          { entry: entries[index]! }
        )
        if (!installed.ok) failure = installed.message ?? "configuration failed"
        else {
          const off = [...(installed.turnedOff ?? [])]
          const unfold = isRouted(clientId) ? routing?.unfolds.get(clientId) : undefined
          if (unfold) {
            try {
              off.push(...writeUnfold(clientId as RoutedProgram, entries[index]!, unfold))
            } catch (error) {
              failure = (error as Error).message
            }
          }
          if (off.length > 0) turnedOff.set(clientId, [...new Set(off)])
        }
      }
      const captured = captureClientConfigMutation(snapshot)
      if (!captured.ok) {
        throw new Error(
          `${MCP_CLIENTS[clientId].label}: ${captured.message ?? "could not capture rollback state"}`
        )
      }
      if (failure) throw new Error(`${MCP_CLIENTS[clientId].label}: ${failure}`)
    }
  } catch (err) {
    return abortManagedClientTransaction(err, snapshots, candidateTokenIds, undoKeys)
  }

  try {
    if (
      candidateTokenIds.length > 0 &&
      !(await finalizeAgentTokenRotations(candidateTokenIds, {
        retireAgentLabels,
      }))
    ) {
      throw new Error("could not finalize the replacement managed credentials")
    }
  } catch (err) {
    return abortManagedClientTransaction(err, snapshots, candidateTokenIds, undoKeys)
  }

  try {
    updateConfig((current) => {
      clientIds.forEach((clientId, index) => {
        setClientState(current, clientId, true, "configured")
        noteEntry(current, clientId, entries[index])
        rememberTurnedOff(current, clientId, turnedOff.get(clientId))
      })
    })
  } catch (err) {
    throw new UsageError(
      `Your agents were updated, but Worktable could not save their status: ${(err as Error).message}. The new tokens are active; do not restore the old ones.`
    )
  }
  for (const plan of routing?.folds.values() ?? []) {
    for (const { entry, reason } of plan.left) {
      console.log(`${PROGRAM_LABELS[plan.program]}: left ${entry} as it is: ${reason}.`)
    }
  }
  return new Map(clientIds.map((clientId) => [clientId, keyOf(clientId)]))
}

export async function repairClients(): Promise<McpClientStatus[]> {
  const config = readConfig()
  // Point WORKTABLE_WORKSPACE at the config's workspace BEFORE any mint. Tokens
  // are workspace-bound (createToken defaults to getWorkspaceRoot()), and the
  // `mcp repair` action does not run applyRuntimeConfig first — without this a
  // repair in a clean env would mint a token bound to the ambient/default
  // workspace, so verifyToken would reject the injected bearer and 401 the very
  // agent repair is meant to keep working.
  applyRuntimeConfig(config)
  const desired = CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.filter(
    (clientId) => config.mcp.clients[clientId]?.desired
  )
  // The bridge sends agents here when it can't read their keys.
  await repairKeyStore({ programs: desired.filter(isRouted) })
  if (agentsGetOwnKeys(config)) {
    const repairable = desired.filter((clientId) => {
      const stored = config.mcp.clients[clientId]
      return (
        stored?.state === "configured" ||
        stored?.state === "drift" ||
        adapters[clientId].detect()
      )
    })
    return setupManagedClients(repairable)
  }

  let results: McpClientStatus[] = []
  updateConfig((current) => {
    results = desired.map((clientId) => {
      const entry = ownEntry(current, clientId)
      const result = adapters[clientId].repair(current, entry)
      setClientState(current, clientId, true, result.state)
      noteEntry(current, clientId, entry)
      return result
    })
  })
  printMcpStatuses(results)
  return results
}

/**
 * Remove this Worktable's entry from a client. When that entry is the routing
 * bridge, each other Worktable it reached (`keep`, from
 * `worktablesKeptOnRemove`) gets its own entry again, so removing this
 * Worktable leaves the others.
 */
export function removeClient(
  clientId: ConnectorInstallableMcpClientId,
  keep: StoredWorktable[] = []
): McpClientStatus {
  let result: McpClientStatus | undefined
  updateConfig((config) => {
    adoptTurnedOff(config)
    // What an earlier version kept in this config, if it couldn't move.
    const kept = config.mcp.clients[clientId]?.turnedOff ?? []
    const entry = ownEntry(config, clientId)
    const label = MCP_CLIENTS[clientId].label
    // Removing the bridge and writing the others' entries is one change: if
    // any of them can't be written, the bridge is put back.
    const snapshot = keep.length > 0 ? preflightClient(clientId, { replace: true, entry }) : undefined
    if (snapshot && (!snapshot.ok || !snapshot.snapshot)) {
      throw new UsageError(`${label} wasn't changed: ${snapshot.message ?? "its config couldn't be checked"}`)
    }
    result = adapters[clientId].remove(config, entry)
    const failed = keep.flatMap((worktable) => {
      const installed = installClient(clientId, { endpoint: worktable.address, token: worktable.key, name: worktable.name })
      return installed.ok ? [] : [`${worktable.name}: ${installed.message ?? "configuration failed"}`]
    })
    if (failed.length > 0) {
      const restored = captureClientConfigMutation(snapshot!.snapshot!).ok && restoreClientConfig(snapshot!.snapshot!).ok
      throw new UsageError(
        restored
          ? `${label} wasn't removed, so it still reaches your other Worktables: ${failed.join("; ")}`
          : `${label} was removed, but its other Worktables couldn't all be connected again: ${failed.join("; ")}. Run \`worktable mcp setup\`.`
      )
    }
    // The account's Worktable stays off while the agent has another
    // Worktable, from this install or another, and comes back on with the
    // last one, whichever install turned it off.
    let restored = false
    try {
      if (worktableEntries(clientId).length === 0) {
        turnOnAccountWorktable(clientId, [...new Set([...turnedOffIn(clientId), ...kept])])
        restored = true
        forgetTurnedOff(clientId)
      }
    } catch {
      // A settings file that no longer reads is the person's to fix; the
      // connection itself is gone either way.
    }
    // Worktable's line in the agent's rules goes with its last Worktable,
    // unless another agent that reads the same file still has one.
    try {
      if ([clientId, ...agentsSharingRules(clientId)].every((id) => worktableEntries(id).length === 0))
        removeAgentRules(clientId)
    } catch {
      // A rules file that can't be read or written stays as it is.
    }
    setClientState(config, clientId, false, "removed")
    if (!restored && kept.length > 0) config.mcp.clients[clientId]!.turnedOff = kept
  })
  return result!
}

/**
 * The entry Worktable's own setup wrote for this Worktable in a client, as an
 * older version left it: the one this config records, or, in a client it has
 * no record of, a `worktable` or `worktable-…` entry exactly as a tokenless
 * setup writes it for this Worktable. Anything else in the client is the
 * person's.
 */
function olderSetupEntry(
  config: WorktableConfig,
  clientId: ConnectorInstallableMcpClientId
): { entry: string; keyless: boolean } | undefined {
  const endpoint = config.mcp.endpoint
  const record = config.mcp.clients[clientId]
  if (record) {
    if (!record.desired || (record.state !== "configured" && record.state !== "drift")) return undefined
    const entry = record.entry ?? DEFAULT_ENTRY
    const standing = entryStanding(clientId, entry, endpoint)
    if (standing === "missing" || standing === "elsewhere") return undefined
    return { entry, keyless: standing === "keyless" }
  }
  const found = worktableEntries(clientId).find(
    ({ name }) => entryStanding(clientId, name, endpoint) === "keyless"
  )
  return found ? { entry: found.name, keyless: true } : undefined
}

/** Where `migrateOlderSetups` notes the version that last ran it. */
function migratedVersionPath(): string {
  return join(getAppDir(), "agents-migrated")
}

/** Whether this version has already brought older agent setups up to date. */
export function olderSetupsMigrated(): boolean {
  try {
    return readFileSync(migratedVersionPath(), "utf8").trim() === VERSION
  } catch {
    return false
  }
}

/**
 * Bring agents that an older version of Worktable set up for this Worktable
 * to what setup does now, without asking: each gets its own key if it has
 * none, and the account's Worktable is turned off in Codex and Claude Code
 * and remembered, so removing the agent turns it back on. An entry keeps its
 * name and everything the person set. A client that can't be brought over is
 * left exactly as it was, with one line saying why. Running it again changes
 * nothing.
 */
export async function migrateOlderSetups(): Promise<void> {
  const config = updateConfig(adoptTurnedOff)
  applyRuntimeConfig(config)
  // A team Worktable connects agents from Settings, so they keep their
  // entries; the account's Worktable still goes off.
  const mintKeys = !teamsEnabled()
  const previewsOn = agentPreviewsOn()
  for (const clientId of CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS) {
    const label = MCP_CLIENTS[clientId].label
    try {
      const older = olderSetupEntry(config, clientId)
      const record = config.mcp.clients[clientId]
      const setUp = Boolean(older) || (record?.desired && (record.state === "configured" || record.state === "drift"))
      // Codex and Claude Code reach every Worktable through one entry with
      // previews on, and through one entry per Worktable with them off.
      if (mintKeys && setUp && isRouted(clientId) && currentWorktable()) {
        if (previewsOn ? foldWanted(clientId, config.mcp.endpoint) : hasBridgeEntry(clientId)) {
          await giveClientsOwnKeys(config, [clientId], [older?.entry ?? ownEntry(config, clientId)], [], { keepKeys: true })
          console.log(
            previewsOn
              ? `${label}: now reaches your Worktables through one entry.`
              : `${label}: has one entry for each Worktable again.`
          )
          continue
        }
      }
      if (!older) continue
      if (older.keyless && mintKeys) {
        await giveClientsOwnKeys(config, [clientId], [older.entry], [])
        console.log(`${label}: gave its Worktable connection its own key.`)
        continue
      }
      const turnedOff = turnOffAccountWorktable(clientId, config.mcp.endpoint)
      try {
        updateConfig((current) => {
          if (!current.mcp.clients[clientId]) {
            setClientState(current, clientId, true, "configured")
            noteEntry(current, clientId, older.entry)
          }
          rememberTurnedOff(current, clientId, turnedOff)
        })
      } catch (err) {
        // Off but not remembered, removing the agent couldn't turn it back on.
        turnOnAccountWorktable(clientId, turnedOff)
        throw err
      }
      if (turnedOff.length > 0) console.log(`${label}: turned off the account's Worktable.`)
    } catch (err) {
      console.log(`${label}: left as it was: ${(err as Error).message}`)
    }
  }
  writeFileSync(migratedVersionPath(), `${VERSION}\n`, { mode: 0o600 })
}

/**
 * For `worktable login`, with agent previews on: Codex and Claude Code get the
 * one entry that runs the routing bridge, as setup gives them, keeping the
 * keys they have. Returns the programs that have it; says why for the others.
 */
export async function routeThroughBridge(programs: RoutedProgram[]): Promise<RoutedProgram[]> {
  const config = readConfig()
  applyRuntimeConfig(config)
  if (teamsEnabled()) throw new UsageError("Connect your agents from Settings → Agents when Teams is enabled.")
  if (!currentWorktable()) throw new UsageError("Start Worktable first with `worktable launch`.")
  const routed: RoutedProgram[] = []
  for (const program of programs) {
    try {
      if (!hasBridgeEntry(program) || foldWanted(program, config.mcp.endpoint)) {
        const older = olderSetupEntry(config, program)
        await giveClientsOwnKeys(config, [program], [older?.entry ?? ownEntry(config, program)], [], { keepKeys: true })
      }
      routed.push(program)
    } catch (error) {
      console.error(`${PROGRAM_LABELS[program]} wasn't set up: ${(error as Error).message}`)
    }
  }
  return routed
}

export function getMcpStatuses(config: WorktableConfig): McpClientStatus[] {
  return CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.map((clientId) =>
    adapters[clientId].status(config)
  )
}

export function printMcpStatuses(statuses: McpClientStatus[]): void {
  console.log("Agents:")
  for (const status of statuses) {
    let detail: string
    if (status.state === "drift" && status.configuredUrl) {
      detail = `drift: configured ${status.configuredUrl}, expected ${status.expectedUrl}`
    } else {
      // "pending" is internal jargon; show the friendlier phrase and, when we
      // captured a reason (e.g. "Claude Code CLI not found."), surface it so the
      // user sees WHY a client isn't connected rather than a bare state word.
      const label = status.state === "pending" ? "not connected" : status.state
      detail =
        status.state !== "configured" && status.message
          ? `${label} — ${status.message}`
          : label
    }
    // Named only when connected beside another Worktable.
    const entry = status.desired && status.entry !== DEFAULT_ENTRY ? ` (${status.entry})` : ""
    console.log(`  ${status.label.padEnd(12)} ${detail}${entry}`)
  }
}

/**
 * Print a client's config. On this machine it names the entry this Worktable
 * has, or would get, in that client; elsewhere it is `worktable`.
 */
export function printClientConfig(
  clientId: McpSnippetClientId,
  config: WorktableConfig,
  token?: string,
  options: { thisMachine?: boolean } = {}
): void {
  const installable = CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.includes(
    clientId as ConnectorInstallableMcpClientId
  )
  const entry =
    options.thisMachine && installable
      ? ownEntry(config, clientId as ConnectorInstallableMcpClientId)
      : undefined
  console.log(
    mcpClientSnippet(clientId, {
      endpoint: config.mcp.endpoint,
      token,
      reachable: config.service.reachable,
      ...(entry ? { entry } : {}),
    }).body
  )
}
