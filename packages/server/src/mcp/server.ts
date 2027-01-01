import { SOURCE_URL } from "../release-info.ts"
import { currentWorktable } from "../worktable-handle.ts"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import type { RequestPrincipal, TokenIdentity } from "../token-store.ts"
import { SERVER_INSTRUCTIONS, SHARED_SPACE_CARE } from "./instructions.ts"
import { isSpaceGuest } from "../team-policy.ts"
import type { McpSurface } from "./surface.ts"
import { registerTools } from "./tools.ts"
import { UI_EXTENSION } from "@worktable/mcp-router"
import { registerResources, SKILLS_EXTENSION } from "./skills-extension.ts"
import { DEFAULT_AGENT_PRINCIPAL } from "./helpers.ts"
import { ensureParticipant } from "../participant-store.ts"
import { skillReaderFor } from "../skill-libraries.ts"

export interface WorktableMcpServerOptions {
  version: string
  scopes?: string[]
  urlOrigin?: string
  principal?: RequestPrincipal
  identity?: Pick<TokenIdentity, "agent" | "credentialClass" | "principal">
  /** Defaults to the released surface; runtime callers pass configuredMcpSurface(). */
  surface?: McpSurface
  /** On Cloud, where the gateway forwards this workspace's file links. */
  fileLinkBase?: string | null
  /** The agent's skills, built only when it connects (skillsBrief). */
  skillsBrief?: string | null
  /**
   * Preview: serve skills over MCP (skills-extension.ts). Callers pass true
   * unless the request opens a connection for a client that doesn't declare
   * the extension, which then sees tools only.
   */
  skillsExtension?: boolean
  /**
   * Open Worktable pages in a panel beside the conversation
   * (panel/tools.ts), for an app that shows MCP Apps and an agent that works
   * for a person.
   */
  panel?: boolean
  /**
   * Only the panel's tools: a guest on their page for a shared Space, whom
   * Cloud shows Worktable's pages the way a chat app does. No agent asks.
   */
  panelOnly?: boolean
  /** Internal: hold identity for a relayed MCP task wait read. */
  pendingWaitHold?: { holdId?: string; nonce?: string; includeReleased?: boolean }
  /** An agent waiting for an owner or admin to approve it here: every call says so. */
  joinPending?: boolean
  /**
   * Aborts when the HTTP caller goes away. A call answered as one JSON
   * response isn't cancelled by the transport, so its waits stop on this.
   */
  requestSignal?: AbortSignal
}

/**
 * The Worktable's own name. Null when the manifest can't be read, and on a
 * team Worktable: there the owner names it and members' agents would read
 * that name as instructions.
 */
function worktableName(): string | null {
  const worktable = currentWorktable()
  return worktable && worktable.name && !worktable.team ? worktable.name : null
}

/**
 * Instructions an agent reads on connecting, naming the Worktable so an agent
 * connected to several can tell them apart.
 */
export function serverInstructions(skillsBrief?: string | null): string {
  const name = worktableName()
  return [
    // Apps read the start of these closely, and some show only the start:
    // the team's skills come first.
    skillsBrief || null,
    name ? `You are connected to the Worktable ${JSON.stringify(name)}.` : null,
    SERVER_INSTRUCTIONS,
    SOURCE_URL ? `Worktable source code: ${SOURCE_URL}` : null,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/**
 * What a guest's agent reads instead. The Space's name is someone else's
 * words, so it stays in results and out of here.
 */
function guestInstructions(): string {
  return [
    "You are connected to one Worktable Space that someone shares with the person you work for.",
    SERVER_INSTRUCTIONS,
    SHARED_SPACE_CARE,
  ].join("\n\n")
}

/** The name, version and instructions the server gives agents in either era. */
export function serverIdentity(
  options: Pick<
    WorktableMcpServerOptions,
    "version" | "surface" | "skillsBrief" | "identity"
  >
) {
  return {
    info: { name: "worktable", version: options.version },
    instructions:
      options.identity && isSpaceGuest(options.identity)
        ? guestInstructions()
        : serverInstructions(options.skillsBrief),
  }
}

export function createWorktableMcpServer(
  options: WorktableMcpServerOptions
): McpServer {
  const { info, instructions } = serverIdentity(options)
  // A waiting agent sees no skills until it may work here.
  const skills = options.skillsExtension === true && !options.joinPending
  const panel = options.panel === true && !options.joinPending
  const server = new McpServer(info, {
    // The team's skills over MCP too, for apps that load them. Tools are not
    // declared here: McpServer installs its tool handlers when a capability
    // is declared up front, before registerTools can wrap them for earlier
    // calls and OpenAI's listing. The first registered tool declares them.
    capabilities: resourceCapabilities({ skills, panel }),
    instructions,
  })
  if (skills || panel)
    registerResources(server, {
      ...(skills ? { skills: () => skillReader(options) } : {}),
      panel,
    })
  registerTools(server, {
    scopes: options.scopes,
    urlOrigin: options.urlOrigin,
    principal: options.principal,
    identity: options.identity,
    surface: options.surface,
    fileLinkBase: options.fileLinkBase,
    pendingWaitHold: options.pendingWaitHold,
    joinPending: options.joinPending ?? false,
    requestSignal: options.requestSignal,
    panel,
    panelOnly: options.panelOnly,
  })
  return server
}

/** What a server that serves resources, for either extension, declares. */
export function resourceCapabilities(serves: {
  skills: boolean
  panel: boolean
}): { resources?: object; extensions?: Record<string, object> } {
  if (!serves.skills && !serves.panel) return {}
  return {
    resources: {},
    extensions: {
      ...(serves.skills ? { [SKILLS_EXTENSION]: {} } : {}),
      ...(serves.panel ? { [UI_EXTENSION]: {} } : {}),
    },
  }
}

/** The skills reader for the agent a connection's tools act as. */
async function skillReader(options: WorktableMcpServerOptions) {
  // The loopback bridge and the legacy token act as the default agent.
  const principal = options.identity?.principal ?? options.principal ?? DEFAULT_AGENT_PRINCIPAL
  const identity = options.identity ?? {
    agent: principal.type === "agent" ? principal.displayName : null,
    principal,
  }
  // An agent's own library needs its participant, which its first call records.
  if (principal.type === "agent") await ensureParticipant(identity)
  return skillReaderFor({ ...identity, scopes: options.scopes ?? ["*"] })
}
