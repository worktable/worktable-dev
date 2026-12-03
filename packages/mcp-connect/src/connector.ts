import { hostname } from "node:os"
import {
  CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS,
  MCP_CLIENTS,
  type ConnectorInstallableMcpClientId,
} from "@worktable/types/mcp-clients"
import {
  captureClientConfigMutation,
  connectClientOnce,
  detectClient,
  installClient,
  preflightClient,
  restoreClientConfig,
  signInClient,
  signInInstruction,
  validateClientConfigSnapshot,
  DEFAULT_ENTRY,
  type ClientConfigSnapshot,
  type InstallOutcome,
  type PreflightOutcome,
} from "./client-config.ts"
import {
  isSkillCatalogClient,
  PUBLIC_SKILLS_ORIGIN,
  setUpCatalogSkills,
} from "./skill-catalog.ts"
import { isSkillPluginClient, setUpSkills } from "./skill-plugin.ts"
import { verifyMcpEndpoint } from "./verify.ts"
import { noteAgentRulesAdded, offerAgentRules } from "./agent-rules.ts"

// ============================================================
// Remote agent connector (the code behind `curl .../connect.sh | sh`)
// ============================================================
//
// Runs on the machine where the coding agent lives — NOT on the Worktable
// host. Redeems a pairing code against the Worktable instance, writes the
// local client config with the endpoint + minted bearer, verifies the real
// MCP path end to end, and reports progress back to the pairing session so
// the Settings flow shows live status. On Cloud (--oauth) it writes a
// tokenless entry and starts the client's own OAuth sign-in instead.
// Set up for one client, it then gives Claude Code, Codex, Copilot CLI, VS
// Code, Antigravity, Devin, Factory Droid, Pi or Kiro Worktable's skills as a
// plugin, and Junie, Zed, Cline, Warp and Amp a copy of them
// (skill-plugin.ts); OpenCode and Kilo get the Worktable's skills address
// (skill-catalog.ts), or on Cloud the public one. The connection never
// depends on that step.
// Each agent that reads a rules file is then asked whether to add Worktable's
// line to it (agent-rules.ts); --rules adds it without asking and
// --no-rules leaves it out. Without a terminal it is added only with --rules.
// Must run under plain Node 18+ or Bun.
//
// Each Worktable gets its own entry in a client: the first one `worktable`,
// others `worktable-<name>`, and connecting a Worktable again updates its
// own (client-config.ts `entryFor`). --replace rewrites that entry even when
// it is already set up.
//
// Usage:
//   connect.mjs <code-or-pairing-url> [--client <id>] [--all] [--replace] [--rules|--no-rules]
//   connect.mjs --oauth --server <origin> [--mcp-url <endpoint>] [--name <worktable>] [--client <id>] [--all] [--replace] [--rules|--no-rules]

interface ConnectorArgs {
  code: string | null
  origin: string
  client: ConnectorInstallableMcpClientId | null
  all: boolean
  replace: boolean
  oauth: boolean
  /** --rules or --no-rules; unset asks on the terminal. */
  rules?: boolean
  mcpUrl?: string
  /** The Worktable's name, which names its entry when it isn't an agent's first. */
  name?: string
}

export interface ConnectorIo {
  log(line: string): void
  error(line: string): void
}

function usage(): string {
  return [
    "Usage:",
    "  connect.mjs <code-or-pairing-url> [--client <id>] [--all] [--replace] [--rules|--no-rules] [--server <origin>]",
    "  connect.mjs --oauth --server <origin> [--mcp-url <endpoint>] [--name <worktable>] [--client <id>] [--all] [--replace] [--rules|--no-rules]",
    `Clients: ${CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.join(", ")}`,
  ].join("\n")
}

export function parseConnectorArgs(argv: string[]): ConnectorArgs {
  let code: string | null = null
  let origin: string | null = null
  let client: ConnectorInstallableMcpClientId | null = null
  let all = false
  let replace = false
  let oauth = false
  let rules: boolean | undefined
  let mcpUrl: string | undefined
  let name: string | undefined

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--server") {
      origin = argv[++i] ?? null
    } else if (arg === "--mcp-url") {
      mcpUrl = argv[++i]
      if (!mcpUrl)
        throw new Error("Pass the Worktable’s MCP URL after --mcp-url")
    } else if (arg === "--name") {
      name = argv[++i]?.trim()
      if (!name) throw new Error("Pass the Worktable’s name after --name")
    } else if (arg === "--client") {
      const value = argv[++i] ?? ""
      if (
        !CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.includes(
          value as ConnectorInstallableMcpClientId
        )
      ) {
        throw new Error(`Unknown client "${value}".\n${usage()}`)
      }
      client = value as ConnectorInstallableMcpClientId
    } else if (arg === "--all") {
      all = true
    } else if (arg === "--replace") {
      replace = true
    } else if (arg === "--oauth") {
      oauth = true
    } else if (arg === "--rules" || arg === "--no-rules") {
      if (rules !== undefined && rules !== (arg === "--rules"))
        throw new Error(`--rules and --no-rules are mutually exclusive.\n${usage()}`)
      rules = arg === "--rules"
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown flag "${arg}".\n${usage()}`)
    } else if (!code) {
      code = arg
    } else {
      throw new Error(`Unexpected argument "${arg}".\n${usage()}`)
    }
  }

  if (!code && !oauth) throw new Error(usage())
  if (code && oauth) {
    throw new Error(
      `A pairing code cannot be combined with --oauth.\n${usage()}`
    )
  }
  if (client && all) {
    // --all installs every detected client while --client labels the single
    // minted token for one of them: a later reconnect of that client would
    // rotate the shared token out from under the others. Refuse the combo
    // BEFORE any redemption burns the code.
    throw new Error(`--client and --all are mutually exclusive.\n${usage()}`)
  }

  // A full pairing URL carries both the origin and the code:
  //   https://wt.example.com/connect/ABCDE-FGHJK
  if (code && /^https?:\/\//i.test(code)) {
    const url = new URL(code)
    const last = url.pathname.split("/").filter(Boolean).pop()
    if (!last) throw new Error(`No pairing code in URL "${code}".`)
    origin = origin ?? url.origin
    code = last
  }

  if (!origin) {
    throw new Error(
      "No server origin. Pass the full pairing URL, or --server <origin>."
    )
  }

  const server = new URL(origin)
  if (mcpUrl) {
    const endpoint = new URL(mcpUrl)
    if (
      !oauth ||
      endpoint.origin !== server.origin ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash ||
      !["http:", "https:"].includes(endpoint.protocol) ||
      !/^\/api\/mcp(?:\/[wd]\/[A-Za-z0-9_-]+(?:\/i\/[A-Za-z0-9_-]+)?)?\/?$/.test(
        endpoint.pathname
      )
    )
      throw new Error(
        "--mcp-url must be an OAuth MCP endpoint on the chosen Worktable server"
      )
    mcpUrl = endpoint.href.replace(/\/+$/, "")
  }
  return {
    code,
    ...(mcpUrl ? { mcpUrl } : {}),
    ...(name ? { name } : {}),
    origin: server.origin,
    client,
    all,
    replace,
    oauth,
    ...(rules !== undefined ? { rules } : {}),
  }
}

/** A computer's short name, as Worktable shows it beside an agent. */
export function machineName(hostname: string): string | null {
  const name = hostname.split(".")[0]!.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 63)
  return /^[A-Za-z0-9]/.test(name) ? name : null
}

interface RedeemResponse {
  mcpUrl: string
  token: string
  client: ConnectorInstallableMcpClientId | null
  scopes: string[]
  workspaceName: string
}

async function postJson(
  url: string,
  body: Record<string, unknown>,
  bearer?: string
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
    },
    body: JSON.stringify(body),
  })
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
  return { status: res.status, json }
}

type CompletionResult = "completed" | "failed"

export interface ConnectorDependencies {
  postJson: typeof postJson
  sleep(delayMs: number): Promise<void>
  hostname(): string
  detectClient: typeof detectClient
  preflightClient: typeof preflightClient
  validateClientConfigSnapshot: typeof validateClientConfigSnapshot
  installClient: typeof installClient
  captureClientConfigMutation: typeof captureClientConfigMutation
  restoreClientConfig: typeof restoreClientConfig
  verifyMcpEndpoint: typeof verifyMcpEndpoint
  signInClient: typeof signInClient
  connectClientOnce: typeof connectClientOnce
  setUpSkills: typeof setUpSkills
  setUpCatalogSkills: typeof setUpCatalogSkills
  offerAgentRules: typeof offerAgentRules
  noteAgentRulesAdded: typeof noteAgentRulesAdded
}

const DEFAULT_CONNECTOR_DEPENDENCIES: ConnectorDependencies = {
  postJson,
  sleep: (delayMs) =>
    new Promise((resolve) => {
      setTimeout(resolve, delayMs)
    }),
  hostname,
  detectClient,
  preflightClient,
  validateClientConfigSnapshot,
  installClient,
  captureClientConfigMutation,
  restoreClientConfig,
  verifyMcpEndpoint,
  signInClient,
  connectClientOnce,
  setUpSkills,
  setUpCatalogSkills,
  offerAgentRules,
  noteAgentRulesAdded,
}

/** Commit verified rotation with retries. */
async function completePairing(
  origin: string,
  code: string,
  token: string,
  dependencies: ConnectorDependencies
): Promise<CompletionResult> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await dependencies.postJson(
        `${origin}/api/pairing/complete`,
        { code },
        token
      )
      if (response.status === 200) return "completed"
    } catch {
      // A dropped response is ambiguous: the idempotent endpoint is safe to retry.
    }
    if (attempt < 4) {
      await dependencies.sleep(250 * 2 ** attempt)
    }
  }
  return "failed"
}

/** Progress reports are best-effort: never fail the install over one. */
async function reportProgress(
  origin: string,
  code: string,
  event: string,
  detail: string | undefined,
  dependencies: ConnectorDependencies
): Promise<void> {
  try {
    await dependencies.postJson(`${origin}/api/pairing/progress`, {
      code,
      event,
      ...(detail ? { detail } : {}),
    })
  } catch {
    // The Settings status view just misses this step; the install proceeds.
  }
}

/**
 * Confirm terminal failures that revoke a now-unreferenced bearer. These
 * events are idempotent on the host, so a lost success response is safe to
 * retry instead of leaving an active token behind after local rollback.
 */
async function commitFailureProgress(
  origin: string,
  code: string,
  event: "rolled_back" | "failed_no_config",
  detail: string | undefined,
  dependencies: ConnectorDependencies
): Promise<boolean> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const response = await dependencies.postJson(
        `${origin}/api/pairing/progress`,
        {
          code,
          event,
          ...(detail ? { detail } : {}),
        }
      )
      if (response.status === 200) return true
    } catch {
      // The host may have committed before the response was lost; retry.
    }
    if (attempt < 4) {
      await dependencies.sleep(250 * 2 ** attempt)
    }
  }
  return false
}

function runPreflight(
  clients: ConnectorInstallableMcpClientId[],
  replace: boolean,
  io: ConnectorIo,
  dependencies: ConnectorDependencies,
  target?: { endpoint: string; name?: string; tokenPending?: boolean }
): Map<ConnectorInstallableMcpClientId, PreflightOutcome> | null {
  const outcomes = clients.map((id) =>
    dependencies.preflightClient(id, { replace, ...(target ? { target } : {}) })
  )
  const failed = outcomes.filter((outcome) => !outcome.ok)
  for (const outcome of failed) {
    io.error(
      `  ${MCP_CLIENTS[outcome.id].label}: BLOCKED: ${outcome.message ?? "preflight failed"}`
    )
  }
  if (failed.length > 0) return null
  return new Map(outcomes.map((outcome) => [outcome.id, outcome]))
}

function rollbackConfigs(
  snapshots: ClientConfigSnapshot[],
  dependencies: ConnectorDependencies
): {
  ok: boolean
  detail: string
} {
  const restored = [...snapshots]
    .reverse()
    .map(dependencies.restoreClientConfig)
  return {
    ok: restored.every((outcome) => outcome.ok),
    detail: restored
      .map(
        (outcome) =>
          `${outcome.id}: ${outcome.ok ? "restored" : `restore failed (${outcome.message ?? "?"})`}`
      )
      .join("; "),
  }
}

function configureClients(
  clients: ConnectorInstallableMcpClientId[],
  preflight: Map<ConnectorInstallableMcpClientId, PreflightOutcome>,
  target: { endpoint: string; token?: string; name?: string },
  replace: boolean,
  io: ConnectorIo,
  dependencies: ConnectorDependencies
): {
  outcomes: InstallOutcome[]
  attemptedSnapshots: ClientConfigSnapshot[]
} {
  const outcomes: InstallOutcome[] = []
  const attemptedSnapshots: ClientConfigSnapshot[] = []
  for (const id of clients) {
    const checked = preflight.get(id)!
    if (checked.unchanged) {
      outcomes.push({
        id,
        ok: true,
        configPath: checked.configPath,
        ...(checked.entry ? { entry: checked.entry } : {}),
      })
      io.log(
        `  ${MCP_CLIENTS[id].label}: already set up${asEntry(checked.entry)}${checked.configPath ? ` (${checked.configPath})` : ""}`
      )
      continue
    }
    const stillCurrent = dependencies.validateClientConfigSnapshot(
      checked.snapshot!
    )
    if (!stillCurrent.ok) {
      outcomes.push({
        id,
        ok: false,
        configPath: checked.configPath,
        message: stillCurrent.message ?? "Config changed after preflight.",
      })
      io.error(
        `  ${MCP_CLIENTS[id].label}: FAILED: ${stillCurrent.message ?? "config changed after preflight"}`
      )
      break
    }
    attemptedSnapshots.push(checked.snapshot!)
    let outcome = dependencies.installClient(id, target, {
      ...(checked.entry ? { entry: checked.entry } : {}),
      ...(checked.keepEntry ? { keepEntry: true } : {}),
    })
    const captured = dependencies.captureClientConfigMutation(checked.snapshot!)
    if (!captured.ok) {
      outcome = {
        id,
        ok: false,
        configPath: checked.configPath,
        message:
          `Could not secure rollback after the config write: ` +
          (captured.message ?? "unknown error"),
      }
    }
    outcomes.push(outcome)
    const label = MCP_CLIENTS[outcome.id].label
    if (outcome.ok) {
      io.log(
        `  ${label}: configured${asEntry(outcome.entry)}${outcome.configPath ? ` (${outcome.configPath})` : ""}`
      )
    } else {
      io.error(`  ${label}: FAILED: ${outcome.message ?? "unknown error"}`)
      break
    }
  }
  return { outcomes, attemptedSnapshots }
}

/** Names the entry when it isn't the first Worktable's, so the person knows which it is. */
function asEntry(entry: string | undefined): string {
  return entry && entry !== DEFAULT_ENTRY ? ` as ${entry}` : ""
}

/**
 * Give one connected client Worktable's skills: a plugin, the skills address
 * `skillsOrigin` serves, or a copy. Never throws: the connection is already
 * written, and nothing here may undo it.
 */
async function addSkills(
  client: ConnectorInstallableMcpClientId,
  skillsOrigin: string,
  configPath: string | null | undefined,
  dependencies: ConnectorDependencies
): Promise<{ lines: string[]; restartHint?: string } | null> {
  const setUp = isSkillPluginClient(client)
    ? dependencies.setUpSkills(client, {}, skillsOrigin)
    : isSkillCatalogClient(client) && configPath
      ? dependencies.setUpCatalogSkills(client, {
          origin: skillsOrigin,
          configPath,
        })
      : null
  if (!setUp) return null
  return setUp.catch((error: unknown) => ({
    lines: [`  Couldn't add Worktable's skills: ${(error as Error).message}`],
  }))
}

async function runOAuthConnector(
  args: ConnectorArgs,
  io: ConnectorIo,
  dependencies: ConnectorDependencies
): Promise<number> {
  io.log(`Configuring Worktable Cloud at ${args.origin} ...`)
  const detected = CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.filter((id) =>
    dependencies.detectClient(id)
  )
  const clients = args.client ? [args.client] : detected
  if (clients.length === 0) {
    io.error(
      "No supported MCP clients detected on this machine. " +
        `Rerun with --client <${CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.join("|")}>.`
    )
    io.error("No configs were changed.")
    return 1
  }
  const selected = args.all ? detected : clients
  const endpoint = args.mcpUrl ?? `${args.origin}/api/mcp`
  // An agent's own address on Cloud: Worktable shows the agent with the
  // computer it was set up on, which its requests name in a header.
  const machine = /\/i\/[^/]+$/.test(new URL(endpoint).pathname)
    ? machineName(dependencies.hostname())
    : null
  const target = {
    endpoint,
    ...(args.name ? { name: args.name } : {}),
    ...(machine ? { machine } : {}),
  }
  const preflight = runPreflight(
    selected,
    args.replace,
    io,
    dependencies,
    target
  )
  if (!preflight) {
    io.error("No configs were changed.")
    return 1
  }
  const configured = configureClients(
    selected,
    preflight,
    target,
    args.replace,
    io,
    dependencies
  )
  const failed = configured.outcomes.find((outcome) => !outcome.ok)
  if (failed) {
    const rollback = rollbackConfigs(
      configured.attemptedSnapshots,
      dependencies
    )
    if (rollback.ok) {
      io.error(
        configured.attemptedSnapshots.length > 0
          ? "All attempted config changes were rolled back."
          : "No configs were changed."
      )
    } else {
      io.error(`Rollback was incomplete: ${rollback.detail}`)
    }
    return 1
  }
  // One agent gets its skills before signing in, so the sign-in's next step
  // is the last thing shown. Cloud answers only signed-in requests, so the
  // skills come from the public address that serves the same ones.
  const skills =
    args.client && !args.all
      ? await addSkills(
          args.client,
          PUBLIC_SKILLS_ORIGIN,
          configured.outcomes[0]?.configPath,
          dependencies
        )
      : null
  for (const line of skills?.lines ?? []) io.log(line)
  // Cloud's agents sign in on their own, so this command holds no key to
  // tell the Worktable with; the connect step in the web app does.
  await dependencies.offerAgentRules(
    configured.outcomes.map((outcome) => outcome.id),
    { ...(args.rules !== undefined ? { choice: args.rules } : {}), log: io.log }
  )
  const restartHint = (outcome: InstallOutcome) =>
    skills?.restartHint ?? outcome.restartHint
  // The client holds no token yet. Each signs in with its own OAuth flow,
  // started here so the browser opens while the person is still watching.
  // Sign-ins run one after another, each waiting for its browser approval.
  // Ctrl+C stops the rest; each still gets the step that finishes it.
  let status = 0
  let cancelled = false
  const pending: string[] = []
  for (const outcome of configured.outcomes) {
    const label = MCP_CLIENTS[outcome.id].label
    const result = cancelled
      ? "cancelled"
      : await dependencies.signInClient(
          outcome.id,
          () => {
          io.log("")
          io.log(
            `Signing ${label} in to Worktable. In your browser, choose Allow access.`
          )
          io.log(
            `The page warns about an app on this computer: that is ${label}, waiting here for you.`
          )
          },
          outcome.entry
        )
    if (result === "cancelled") cancelled = true
    if (result === "signed-in") {
      if (await dependencies.connectClientOnce(outcome.id, outcome.entry)) {
        io.log(`${label} is connected to Worktable.`)
      } else {
        io.log(`${label} is signed in. Open it to finish connecting.`)
      }
      const hint = restartHint(outcome)
      if (hint) io.log(`  Note: ${hint}`)
      continue
    }
    if (result === "failed" || result === "cancelled") status = 1
    pending.push(`  ${label}: ${signInInstruction(outcome.id, outcome.entry)}`)
    const hint = restartHint(outcome)
    if (hint) pending.push(`    Note: ${hint}`)
  }
  if (pending.length > 0) {
    io.log("")
    io.log(
      status === 0
        ? "Worktable is set up. To finish, sign in:"
        : "Signing in didn't finish. Worktable is set up; to sign in:"
    )
    for (const line of pending) io.log(line)
  }
  return status
}

export async function runConnector(
  argv: string[],
  io: ConnectorIo = { log: console.log, error: console.error },
  overrides: Partial<ConnectorDependencies> = {}
): Promise<number> {
  const dependencies = { ...DEFAULT_CONNECTOR_DEPENDENCIES, ...overrides }
  let args: ConnectorArgs
  try {
    args = parseConnectorArgs(argv)
  } catch (err) {
    io.error((err as Error).message)
    return 2
  }

  if (args.oauth) {
    return runOAuthConnector(args, io, dependencies)
  }

  const { origin } = args
  const code = args.code!
  io.log(`Connecting this machine to Worktable at ${origin} ...`)

  // Detect and preflight BEFORE redeeming: the pairing code is single-use,
  // while checking config shape, conflicts, and filesystem viability is free.
  const detected = CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.filter((id) =>
    dependencies.detectClient(id)
  )
  const singleDetected = detected.length === 1 ? detected[0] : undefined
  // Resolve the server-selected target without consuming the single-use code
  // so preflight remains both precise and non-mutating.
  let selectedClient = args.client
  // Where the code connects, and the Worktable's name, so preflight settles
  // each client's entry before the code is used. Older Worktables say neither.
  let pairingTarget:
    | { endpoint: string; name?: string; tokenPending: true }
    | undefined
  {
    const target = await dependencies
      .postJson(`${origin}/api/pairing/target`, {
        code,
      })
      .catch((err) => {
        io.error(`Could not reach ${origin}: ${(err as Error).message}`)
        return null
      })
    if (!target) return 1
    if (target.status !== 200) {
      const message =
        typeof target.json["error"] === "string"
          ? (target.json["error"] as string)
          : `pairing target lookup failed (HTTP ${target.status})`
      io.error(message)
      return 1
    }
    const mcpUrl = target.json["mcpUrl"]
    const name = target.json["name"]
    if (typeof mcpUrl === "string" && mcpUrl) {
      pairingTarget = {
        endpoint: mcpUrl,
        ...(typeof name === "string" && name ? { name } : {}),
        // The code redeems a key after preflight, so a tokenless entry at
        // this address still has to be rewritten with it.
        tokenPending: true,
      }
    }
    if (!selectedClient && !args.all) {
      const value = target.json["client"]
      if (
        value !== null &&
        (typeof value !== "string" ||
          !CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.includes(
            value as ConnectorInstallableMcpClientId
          ))
      ) {
        io.error("The Worktable server returned an unsupported pairing client.")
        return 1
      }
      selectedClient = value as ConnectorInstallableMcpClientId | null
    }
  }
  const initialClients = selectedClient ? [selectedClient] : detected
  if (initialClients.length === 0) {
    io.error(
      "No supported MCP clients detected on this machine. " +
        `Rerun this same command with --client <${CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS.join("|")}>.`
    )
    io.error("No configs were changed and the pairing code was not used.")
    return 1
  }
  let preflight = runPreflight(
    initialClients,
    args.replace,
    io,
    dependencies,
    pairingTarget
  )
  if (!preflight) {
    io.error("No configs were changed and the pairing code was not used.")
    return 1
  }

  // 1. Redeem only after local mutation preflight passes.
  const redeem = await dependencies
    .postJson(`${origin}/api/pairing/redeem`, {
      code,
      hostname: dependencies.hostname().split(".")[0],
      ...(args.client ? { client: args.client } : {}),
      ...(!args.client && singleDetected
        ? { detectedClient: singleDetected }
        : {}),
      ...(args.all ? { all: true } : {}),
    })
    .catch((err) => {
      io.error(`Could not reach ${origin}: ${(err as Error).message}`)
      return null
    })
  if (!redeem) return 1
  if (redeem.status !== 200) {
    const message =
      typeof redeem.json["error"] === "string"
        ? (redeem.json["error"] as string)
        : `redeem failed (HTTP ${redeem.status})`
    io.error(message)
    return 1
  }
  const session = redeem.json as unknown as RedeemResponse

  // 2. Configure the explicit or server-selected client, or all detected
  // clients when the pairing target is automatic.
  const explicit = args.client ?? session.client
  const clients = explicit && !args.all ? [explicit] : detected
  if (clients.length === 0) {
    const revoked = await commitFailureProgress(
      origin,
      code,
      "failed_no_config",
      "no supported clients detected",
      dependencies
    )
    io.error("No supported MCP clients were available to configure.")
    io.error(
      "No configs were changed. Generate a new command with --client to retry."
    )
    if (!revoked) {
      io.error(
        "Worktable could not confirm revocation of the unused pairing credential."
      )
    }
    return 1
  }
  const missingPreflight = clients.filter((id) => !preflight!.has(id))
  if (missingPreflight.length > 0) {
    const additionalPreflight = runPreflight(
      missingPreflight,
      args.replace,
      io,
      dependencies,
      pairingTarget
    )
    if (!additionalPreflight) {
      const revoked = await commitFailureProgress(
        origin,
        code,
        "failed_no_config",
        "selected client failed preflight",
        dependencies
      )
      io.error("No configs were changed. Generate a new command to retry.")
      if (!revoked) {
        io.error(
          "Worktable could not confirm revocation of the unused pairing credential."
        )
      }
      return 1
    }
    preflight = new Map([...preflight, ...additionalPreflight])
  }

  // 3. Write sequentially. A failed client stops the transaction; every
  // attempted config (including the failing one) is restored from its snapshot.
  const configured = configureClients(
    clients,
    preflight,
    {
      endpoint: session.mcpUrl,
      token: session.token,
      ...(pairingTarget?.name ? { name: pairingTarget.name } : {}),
    },
    args.replace,
    io,
    dependencies
  )
  const { outcomes, attemptedSnapshots } = configured
  const outcomeDetail = outcomes
    .map(
      (o) =>
        `${o.id}: ${o.ok ? (o.configPath ?? "via CLI") : `failed (${o.message ?? "?"})`}`
    )
    .join("; ")
  const failed = outcomes.find((outcome) => !outcome.ok)
  if (failed) {
    const rollback =
      attemptedSnapshots.length > 0
        ? rollbackConfigs(attemptedSnapshots, dependencies)
        : { ok: true, detail: "no config writes attempted" }
    const terminalEvent =
      attemptedSnapshots.length > 0 ? "rolled_back" : "failed_no_config"
    let revocationConfirmed = false
    if (rollback.ok) {
      revocationConfirmed = await commitFailureProgress(
        origin,
        code,
        terminalEvent,
        `${outcomeDetail}; ${rollback.detail}`,
        dependencies
      )
    } else {
      await reportProgress(
        origin,
        code,
        "failed",
        `${outcomeDetail}; ${rollback.detail}`,
        dependencies
      )
    }
    if (rollback.ok) {
      io.error(
        attemptedSnapshots.length > 0
          ? "All attempted config changes were rolled back."
          : "No configs were changed. Generate a new command to retry."
      )
      if (!revocationConfirmed) {
        io.error(
          "Worktable could not confirm revocation of the unused pairing credential."
        )
      }
    } else {
      io.error(`Rollback was incomplete: ${rollback.detail}`)
      io.error(
        "A client config may still contain the new connection credential."
      )
    }
    return 1
  }
  const written = outcomes
  await reportProgress(
    origin,
    code,
    "config_written",
    outcomeDetail,
    dependencies
  )

  // 4. Verify the real MCP path with the minted bearer.
  await reportProgress(origin, code, "verifying", undefined, dependencies)
  const verify = await dependencies.verifyMcpEndpoint(
    session.mcpUrl,
    session.token
  )
  if (!verify.ok) {
    const rollback = rollbackConfigs(attemptedSnapshots, dependencies)
    let revocationConfirmed = false
    if (rollback.ok) {
      revocationConfirmed = await commitFailureProgress(
        origin,
        code,
        "rolled_back",
        `${verify.message ?? "verification failed"}; ${rollback.detail}`,
        dependencies
      )
    } else {
      await reportProgress(
        origin,
        code,
        "failed",
        `${verify.message ?? "verification failed"}; ${rollback.detail}`,
        dependencies
      )
    }
    io.error(`Verification failed: ${verify.message ?? "unknown error"}`)
    if (rollback.ok) {
      io.error(
        "The original client configs were restored. Generate a new command to retry."
      )
      if (!revocationConfirmed) {
        io.error(
          "Worktable could not confirm revocation of the unused pairing credential."
        )
      }
    } else {
      io.error(`Rollback was incomplete: ${rollback.detail}`)
      io.error(
        "A client config may still contain the new connection credential."
      )
    }
    return 1
  }

  const completion = await completePairing(
    origin,
    code,
    session.token,
    dependencies
  )
  if (completion === "failed") {
    io.error(
      "MCP verified, but Worktable could not confirm the completed connection after retries."
    )
    io.error(
      "The new client config is active. Check the host connection before creating another pairing."
    )
    return 1
  }

  io.log("")
  io.log(
    `Connected to ${pairingTarget?.name ? `the Worktable "${pairingTarget.name}"` : `workspace "${session.workspaceName}"`}. MCP verified (${verify.toolCount} tools).`
  )
  // The command for one coding agent brings its skills too. That step comes
  // last, so nothing about it can undo the connection.
  const single = explicit && !args.all ? explicit : null
  const skills = single
    ? await addSkills(
        single,
        origin,
        written.find((outcome) => outcome.id === single)?.configPath,
        dependencies
      )
    : null
  for (const line of skills?.lines ?? []) io.log(line)
  const withRules = await dependencies.offerAgentRules(
    written.map((outcome) => outcome.id),
    { ...(args.rules !== undefined ? { choice: args.rules } : {}), log: io.log }
  )
  // The agent's new key tells the Worktable, for its Getting Started.
  if (withRules.length > 0)
    await dependencies.noteAgentRulesAdded(origin, session.token)
  for (const outcome of written) {
    const hint = skills?.restartHint ?? outcome.restartHint
    if (hint) io.log(`  Note: ${hint}`)
  }
  return 0
}
