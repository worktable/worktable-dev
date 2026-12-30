import { MCP_SNIPPET_CLIENT_IDS } from "./mcp-clients"

// The platforms a connected agent can come from. One list for the server,
// the web app, and Cloud, so names, logos, and always-on behavior agree.

export const AGENT_PLATFORM_IDS = [
  "openclaw",
  "hermes",
  "grok-bot",
  "chatgpt",
  "chatgpt-desktop",
  "claude",
  "claude-desktop",
  "claude-code",
  "codex",
  "cursor",
  "opencode",
  "kilo",
  "vscode",
  "copilot",
  "goose",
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
  // Before gemini, so a "Gemini CLI ..." sign-in name finds it first.
  "gemini-cli",
  "gemini",
  "perplexity",
  // Before muse, so a "Muse Code ..." sign-in name finds it first.
  "muse-code",
  "muse",
  "other",
] as const

export type AgentPlatformId = (typeof AGENT_PLATFORM_IDS)[number]

export interface AgentPlatform {
  id: AgentPlatformId
  name: string
  /** Always-on agents answer thread messages themselves; on-demand agents act when someone uses them. */
  mode: "always-on" | "on-demand"
  /** File in the web app's `/agent-logos/` directory, when the platform has an official mark. */
  logo: string | null
}

export const AGENT_PLATFORMS: Record<AgentPlatformId, AgentPlatform> = {
  "grok-bot": {
    id: "grok-bot",
    name: "Grok Bot",
    mode: "always-on",
    logo: "grok-bot.svg",
  },
  openclaw: {
    id: "openclaw",
    name: "OpenClaw",
    mode: "always-on",
    logo: "openclaw.svg",
  },
  hermes: {
    id: "hermes",
    name: "Hermes",
    mode: "always-on",
    logo: "hermes.png",
  },
  chatgpt: {
    id: "chatgpt",
    name: "ChatGPT",
    mode: "on-demand",
    logo: "openai.svg",
  },
  // The desktop app's own MCP servers, which it shares with Codex CLI. In the
  // app with Cloud selected, ChatGPT uses the account's apps, so it is ChatGPT.
  "chatgpt-desktop": {
    id: "chatgpt-desktop",
    name: "ChatGPT Desktop",
    mode: "on-demand",
    logo: "openai.svg",
  },
  claude: {
    id: "claude",
    name: "Claude",
    mode: "on-demand",
    logo: "claude.svg",
  },
  // Claude Desktop's local extension; its connectors are Claude's.
  "claude-desktop": {
    id: "claude-desktop",
    name: "Claude Desktop",
    mode: "on-demand",
    logo: "claude.svg",
  },
  "claude-code": {
    id: "claude-code",
    name: "Claude Code",
    mode: "on-demand",
    logo: "claude-code.svg",
  },
  codex: {
    id: "codex",
    name: "Codex CLI",
    mode: "on-demand",
    logo: "codex.svg",
  },
  cursor: {
    id: "cursor",
    name: "Cursor",
    mode: "on-demand",
    logo: "cursor.svg",
  },
  opencode: {
    id: "opencode",
    name: "opencode",
    mode: "on-demand",
    logo: "opencode.svg",
  },
  kilo: { id: "kilo", name: "Kilo", mode: "on-demand", logo: "kilo.svg" },
  vscode: {
    id: "vscode",
    name: "VS Code",
    mode: "on-demand",
    logo: "vscode.svg",
  },
  copilot: {
    id: "copilot",
    name: "Copilot CLI",
    mode: "on-demand",
    logo: "github-copilot.svg",
  },
  goose: { id: "goose", name: "Goose", mode: "on-demand", logo: "goose.png" },
  antigravity: {
    id: "antigravity",
    name: "Antigravity",
    mode: "on-demand",
    logo: "antigravity.svg",
  },
  // Devin Desktop and Devin CLI share their servers and skills.
  devin: { id: "devin", name: "Devin", mode: "on-demand", logo: "devin.svg" },
  // Junie in JetBrains IDEs and Junie CLI.
  junie: { id: "junie", name: "Junie", mode: "on-demand", logo: "junie.svg" },
  zed: { id: "zed", name: "Zed", mode: "on-demand", logo: "zed.svg" },
  // Cline CLI and Cline in editors share their servers.
  cline: { id: "cline", name: "Cline", mode: "on-demand", logo: "cline.svg" },
  warp: { id: "warp", name: "Warp", mode: "on-demand", logo: "warp.svg" },
  pi: { id: "pi", name: "Pi", mode: "on-demand", logo: "pi.svg" },
  droid: {
    id: "droid",
    name: "Factory Droid",
    mode: "on-demand",
    logo: "factory.svg",
  },
  amp: { id: "amp", name: "Amp", mode: "on-demand", logo: "amp.svg" },
  // Kiro IDE and kiro-cli share their servers.
  kiro: { id: "kiro", name: "Kiro", mode: "on-demand", logo: "kiro.svg" },
  "gemini-cli": {
    id: "gemini-cli",
    name: "Gemini CLI",
    mode: "on-demand",
    logo: "gemini.png",
  },
  gemini: { id: "gemini", name: "Gemini", mode: "on-demand", logo: "gemini.png" },
  perplexity: {
    id: "perplexity",
    name: "Perplexity",
    mode: "on-demand",
    logo: "perplexity.svg",
  },
  // Meta's terminal agent. It signs in on its own, apart from Muse.
  "muse-code": {
    id: "muse-code",
    name: "Muse Code",
    mode: "on-demand",
    logo: "muse.svg",
  },
  muse: { id: "muse", name: "Muse", mode: "on-demand", logo: "muse.svg" },
  other: { id: "other", name: "Agent", mode: "on-demand", logo: null },
}

export function isAgentPlatformId(value: unknown): value is AgentPlatformId {
  return (
    typeof value === "string" &&
    (AGENT_PLATFORM_IDS as readonly string[]).includes(value)
  )
}

const CLIENT_PLATFORMS: Record<string, AgentPlatformId> = {
  "claude-code": "claude-code",
  "claude-desktop": "claude-desktop",
  claude: "claude",
  "chatgpt-desktop": "chatgpt-desktop",
  chatgpt: "chatgpt",
  codex: "codex",
  cursor: "cursor",
  opencode: "opencode",
  kilo: "kilo",
  vscode: "vscode",
  copilot: "copilot",
  antigravity: "antigravity",
  devin: "devin",
  junie: "junie",
  zed: "zed",
  cline: "cline",
  warp: "warp",
  pi: "pi",
  droid: "droid",
  amp: "amp",
  kiro: "kiro",
  goose: "goose",
  // Names these apps sign in with. The Gemini app registers as "Google"
  // (seen Nov 16, 2026).
  google: "gemini",
  "google-antigravity": "antigravity",
  "google-gemini": "gemini",
  // Devin Desktop was Windsurf.
  windsurf: "devin",
  "jetbrains-junie": "junie",
  factory: "droid",
  "factory-droid": "droid",
  muse: "muse",
  "muse-code": "muse-code",
}

/** The platform of an always-on adapter, such as `openclaw` or `hermes`. */
export function platformForAdapter(adapter: string): AgentPlatformId {
  return isAgentPlatformId(adapter) &&
    AGENT_PLATFORMS[adapter].mode === "always-on"
    ? adapter
    : "other"
}

/**
 * The platform of an MCP client id: a label such as `claude-code` or `codex`,
 * or a vendor's signed client metadata URL.
 */
export function platformForClient(
  clientId: string | null | undefined
): AgentPlatformId {
  return (
    clientPlatform(clientId?.toLowerCase()) ??
    platformForClientMetadata(clientId) ??
    "other"
  )
}

/**
 * Apps that sign in with a client metadata document on their maker's domain.
 * The authorization server fetches that document and signs its URL as the
 * client id, so these ids say which app it is; names can say anything. Each
 * prefix ends in a path, so a lookalike host or plain http never matches.
 * The desktop app's MCP servers sign in through Codex, as Codex CLI does.
 */
const CLIENT_METADATA: readonly [string, AgentPlatformId][] = [
  ["https://chatgpt.com/oauth/codex/", "chatgpt-desktop"],
  ["https://chatgpt.com/oauth/", "chatgpt"],
  ["https://claude.ai/oauth/claude-code-client-metadata", "claude-code"],
  ["https://claude.ai/oauth/mcp-oauth-client-metadata", "claude"],
  ["https://nousresearch.github.io/hermes-agent/", "hermes"],
  // Its connectors, and what it signs in with through the Personal Agent
  // Protocol.
  ["https://muse.ai/oauth/", "muse"],
  ["https://muse.ai/poppy/", "muse"],
]

function platformForClientMetadata(
  clientId: string | null | undefined
): AgentPlatformId | null {
  return (
    CLIENT_METADATA.find(([prefix]) => clientId?.startsWith(prefix))?.[1] ??
    null
  )
}

/**
 * What a Cloud or Worktable Link sign-in is called until its owner renames it:
 * its app's name when its signed client id says which app it is, else the
 * name the client gave itself.
 */
export function signInAgentName(principalId: string, clientName: string) {
  const platform = platformForClient(clientIdForSignInPrincipal(principalId))
  return platform === "other" ? clientName : AGENT_PLATFORMS[platform].name
}

/**
 * The client id inside a Cloud or Worktable Link sign-in's principal,
 * `oauth:<client id>:<account>`. A coding agent that signed in at its own
 * install address adds `:i:<install>`, and Cloud ends it with `:w:<Worktable>`
 * or `:d:<destination>` when it reaches a linked Worktable. Null for any other
 * principal.
 */
export function clientIdForSignInPrincipal(principalId: string): string | null {
  if (!principalId.startsWith("oauth:")) return null
  const rest = principalId
    .slice("oauth:".length)
    .replace(/:[wd]:[^:]+$/, "")
    .replace(/:i:[^:]+$/, "")
  const end = rest.lastIndexOf(":")
  return end > 0 ? rest.slice(0, end) : null
}

/** The install a sign-in's principal names (`…:i:<install>`), or null. */
export function installForSignInPrincipal(principalId: string): string | null {
  if (!principalId.startsWith("oauth:")) return null
  return (
    /:i:([^:]+)$/.exec(principalId.replace(/:[wd]:[^:]+$/, ""))?.[1] ?? null
  )
}

/** Platforms whose signed client is one program on one computer. */
const INSTALL_PLATFORMS: readonly AgentPlatformId[] = [
  // Codex's signed client id; Codex CLI and the desktop app share it.
  "chatgpt-desktop",
  "claude-code",
  "hermes",
]

/**
 * Whether a signed client id is a coding agent that becomes one member per
 * install when it signs in at an install address. Chat apps (ChatGPT, Claude,
 * Grok) and clients without a signed metadata URL stay one member per person.
 */
export function installAllowed(clientId: string | null | undefined): boolean {
  const platform = platformForClientMetadata(clientId)
  return platform !== null && INSTALL_PLATFORMS.includes(platform)
}

/** Own entries only: a client named like `constructor` is no platform. */
function clientPlatform(
  client: string | null | undefined
): AgentPlatformId | null {
  return client && Object.hasOwn(CLIENT_PLATFORMS, client)
    ? CLIENT_PLATFORMS[client]!
    : null
}

/**
 * Apps connected with a credential made in Worktable rather than by pairing.
 * The label is the agent: connecting the same app again is the same agent.
 */
export const DIRECT_AGENT_LABELS = [
  "claude-desktop",
  "chatgpt-desktop",
  ...MCP_SNIPPET_CLIENT_IDS,
] as const
export type DirectAgentLabel = (typeof DIRECT_AGENT_LABELS)[number]

export function isDirectAgentLabel(value: unknown): value is DirectAgentLabel {
  return (
    typeof value === "string" &&
    (DIRECT_AGENT_LABELS as readonly string[]).includes(value)
  )
}

/** The token label `worktable mcp setup` shares among one computer's agents. */
export const SHARED_LOCAL_AGENT_LABEL = "managed"

/**
 * The MCP client an agent token's label names: `codex`, `manual-codex`,
 * `managed:codex`, or `codex@laptop`. Null for any other label.
 */
export function clientIdForAgentLabel(label: string | null): string | null {
  if (!label) return null
  const client = label
    .replace(/^managed:/, "")
    .replace(/^manual-/, "")
    .replace(/@.*$/, "")
    .toLowerCase()
  return clientPlatform(client) ? client : null
}

/** A readable default name for an agent known only by its token label. */
export function defaultAgentNameForLabel(label: string | null): string | null {
  if (!label) return null
  if (label === SHARED_LOCAL_AGENT_LABEL) return "Local agents"
  const client = clientIdForAgentLabel(label)
  return client ? AGENT_PLATFORMS[platformForClient(client)].name : null
}

/**
 * The platform an app's name points to, for sign-ins that carry only a name
 * (Worktable Cloud's OAuth apps: "Claude", "ChatGPT", "Claude Code"), or for
 * a name that says its app in brackets, such as "Ada (Claude)", or its
 * token label, such as "codex@laptop".
 */
export function platformForName(
  name: string | null | undefined
): AgentPlatformId {
  if (!name) return "other"
  const app = /\(([^()]+)\)\s*$/.exec(name)?.[1]
  if (app) {
    const platform = platformForName(app)
    if (platform !== "other") return platform
  }
  // An agent still named by its token label, such as "codex@laptop".
  const labelled = clientIdForAgentLabel(name.trim())
  if (labelled) return platformForClient(labelled)
  const slug = name.trim().toLowerCase().replace(/\s+/g, "-")
  const client = clientPlatform(slug)
  if (client) return client
  // "Hermes Agent", "OpenClaw Studio": a platform's id followed by more words.
  // The longest id wins, so "Claude Code Agent" is Claude Code, not Claude.
  let found: AgentPlatformId | null = null
  for (const id of AGENT_PLATFORM_IDS) {
    if (id === "other" || (found && id.length <= found.length)) continue
    if (slug === id || slug.startsWith(`${id}-`)) found = id
  }
  return found ?? "other"
}

/**
 * Names MCP clients give themselves in `clientInfo` that don't say their
 * platform the way `platformForName` reads it. Keys are lowercase.
 */
const MCP_CLIENT_INFO_NAMES: Record<string, AgentPlatformId> = {
  // Claude's connectors, Claude Desktop's included.
  "claude-ai": "claude",
  "openai-mcp": "chatgpt",
  "codex-mcp-client": "codex",
  "cursor-vscode": "cursor",
  "visual studio code": "vscode",
  "visual studio code - insiders": "vscode",
  // Worktable's own clients: the Claude Desktop extension's bridge and the
  // OpenClaw plugin.
  "worktable-claude-desktop": "claude-desktop",
  "@worktable/openclaw": "openclaw",
}

/**
 * The platform an MCP client's self-reported `clientInfo.name` points to, or
 * `other`. Self-reported, so it is a hint, never proof.
 */
export function platformForMcpClientName(
  name: string | null | undefined
): AgentPlatformId {
  const key = name?.trim().toLowerCase()
  if (!key) return "other"
  return Object.hasOwn(MCP_CLIENT_INFO_NAMES, key)
    ? MCP_CLIENT_INFO_NAMES[key]!
    : platformForName(key)
}

/**
 * Platforms that are one product's own surfaces: a grant or config they share
 * is the same app, not a copy. ChatGPT's desktop app shares its MCP servers
 * with Codex CLI; Claude Desktop's connectors are Claude's.
 */
const PLATFORM_FAMILIES: Partial<Record<AgentPlatformId, string>> = {
  chatgpt: "chatgpt",
  "chatgpt-desktop": "chatgpt",
  codex: "chatgpt",
  claude: "claude",
  "claude-desktop": "claude",
}

/**
 * Whether two client names are surely two different programs: both name a
 * platform Worktable knows, from different families. An unknown name, a new
 * version, or another surface of the same chat app never is.
 */
export function isStrongClientMismatch(a: string, b: string): boolean {
  const first = familyOf(a)
  const second = familyOf(b)
  return first !== null && second !== null && first !== second
}

function familyOf(name: string): string | null {
  const platform = platformForMcpClientName(name)
  if (platform === "other") return null
  return PLATFORM_FAMILIES[platform] ?? platform
}
