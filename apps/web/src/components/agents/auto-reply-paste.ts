import type { AgentConnection } from "@worktable/types"
import { AGENT_PLATFORMS, agentConnectionPlatform } from "@worktable/types"

/** Where ChatGPT's account app can watch Worktable, as OpenAI offers events. */
export const WORK_CHAT_HINT =
  "Paste it into a Work chat on chatgpt.com, or in the desktop app with Work and Cloud selected."

/**
 * Whether its prompt is shown to paste: auto-reply is off, the app turns it
 * on from a chat or session, and the one who runs the agent is looking.
 */
export function pastesPrompt(
  connection: AgentConnection,
  elsewhere = false
): boolean {
  const autoReply = connection.autoReply
  return Boolean(
    autoReply &&
    !elsewhere &&
    connection.canManage !== false &&
    autoReply.state === "off" &&
    (autoReply.kind === "chat" || autoReply.kind === "session")
  )
}

/** Where to paste the prompt shown in full; ChatGPT watches only from a Work chat. */
export function pasteInto(connection: AgentConnection): string {
  const platform = agentConnectionPlatform(connection)
  if (platform === "chatgpt") return WORK_CHAT_HINT
  return `Paste it into ${AGENT_PLATFORMS[platform].name}’s chat.`
}
