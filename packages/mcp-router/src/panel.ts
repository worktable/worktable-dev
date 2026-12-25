/**
 * The names an agent's app and a Worktable share for the panel that shows
 * Worktable pages beside a conversation; the page itself is panel-page.ts.
 */

import type { Tool } from "./tool.ts"

export const UI_EXTENSION = "io.modelcontextprotocol/ui"
/** Any address under this one is the panel's page (see PANEL_ADDRESS). */
export const PANEL_URI = "ui://worktable/panel"
export const PANEL_MIME = "text/html;profile=mcp-app"
/** Where a result's `_meta` carries what only the panel reads. */
export const PANEL_META = "worktable/panel"

export const PANEL_SHOW = "worktable_show"
export const PANEL_LOAD = "worktable_panel_load"
export const PANEL_SAVE = "worktable_panel_save"
export const PANEL_LISTEN = "worktable_panel_listen"
export const PANEL_TYPE = "worktable_panel_type"
const PANEL_ONLY: ReadonlySet<string> = new Set([
  PANEL_LOAD,
  PANEL_SAVE,
  PANEL_LISTEN,
  PANEL_TYPE,
])
export const PANEL_TOOLS: ReadonlySet<string> = new Set([
  PANEL_SHOW,
  ...PANEL_ONLY,
])

/**
 * What a tool's `_meta` says of who may call it. The panel's page code comes
 * from the Worktable it shows, so it gets the panel's own tools and nothing
 * else: with an agent's other tools, or the key worktable_show answers with,
 * it could act on every other Worktable the agent works in. Apps refuse a
 * panel's call to a tool that isn't marked for it.
 */
export function toolCallers(name: string): {
  visibility: ("model" | "app")[]
} {
  return { visibility: PANEL_ONLY.has(name) ? ["app"] : ["model"] }
}

/**
 * A tool list for an agent with several Worktables, saying who may call each
 * tool where it offers the panel. One Worktable lists the tools for all of
 * them, so what it says of this itself doesn't count. Whoever serves the page
 * for all of them gives the page's own address too (PANEL_ADDRESS).
 */
export function withToolCallers<T extends Tool>(tools: T[], page?: string): T[] {
  if (!tools.some(({ name }) => name === PANEL_SHOW)) return tools
  return tools.map((tool) => {
    const meta = tool["_meta"] as { ui?: object } | undefined
    const named = page !== undefined && tool.name === PANEL_SHOW
    return {
      ...tool,
      _meta: {
        ...meta,
        ui: { ...meta?.ui, ...(named ? { resourceUri: page } : {}), ...toolCallers(tool.name) },
        ...(named ? { "openai/outputTemplate": page } : {}),
      },
    }
  })
}

/** Whether a client's capabilities say it can show an MCP App. */
export function declaresUi(capabilities: unknown): boolean {
  const extensions = (
    capabilities as { extensions?: unknown } | null | undefined
  )?.extensions
  if (!extensions || typeof extensions !== "object") return false
  const ui = (extensions as Record<string, unknown>)[UI_EXTENSION]
  if (!ui || typeof ui !== "object") return false
  const types = (ui as { mimeTypes?: unknown }).mimeTypes
  return !Array.isArray(types) || types.includes(PANEL_MIME)
}

/**
 * Before the 2026-07-28 revision an app says what it can show only as it
 * connects, and lists the tools in a request of its own. The session id it is
 * given then, and sends with every later request, says it again. It holds
 * nothing else, and no server keeps it.
 */
export const SESSION_HEADER = "mcp-session-id"
const PANEL_SESSION = "ui-"

export function panelSessionId(): string {
  return PANEL_SESSION + crypto.randomUUID()
}

export function isPanelSession(id: string | null): boolean {
  return id?.startsWith(PANEL_SESSION) ?? false
}
