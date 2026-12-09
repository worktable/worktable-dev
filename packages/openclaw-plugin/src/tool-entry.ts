// With agent previews on, the agent gets one Worktable tool set: the
// `worktable` entry in OpenClaw's `mcp.servers` runs the plugin's router
// (dist/router.js), which reaches every Worktable this OpenClaw is connected
// to, each with its own account's token. With previews off, each Worktable
// keeps its own entry, as before.
//
// Which Worktables have previews on is learned at each account's start, from
// that Worktable's own state: agent previews name the Worktable there. What
// was learned rides in the entry, so a Worktable that can't be reached at one
// start keeps its place.

import { existsSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { OpenClawConfig } from "openclaw/plugin-sdk/channel-core"
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation"
import {
  accountSection,
  channelSection,
  DEFAULT_ACCOUNT_ID,
  DEFAULT_MCP_SERVER,
  listAccountIds,
  mcpServerName,
} from "./accounts.js"
import type { ConnectorLogger } from "./connector.js"
import { isSameEntry, worktableMcpServer } from "./pairing.js"
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths"
import {
  encodeRoutes,
  parseRoutes,
  ROUTES_VARIABLE,
  STATE_VARIABLE,
  type RoutedWorktable,
  type Routes,
} from "./router-host.js"
import { getPluginRoot } from "./runtime.js"
import type { WorktableLabel } from "./types.js"
import { worktableMcpEndpoint } from "./worktable-client.js"

type Servers = Record<string, unknown>

/** How OpenClaw starts the router. */
export interface RouterCommand {
  command: string
  args: string[]
  /** Where the router keeps what it learns between starts. */
  stateDir?: string
}

/**
 * The router in the installed plugin, run with the Gateway's own Node. The
 * module itself may run from a copy the Gateway removes when it stops.
 */
export function routerCommand(): RouterCommand {
  const root = getPluginRoot()
  const installed = root ? join(root, "dist", "router.js") : undefined
  const script =
    installed && existsSync(installed) ? installed : fileURLToPath(new URL("./router.js", import.meta.url))
  return { command: process.execPath, args: [script], stateDir: join(resolveStateDir(), "plugins", "worktable") }
}

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** Whether a tools entry is the plugin's router. */
export function isRouterEntry(entry: unknown): boolean {
  return isTable(entry) && isTable(entry.env) && typeof entry.env[ROUTES_VARIABLE] === "string"
}

function routesOf(entry: unknown): Routes | null {
  if (!isRouterEntry(entry)) return null
  return parseRoutes((entry as { env: Record<string, string> }).env[ROUTES_VARIABLE])
}

function disabled(entry: unknown): boolean {
  return isTable(entry) && entry.enabled === false
}

function ownEntry(account: { server: string; token: string }): Record<string, unknown> {
  return worktableMcpServer(worktableMcpEndpoint(account.server).href, account.token)
}

export interface ConnectedAccount {
  accountId: string
  server: string
  token: string
}

/**
 * The Default, by the plugin's own choice: the first Worktable connected,
 * which is the `default` account. Without one, the agent's only Worktable;
 * with several and none of them first, there is none and the agent asks.
 */
export function defaultAccount(accounts: readonly ConnectedAccount[]): string | undefined {
  if (accounts.some((account) => account.accountId === DEFAULT_ACCOUNT_ID)) return DEFAULT_ACCOUNT_ID
  return accounts.length === 1 ? accounts[0]!.accountId : undefined
}

/**
 * `mcp.servers` as the plugin wants it, or null when nothing changes.
 *
 * `labels` holds what account starts learned: a Worktable's handle and name
 * with agent previews on, null with them off. An account not in it is
 * unknown, and keeps what the entry last said about it.
 */
export function plannedServers(input: {
  servers: Servers | undefined
  accounts: readonly ConnectedAccount[]
  labels: ReadonlyMap<string, WorktableLabel | null>
  command: RouterCommand
}): Servers | null {
  const servers: Servers = { ...input.servers }
  const current = servers[DEFAULT_MCP_SERVER]
  const stored = new Map((routesOf(current)?.worktables ?? []).map((worktable) => [worktable.account, worktable]))
  const label = (accountId: string): WorktableLabel | null | undefined =>
    input.labels.has(accountId) ? input.labels.get(accountId) : stored.get(accountId)
  const first = defaultAccount(input.accounts)
  const previews = first
    ? label(first)
    : input.accounts.length > 0 && input.accounts.every((account) => label(account.accountId))
      ? true
      : input.accounts.some((account) => label(account.accountId) === null)
        ? null
        : undefined
  // Not known yet: leave everything as it is until it is.
  if (previews === undefined) return null
  // The person turned the first Worktable's own tools off, or removed them:
  // the others keep their own entries rather than joining a router that is
  // off, and a removed entry stays removed.
  const firstRemoved = current === undefined && input.accounts.some((account) => account.accountId === DEFAULT_ACCOUNT_ID)
  if (previews && !isRouterEntry(current) && (disabled(current) || firstRemoved)) return null

  if (previews) {
    // Each Worktable says its own handle. Two that say the same one can't
    // both be routed by it: the Default keeps it, and any other claiming it
    // keeps its own entry, so no Worktable can take another's calls.
    const claims = new Map<string, string[]>()
    for (const account of input.accounts) {
      const known = label(account.accountId)
      if (known) claims.set(known.handle, [...(claims.get(known.handle) ?? []), account.accountId])
    }
    const contested = (accountId: string, handle: string) => {
      const claimants = claims.get(handle) ?? []
      return claimants.length > 1 && !(accountId === first && claimants.includes(first))
    }
    const routed: RoutedWorktable[] = []
    for (const account of input.accounts) {
      const known = label(account.accountId)
      const name = mcpServerName(account.accountId)
      // Before previews or not known yet: it keeps its own entry, and gets
      // back one the router took. One the person turned off stays off and
      // out of the router, and one they removed stays removed.
      const optedOut =
        name !== DEFAULT_MCP_SERVER &&
        (disabled(servers[name]) || (servers[name] === undefined && !stored.has(account.accountId)))
      if (!known || optedOut || contested(account.accountId, known.handle)) {
        if (name !== DEFAULT_MCP_SERVER && stored.has(account.accountId) && servers[name] === undefined)
          servers[name] = ownEntry(account)
        continue
      }
      routed.push({ account: account.accountId, handle: known.handle, name: known.name, server: account.server, token: account.token })
    }
    const defaultHandle = first ? (routed.find((worktable) => worktable.account === first)?.handle ?? null) : null
    servers[DEFAULT_MCP_SERVER] = {
      ...(disabled(current) ? { enabled: false } : {}),
      command: input.command.command,
      args: input.command.args,
      env: {
        [ROUTES_VARIABLE]: encodeRoutes({ default: defaultHandle, worktables: routed }),
        ...(input.command.stateDir ? { [STATE_VARIABLE]: input.command.stateDir } : {}),
      },
    }
    // The router reaches these now; their own entries would be a second
    // copy of every tool.
    for (const worktable of routed) {
      const name = mcpServerName(worktable.account)
      if (name !== DEFAULT_MCP_SERVER && isSameEntry(servers[name], ownEntry(worktable))) delete servers[name]
    }
  } else {
    if (!isRouterEntry(current)) return null
    // Previews off: each Worktable gets its own entry back.
    const byId = new Map(input.accounts.map((account) => [account.accountId, account]))
    const firstAccount = byId.get(DEFAULT_ACCOUNT_ID)
    if (firstAccount)
      servers[DEFAULT_MCP_SERVER] = { ...ownEntry(firstAccount), ...(disabled(current) ? { enabled: false } : {}) }
    else delete servers[DEFAULT_MCP_SERVER]
    for (const accountId of stored.keys()) {
      const account = byId.get(accountId)
      const name = mcpServerName(accountId)
      if (account && name !== DEFAULT_MCP_SERVER && servers[name] === undefined) servers[name] = ownEntry(account)
    }
  }
  return canonical(servers) === canonical(input.servers ?? {}) ? null : servers
}

/** A value as text that ignores key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    isTable(inner) ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : inner
  )
}

/**
 * The router's Worktables given back their own entries, as when previews go
 * off: for a change that replaces the router entry, such as connecting the
 * first Worktable again, so the others keep their tools until the next start
 * joins them again.
 */
export function withAbsorbedEntries(servers: Servers, accounts: readonly ConnectedAccount[]): Servers {
  const stored = routesOf(servers[DEFAULT_MCP_SERVER])
  if (!stored) return servers
  const next = { ...servers }
  for (const { account: accountId } of stored.worktables) {
    const account = accounts.find((candidate) => candidate.accountId === accountId)
    const name = mcpServerName(accountId)
    if (account && name !== DEFAULT_MCP_SERVER && next[name] === undefined) next[name] = ownEntry(account)
  }
  return next
}

/** Every enabled account with an address and a token, as a draft of the config has them. */
export function connectedAccounts(cfg: { channels?: unknown }): ConnectedAccount[] {
  const section = channelSection(cfg)
  return listAccountIds(section).flatMap((accountId) => {
    const { enabled, server, token } = accountSection(section, accountId)
    return enabled !== false && typeof server === "string" && typeof token === "string" && token
      ? [{ accountId, server, token }]
      : []
  })
}

/** The routes the file held after this Gateway last checked them. */
let written: Routes | null | undefined

/**
 * The Worktable's handle while the one `worktable` entry reaches this
 * account, for pointers that must name it; undefined otherwise.
 */
export function routedHandle(cfg: OpenClawConfig, accountId: string): string | undefined {
  const routes =
    written !== undefined
      ? written
      : routesOf((cfg.mcp as { servers?: Servers } | undefined)?.servers?.[DEFAULT_MCP_SERVER])
  return routes?.worktables.find((worktable) => worktable.account === accountId)?.handle
}

/** What account starts learned, for the whole Gateway. */
const learned = new Map<string, WorktableLabel | null>()

/** Account starts write one at a time. */
let writing: Promise<unknown> = Promise.resolve()

/**
 * Record what an account's start learned about its Worktable, and bring the
 * tools entries in line. One line in the Gateway log when the agent's tools
 * change shape. True when the routes skill pointers name changed, whether
 * this start changed the file or found it changed, as connecting again does.
 */
export async function keepToolEntries(options: {
  accountId: string
  /** Undefined when the Worktable couldn't be asked. */
  label: WorktableLabel | null | undefined
  log?: ConnectorLogger
  command?: RouterCommand
}): Promise<boolean> {
  if (options.label !== undefined) learned.set(options.accountId, options.label)
  const command = options.command ?? routerCommand()
  const log = (line: string) => (options.log?.info ?? options.log?.warn)?.(line)
  const pass = writing.then(async () => {
    let change: "joined" | "separate" | "updated" | undefined
    let routes: Routes | null = null
    await mutateConfigFile({
      mutate: (draft) => {
        const mcp = (draft.mcp ?? {}) as { servers?: Servers }
        // The accounts as the file has them now: another may have connected,
        // or connected again with a new token, since this start began.
        const next = plannedServers({ servers: mcp.servers, accounts: connectedAccounts(draft), labels: learned, command })
        routes = routesOf((next ?? mcp.servers)?.[DEFAULT_MCP_SERVER])
        if (!next) return
        const before = isRouterEntry(mcp.servers?.[DEFAULT_MCP_SERVER])
        const after = isRouterEntry(next[DEFAULT_MCP_SERVER])
        change = after && !before ? "joined" : before && !after ? "separate" : "updated"
        mcp.servers = next
        draft.mcp = mcp as typeof draft.mcp
      },
    })
    // What the file holds once written, whether or not this start changed it.
    const moved = canonical(routes) !== canonical(written ?? null)
    written = routes
    if (change === "joined")
      log("Worktable: agent previews are on, so the agent's Worktable tools now reach every connected Worktable through one entry, worktable.")
    else if (change === "separate")
      log("Worktable: agent previews are off, so each Worktable has its own tools entry again.")
    return change !== undefined || moved
  })
  writing = pass.catch(() => undefined)
  return pass
}

/** For tests: forget what account starts learned. */
export function forgetLearnedWorktables(): void {
  learned.clear()
  written = undefined
}
