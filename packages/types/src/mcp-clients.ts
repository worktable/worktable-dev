// MCP client registry + connection-config snippet generators.
//
// Single source of truth for "how does agent X connect to Worktable" — the
// CLI's `worktable mcp` adapters and the web Settings "Connect an agent" card
// both render from here. Pure data/functions only: no fs, env, or platform
// access (client config-file *paths* are resolved by the CLI, which layers
// env overrides and homedir on top of the hints below).

/**
 * Least-privilege resource scopes for agent connection tokens. Deliberately
 * not "*": a leaked agent bearer can read/write content but cannot mint
 * tokens or drive owner-only operations. Shared by the CLI's managed-config
 * token, the web connect card, and pairing-minted remote agent tokens so the
 * three surfaces can never drift.
 */
export const DEFAULT_AGENT_TOKEN_SCOPES: readonly string[] = [
  "documents:read",
  "documents:write",
  "docs:*",
  "widgets:*",
  "records:*",
  "annotations:*",
  "threads:read",
  "threads:write",
  // Agents need workspace discovery (worktable_state and worktable_search).
  "search:read",
]

export const CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS = [
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "kilo",
  "vscode",
  "copilot",
  "antigravity",
  "devin",
  "junie",
  "zed",
  "cline",
  "warp",
  "pi",
  "droid",
  "amp",
  "kiro",
] as const

/**
 * How a client signs in to a Worktable on Cloud in the app itself: the
 * clients the connect command can't sign in from the terminal. The command
 * ends with this step, and Cloud's setup shows it beside the command.
 */
export const IN_APP_SIGN_IN = {
  cursor: "Open Cursor and sign in to worktable from its MCP settings.",
  vscode: "In VS Code, start worktable from the MCP servers list and sign in.",
  copilot: "In Copilot CLI, run /mcp and sign in to worktable.",
  antigravity: "In Antigravity, open MCP servers and sign in to worktable.",
  junie: "In Junie, run /mcp, choose worktable and Authorize.",
  zed: "In Zed, open the agent panel's MCP servers and sign in to worktable.",
  cline: "In Cline, open MCP Servers, choose worktable and Authorize.",
  warp: "In Warp, open MCP servers and start worktable to sign in.",
  // Amp signs in the first time a thread uses the server.
  amp: "Start a new Amp thread and sign in to worktable when Amp asks.",
  kiro: "In Kiro, open MCP servers and sign in to worktable.",
} as const satisfies Partial<Record<ConnectorInstallableMcpClientId, string>>

export type InAppSignInClientId = keyof typeof IN_APP_SIGN_IN

export function signsInInApp(
  id: ConnectorInstallableMcpClientId
): id is InAppSignInClientId {
  return Object.hasOwn(IN_APP_SIGN_IN, id)
}

export const MANUAL_MCP_CLIENT_IDS = ["goose"] as const
export const DESKTOP_EXTENSION_MCP_CLIENT_IDS = ["claude-desktop"] as const
export const MCP_SNIPPET_CLIENT_IDS = [
  ...CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS,
  ...MANUAL_MCP_CLIENT_IDS,
] as const

export const SUPPORTED_MCP_CLIENT_IDS = [
  ...CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS,
  ...MANUAL_MCP_CLIENT_IDS,
  ...DESKTOP_EXTENSION_MCP_CLIENT_IDS,
] as const

// Kept as an exported compatibility surface for callers that render a future
// roadmap. Every currently registered client now has a real supported path.
export const PLANNED_MCP_CLIENT_IDS = [] as const

export type ConnectorInstallableMcpClientId =
  (typeof CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS)[number]
export type ManualMcpClientId = (typeof MANUAL_MCP_CLIENT_IDS)[number]
export type DesktopExtensionMcpClientId =
  (typeof DESKTOP_EXTENSION_MCP_CLIENT_IDS)[number]
export type SupportedMcpClientId = (typeof SUPPORTED_MCP_CLIENT_IDS)[number]
export type PlannedMcpClientId = (typeof PLANNED_MCP_CLIENT_IDS)[number]
export type McpClientId = SupportedMcpClientId | PlannedMcpClientId
export type McpSnippetClientId = (typeof MCP_SNIPPET_CLIENT_IDS)[number]

export type McpClientMaturity = "supported" | "planned"
export type McpClientSetupKind = "connector" | "manual" | "desktop-extension"

export interface McpClientMeta {
  id: McpClientId
  label: string
  maturity: McpClientMaturity
  setupKind: McpClientSetupKind
  /** Where the snippet goes, for display ("~/.codex/config.toml"); null = a command, not a file. */
  configPathHint: string | null
}

export const SKILL_PROJECTION_TARGETS = {
  claude: {
    id: "claude",
    label: "Claude",
    physicalRoot: ".claude/skills",
  },
  agents: {
    id: "agents",
    label: "Other agents",
    physicalRoot: ".agents/skills",
  },
} as const

export type SkillProjectionTargetId = keyof typeof SKILL_PROJECTION_TARGETS

export const SKILL_PROJECTION_TARGET_IDS = Object.keys(
  SKILL_PROJECTION_TARGETS
) as SkillProjectionTargetId[]

export function isSkillProjectionTargetId(
  value: string
): value is SkillProjectionTargetId {
  return Object.hasOwn(SKILL_PROJECTION_TARGETS, value)
}

export const MCP_CLIENTS: Record<McpClientId, McpClientMeta> = {
  "claude-code": {
    id: "claude-code",
    label: "Claude Code",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: null,
  },
  codex: {
    id: "codex",
    label: "Codex CLI",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.codex/config.toml",
  },
  cursor: {
    id: "cursor",
    label: "Cursor",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.cursor/mcp.json",
  },
  opencode: {
    id: "opencode",
    label: "opencode",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.config/opencode/opencode.json",
  },
  kilo: {
    id: "kilo",
    label: "Kilo",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.config/kilo/kilo.jsonc",
  },
  vscode: {
    id: "vscode",
    label: "VS Code",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "mcp.json in the VS Code user profile",
  },
  copilot: {
    id: "copilot",
    label: "Copilot CLI",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.copilot/mcp-config.json",
  },
  antigravity: {
    id: "antigravity",
    label: "Antigravity",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.gemini/config/mcp_config.json",
  },
  devin: {
    id: "devin",
    label: "Devin",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.config/devin/mcp_config.json",
  },
  junie: {
    id: "junie",
    label: "Junie",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.junie/mcp/mcp.json",
  },
  zed: {
    id: "zed",
    label: "Zed",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.config/zed/settings.json",
  },
  cline: {
    id: "cline",
    label: "Cline",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.cline/data/settings/cline_mcp_settings.json",
  },
  warp: {
    id: "warp",
    label: "Warp",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.warp/.mcp.json",
  },
  pi: {
    id: "pi",
    label: "Pi",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.pi/agent/mcp.json",
  },
  droid: {
    id: "droid",
    label: "Factory Droid",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.factory/mcp.json",
  },
  amp: {
    id: "amp",
    label: "Amp",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.config/amp/settings.json",
  },
  kiro: {
    id: "kiro",
    label: "Kiro",
    maturity: "supported",
    setupKind: "connector",
    configPathHint: "~/.kiro/settings/mcp.json",
  },
  goose: {
    id: "goose",
    label: "Goose",
    maturity: "supported",
    setupKind: "manual",
    configPathHint: "Goose extensions settings",
  },
  "claude-desktop": {
    id: "claude-desktop",
    label: "Claude Desktop",
    maturity: "supported",
    setupKind: "desktop-extension",
    configPathHint: null,
  },
}

export interface McpSnippetInput {
  /** Connectable MCP endpoint URL, e.g. http://127.0.0.1:7480/mcp */
  endpoint: string
  /** Bearer token to embed. Omit on loopback installs. */
  token?: string
  /**
   * Whether the install is bound reachable (non-loopback). Keyed off the bind
   * config, NOT the endpoint hostname: a reachable install binds 0.0.0.0 but
   * stores a connectable 127.0.0.1 endpoint, so the URL always looks loopback.
   */
  reachable?: boolean
  /** The server's name in the client: `worktable`, or `worktable-<name>` beside another Worktable. */
  entry?: string
}

export interface McpClientSnippet {
  id: McpSnippetClientId
  label: string
  language: "shell" | "toml" | "json"
  body: string
  configPathHint: string | null
  /**
   * Set when a usable snippet can't be emitted (reachable install, no token in
   * hand) — the body then carries guidance rather than pasteable config.
   */
  needsToken?: boolean
}

function bearerHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` }
}

function jsonBody(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

/**
 * Clients whose server entry is a URL with optional headers: the key their
 * file lists servers under, and what each entry carries besides.
 */
export const SERVER_LISTS = {
  // Zed's settings.json, which Zed writes with comments.
  zed: { key: "context_servers", extra: {} },
  // Cline's shared file for Cline CLI and its editor extensions.
  cline: { key: "mcpServers", extra: { type: "streamableHttp" } },
  warp: { key: "mcpServers", extra: {} },
  pi: { key: "mcpServers", extra: {} },
  // What `droid mcp add --type http` writes.
  droid: { key: "mcpServers", extra: { type: "http" } },
  // Amp's settings.json keeps servers under one dotted key.
  amp: { key: "amp.mcpServers", extra: {} },
  // Kiro IDE and kiro-cli share this file.
  kiro: { key: "mcpServers", extra: {} },
} as const satisfies Partial<
  Record<McpSnippetClientId, { key: string; extra: Record<string, string> }>
>

/**
 * Render the connection config for one client. The CLI uses this renderer;
 * client contract tests verify the parsed configuration and shell arguments.
 */
export function mcpClientSnippet(
  id: McpSnippetClientId,
  input: McpSnippetInput
): McpClientSnippet {
  const meta = MCP_CLIENTS[id]
  const { endpoint, token, reachable } = input
  const name = input.entry ?? "worktable"
  const base = {
    id,
    label: meta.label,
    configPathHint: meta.configPathHint,
  }

  // Goose is print-only (no config file the CLI can inject a token into), so a
  // reachable endpoint gets guidance instead of a snippet that would 401. Other
  // clients still emit their tokenless snippet — the CLI wrapper explains the
  // omitted bearer and how to inject it (`worktable mcp setup <client>`), and
  // the web card renders with a placeholder token instead of this body.
  if (id === "goose" && reachable && !token) {
    return {
      ...base,
      language: "shell",
      body: "# This Worktable endpoint requires a bearer token.\n# Run `worktable mcp print-config goose --with-token` to mint one and embed it.",
      needsToken: true,
    }
  }

  switch (id) {
    case "claude-code":
      // URL right after the name, --header last (claude's --header is variadic
      // and would otherwise eat a trailing URL).
      return {
        ...base,
        language: "shell",
        body: `claude mcp add --transport http ${name} ${endpoint} --scope user${
          token ? ` --header "Authorization: Bearer ${token}"` : ""
        }`,
      }
    case "codex": {
      const header = token
        ? `http_headers = { Authorization = "Bearer ${token}" }\n`
        : ""
      return {
        ...base,
        language: "toml",
        body: `[mcp_servers.${name}]\nurl = "${endpoint}"\n${header}`.trimEnd(),
      }
    }
    case "cursor":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          mcpServers: {
            [name]: {
              url: endpoint,
              ...(token ? { headers: bearerHeaders(token) } : {}),
            },
          },
        }),
      }
    // OpenCode 2 and Kilo read servers from `mcp.servers` only.
    case "opencode":
    case "kilo":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          mcp: {
            servers: {
              [name]: {
                type: "remote",
                url: endpoint,
                ...(token ? { headers: bearerHeaders(token) } : {}),
              },
            },
          },
        }),
      }
    case "vscode":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          servers: {
            [name]: {
              type: "http",
              url: endpoint,
              ...(token ? { headers: bearerHeaders(token) } : {}),
            },
          },
        }),
      }
    case "copilot":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          mcpServers: {
            [name]: {
              type: "http",
              url: endpoint,
              ...(token ? { headers: bearerHeaders(token) } : {}),
              tools: ["*"],
            },
          },
        }),
      }
    case "antigravity":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          mcpServers: {
            [name]: {
              serverUrl: endpoint,
              ...(token ? { headers: bearerHeaders(token) } : {}),
            },
          },
        }),
      }
    // What `devin mcp add --scope user` writes; Devin Desktop reads it too.
    case "devin":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          mcpServers: {
            [name]: {
              url: endpoint,
              transport: "http",
              ...(token ? { headers: bearerHeaders(token) } : {}),
            },
          },
        }),
      }
    // Junie CLI and Junie in JetBrains IDEs share this file.
    case "junie":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          mcpServers: {
            [name]: {
              url: endpoint,
              ...(token ? { headers: bearerHeaders(token) } : {}),
            },
          },
        }),
      }
    case "zed":
    case "cline":
    case "warp":
    case "pi":
    case "droid":
    case "amp":
    case "kiro": {
      const { key, extra } = SERVER_LISTS[id]
      return {
        ...base,
        language: "json",
        body: jsonBody({
          [key]: {
            [name]: {
              ...extra,
              url: endpoint,
              ...(token ? { headers: bearerHeaders(token) } : {}),
            },
          },
        }),
      }
    }
    case "goose":
      return {
        ...base,
        language: "json",
        body: jsonBody({
          name,
          type: "remote",
          url: endpoint,
          enabled: true,
          ...(token ? { headers: bearerHeaders(token) } : {}),
        }),
      }
  }
}
