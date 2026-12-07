import { join } from "node:path"
import type { OpenClawConfig } from "openclaw/plugin-sdk/channel-core"
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation"
import {
  CodexConfigError,
  keepCodexHome,
  type CodexHome,
  type CodexHomeChange,
  type OwnConnection,
} from "./codex-home.js"
import type { ConnectorLogger } from "./connector.js"
import { isSameEntry, worktableMcpServer } from "./pairing.js"
import { isRouterEntry } from "./tool-entry.js"
import { worktableMcpEndpoint } from "./worktable-client.js"

/** Who a credential posts as, or the status Worktable refused it with. */
export type WhoAmI = { id: string; name: string } | { status: number }

/**
 * Ask Worktable who a credential posts as. Null when Worktable couldn't be
 * reached. A Worktable before 0.1.53 answers 404.
 */
export async function whoAmI(server: string, token: string): Promise<WhoAmI | null> {
  try {
    const response = await fetch(
      `${server.replace(/\/+$/, "")}/api/threads/participants/self`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      }
    )
    if (!response.ok) return { status: response.status }
    const self = (await response.json()) as { id?: unknown; name?: unknown }
    return typeof self.id === "string" && typeof self.name === "string"
      ? { id: self.id, name: self.name }
      : { status: response.status }
  } catch {
    return null
  }
}

function bearer(entry: unknown): string | undefined {
  const value = (entry as { headers?: { Authorization?: unknown } } | undefined)
    ?.headers?.Authorization
  const match = typeof value === "string" ? /^Bearer\s+(\S+)$/i.exec(value) : null
  return match?.[1]
}

/** The same server address and token, whatever else the entry holds. */
function sameServer(a: unknown, b: unknown): boolean {
  return (
    (a as { url?: unknown } | undefined)?.url === (b as { url?: unknown } | undefined)?.url &&
    bearer(a) === bearer(b)
  )
}

/**
 * The Codex homes OpenClaw keeps for its agents. An agent sharing the
 * person's own Codex home (`homeScope: "user"`) is left alone: that home is
 * also their own Codex app and CLI, where Worktable's app is theirs to use.
 */
async function openClawCodexHomes(
  cfg: OpenClawConfig
): Promise<{ homes: CodexHome[]; codexEnabled: boolean }> {
  const codex = (cfg.plugins as { entries?: Record<string, unknown> } | undefined)
    ?.entries?.codex as
    | { enabled?: unknown; config?: { appServer?: { homeScope?: unknown } } }
    | undefined
  if (codex?.config?.appServer?.homeScope === "user") {
    return { homes: [], codexEnabled: false }
  }
  const { listAgentIds, resolveAgentDir } = await import(
    "openclaw/plugin-sdk/agent-runtime"
  )
  return {
    homes: listAgentIds(cfg).map((agentId) => ({
      agentId,
      dir: join(resolveAgentDir(cfg, agentId), "codex-home"),
    })),
    codexEnabled: codex?.enabled === true,
  }
}

function describeCodexChange(change: CodexHomeChange): string {
  const names = change.removedServers.map((name) => `"${name}"`).join(", ")
  const done = [
    ...(change.removedServers.length === 1
      ? [`removed another Worktable connection (${names})`]
      : change.removedServers.length > 1
        ? [`removed other Worktable connections (${names})`]
        : []),
    ...(change.turnedOffApp ? ["turned off the ChatGPT account's Worktable app"] : []),
  ]
  return `Worktable: ${done.join(" and ")} in agent "${change.agentId}"'s Codex settings, so its Worktable tools use this connection.`
}

/**
 * Codex homes are shared by every Worktable account, which start together;
 * their passes run one at a time.
 */
let codexHomesPass: Promise<unknown> = Promise.resolve()

/**
 * At an account's start, make sure the agent's Worktable tools act as the
 * member this connection belongs to, and fix what the plugin owns when they
 * don't: the Codex settings OpenClaw keeps for each agent, checked against
 * every Worktable this OpenClaw is connected to, and this account's server
 * in OpenClaw's own config (`worktable` for the first Worktable), checked
 * with Worktable using the token the tools use. Another account's server is
 * never touched. Each fix is one line in the Gateway log; nothing is posted
 * to Worktable.
 */
export async function keepToolsOnConnection(options: {
  cfg: OpenClawConfig
  account: OwnConnection & { mcpServer: string; participantName?: string }
  /** Every Worktable this OpenClaw is connected to, this one included. */
  connections: readonly OwnConnection[]
  log?: ConnectorLogger
  ask?: typeof whoAmI
  codexHomes?: (cfg: OpenClawConfig) => ReturnType<typeof openClawCodexHomes>
}): Promise<void> {
  const { cfg, account } = options
  const connection = { server: account.server, token: account.token }
  const connections = options.connections.some(
    (other) => other.server === connection.server && other.token === connection.token
  )
    ? options.connections
    : [...options.connections, connection]
  const log = (line: string) => (options.log?.warn ?? options.log?.info)?.(line)

  const pass = codexHomesPass.then(async () => {
    const { homes, codexEnabled } = await (options.codexHomes ?? openClawCodexHomes)(cfg)
    for (const home of homes) {
      try {
        const change = await keepCodexHome(home, connections, { create: codexEnabled })
        if (change) log(describeCodexChange(change))
      } catch (error) {
        if (error instanceof CodexConfigError) {
          log(`Worktable: ${error.message}.`)
          continue
        }
        log(
          `Worktable: couldn't check agent "${home.agentId}"'s Codex settings: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  })
  codexHomesPass = pass.catch(() => undefined)
  await pass

  const name = account.mcpServer
  const ownEntry = worktableMcpServer(
    worktableMcpEndpoint(connection.server).href,
    connection.token
  )
  const current = (cfg.mcp as { servers?: Record<string, unknown> } | undefined)
    ?.servers?.[name]
  // A server the person turned off gives the agent no tools.
  // The router (agent previews) holds each Worktable's own token itself.
  if (
    !current ||
    (current as { enabled?: unknown }).enabled === false ||
    isSameEntry(current, ownEntry) ||
    isRouterEntry(current)
  ) {
    return
  }

  const ask = options.ask ?? whoAmI
  const toolsToken = bearer(current)
  const sameWorktable =
    (current as { url?: unknown }).url === ownEntry.url && toolsToken !== undefined
  const [self, tools] = await Promise.all([
    ask(connection.server, connection.token),
    sameWorktable ? ask(connection.server, toolsToken!) : null,
  ])
  // Without an answer about this connection, there is nothing to compare
  // with until the next start. A Worktable too old to answer (404) can't
  // confirm the tools' token, so the plugin's own takes its place.
  if (!self || ("status" in self && self.status !== 404)) return
  if (sameWorktable && !tools) return
  if ("id" in self && tools && "id" in tools && tools.id === self.id) return

  let replaced = false
  await mutateConfigFile({
    mutate: (draft) => {
      const mcp = (draft.mcp ?? {}) as { servers?: Record<string, unknown> }
      if (!sameServer(mcp.servers?.[name], current)) return
      mcp.servers = { ...mcp.servers, [name]: ownEntry }
      draft.mcp = mcp as typeof draft.mcp
      replaced = true
    },
  })
  if (!replaced) return
  const ownName = "name" in self ? self.name : account.participantName
  const actedAs = tools && "name" in tools ? `as "${tools.name}"` : "through another connection"
  log(
    `Worktable: this agent's Worktable tools were acting ${actedAs}${ownName ? `, not as "${ownName}"` : ""}. OpenClaw's ${name} server now uses this connection; restart the Gateway if the tools don't update.`
  )
}
