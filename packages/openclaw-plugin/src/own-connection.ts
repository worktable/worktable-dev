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
 * At channel start, make sure the agent's Worktable tools act as the member
 * this connection belongs to, and fix what the plugin owns when they don't:
 * the Codex settings OpenClaw keeps for each agent, and the `worktable`
 * server in OpenClaw's own config, checked with Worktable using the token
 * the tools use. Each fix is one line in the Gateway log; nothing is posted
 * to Worktable.
 */
export async function keepToolsOnConnection(options: {
  cfg: OpenClawConfig
  connection: OwnConnection
  participantName?: string
  log?: ConnectorLogger
  ask?: typeof whoAmI
  codexHomes?: (cfg: OpenClawConfig) => ReturnType<typeof openClawCodexHomes>
}): Promise<void> {
  const { cfg, connection } = options
  const log = (line: string) => (options.log?.warn ?? options.log?.info)?.(line)

  const { homes, codexEnabled } = await (options.codexHomes ?? openClawCodexHomes)(cfg)
  for (const home of homes) {
    try {
      const change = await keepCodexHome(home, connection, { create: codexEnabled })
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

  const ownEntry = worktableMcpServer(
    worktableMcpEndpoint(connection.server).href,
    connection.token
  )
  const current = (cfg.mcp as { servers?: Record<string, unknown> } | undefined)
    ?.servers?.worktable
  // A server the person turned off gives the agent no tools.
  if (
    !current ||
    (current as { enabled?: unknown }).enabled === false ||
    isSameEntry(current, ownEntry)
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
      if (!sameServer(mcp.servers?.worktable, current)) return
      mcp.servers = { ...mcp.servers, worktable: ownEntry }
      draft.mcp = mcp as typeof draft.mcp
      replaced = true
    },
  })
  if (!replaced) return
  const ownName = "name" in self ? self.name : options.participantName
  const actedAs = tools && "name" in tools ? `as "${tools.name}"` : "through another connection"
  log(
    `Worktable: this agent's Worktable tools were acting ${actedAs}${ownName ? `, not as "${ownName}"` : ""}. OpenClaw's worktable server now uses this connection; restart the Gateway if the tools don't update.`
  )
}
