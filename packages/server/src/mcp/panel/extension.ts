// The MCP Apps extension (io.modelcontextprotocol/ui): the panel's page as a
// resource. Preview only, and only for an app that says it can show one, so
// every other agent keeps the tools and the connection it had.

import {
  declaresUi,
  isPanelSession,
  PANEL_TOOLS,
  PANEL_URI,
  SESSION_HEADER,
} from "@worktable/mcp-router"
import { CLIENT_CAPABILITIES_META_KEY } from "@modelcontextprotocol/server"

interface Message {
  method?: unknown
  params?: {
    name?: unknown
    uri?: unknown
    capabilities?: unknown
    _meta?: Record<string, unknown>
  }
}

/**
 * Whether these messages come from an app that shows panels. A 2026-07-28
 * request says so every time. Earlier revisions say it only when they
 * connect, so there the session they were given says it, and so does a call
 * that names the panel.
 */
export function wantsPanel(
  messages: Message[],
  modern: boolean,
  headers: Headers
): boolean {
  if (!modern && isPanelSession(headers.get(SESSION_HEADER))) return true
  return messages.some(
    (message) =>
      declaresUi(
        modern
          ? message.params?._meta?.[CLIENT_CAPABILITIES_META_KEY]
          : message.params?.capabilities
      ) ||
      isPanelUri(message.params?.uri) ||
      (message.method === "tools/call" &&
        PANEL_TOOLS.has(String(message.params?.name)))
  )
}

export function isPanelUri(uri: unknown): uri is string {
  // Apps keep the address they were given, so later forms of it still work.
  return typeof uri === "string" && uri.startsWith(PANEL_URI)
}
