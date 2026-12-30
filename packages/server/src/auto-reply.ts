// ============================================================
// Auto-reply: whether an agent answers what's sent to it on its own
// ============================================================
//
// One state per connected agent, from what already knows it: a chat's live
// subscription (mcp-events.ts), a session waiting right now (pending-wait.ts,
// Claude Code, Codex CLI, and ChatGPT Desktop),
// or an agent Worktable calls (OpenClaw, Hermes), or a cloud task Worktable
// fires for Claude (cloud-task-runtime.ts), or Cloud's subscription for a
// Muse whose own computer checks it. A Grok Bot's comes from its own
// status, which the list already carries. Agents with none of these see
// what's waiting the next time someone uses them.

import {
  agentConnectionOnCodexHost,
  agentConnectionPlatform,
  type AgentConnection,
  type AutoReply,
} from "@worktable/types"
import { cloudAgentPage, museSetupPage, routedAgents } from "./cloud-routed-agents.ts"
import { readCloudTasks, type CloudTask } from "./cloud-task-store.ts"
import { mcpModernEraEnabled } from "./mcp/surface.ts"
import {
  cloudAutoReplyAgents,
  onWatchingChange,
  watchingParticipants,
} from "./mcp-events.ts"
import { isWaiting, onWaitingChange } from "./pending-wait.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"

const CALLED: ReadonlySet<string> = new Set(["openclaw", "hermes"])

/** The connections, each with its auto-reply when it has one. */
export async function withAutoReply(
  connections: AgentConnection[]
): Promise<AgentConnection[]> {
  // Chats and sessions answer through MCP 2026-07-28.
  const modern = mcpModernEraEnabled()
  // Unreadable state leaves those agents unknown, never the list unloaded.
  const watching = modern
    ? await watchingParticipants().catch(() => {
        console.error("[Worktable] MCP event subscriptions could not be read")
        return null
      })
    : new Map()
  const claude = connections.some(
    (connection) => agentConnectionPlatform(connection) === "claude"
  )
  const tasks = claude
    ? await readCloudTasks()
        .then((all) => new Map(all.map((t) => [t.participantId, t])))
        .catch(() => {
          console.error("[Worktable] Cloud tasks could not be read")
          return null
        })
    : null
  const cloud = claude ? await cloudKept() : null
  const muses = connections.some(
    (connection) => agentConnectionPlatform(connection) === "muse"
  )
    ? await cloudAutoReplyAgents()
        .then((all) => new Set(all.keys()))
        .catch(() => {
          console.error("[Worktable] Cloud Auto-reply could not be read")
          return null
        })
    : null
  return connections.map((connection) => {
    const autoReply = autoReplyFor(connection, { modern, watching, tasks, cloud, muses })
    return autoReply ? { ...connection, autoReply } : connection
  })
}

/**
 * Claude agents whose Auto-reply Cloud keeps for all their Worktables: those
 * Cloud subscribed here for it (on), and those lately routed, with the Cloud
 * page to set it up on.
 */
async function cloudKept(): Promise<Map<string, { on: boolean; url: string }> | null> {
  try {
    const [on, routed] = await Promise.all([cloudAutoReplyAgents(), routedAgents()])
    const kept = new Map<string, { on: boolean; url: string }>()
    for (const [participantId, agentKey] of [...routed, ...on]) {
      const url = cloudAgentPage(agentKey)
      if (url) kept.set(participantId, { on: on.has(participantId), url })
    }
    return kept
  } catch {
    console.error("[Worktable] Cloud Auto-reply could not be read")
    return null
  }
}

/** A cloud task is on once a test reached the agent, until it needs attention. */
function taskAutoReply(task: CloudTask | undefined): AutoReply {
  if (!task) return { kind: "task", state: "off" }
  if (task.error) return { kind: "task", state: "attention", error: task.error }
  if (task.testingSince !== undefined)
    return { kind: "task", state: "off", testing: true }
  return { kind: "task", state: task.enabled && task.verifiedAt ? "on" : "off" }
}

function autoReplyFor(
  connection: AgentConnection,
  known: {
    modern: boolean
    watching: Awaited<ReturnType<typeof watchingParticipants>> | null
    tasks: Map<string, CloudTask> | null
    cloud: Map<string, { on: boolean; url: string }> | null
    muses: Set<string> | null
  }
): AutoReply | undefined {
  // Left from WorkOS Agent Registration (retired): it can't connect, so it
  // answers nothing.
  if (connection.authKind === "agent-registration") return undefined
  const platform = agentConnectionPlatform(connection)
  if (platform === "grok-bot") return undefined
  if (CALLED.has(platform)) return { kind: "called", state: "on" }
  // An agent not used yet has no participant, and so nothing on.
  const id = connection.participant?.id
  // What an agent is doing now outweighs what its name suggests.
  const watched = known.modern && id ? known.watching?.get(id) : undefined
  if (watched)
    return {
      kind: "chat",
      // Subscribed, but what's sent to it isn't getting through.
      state: watched.attention ? "attention" : "on",
      ...(watched.all ? {} : { spaceIds: watched.spaceIds }),
    }
  if (known.modern && id && isWaiting(id))
    return { kind: "session", state: "on" }
  // Muse's own computer checks with Cloud, which subscribes here for it only
  // while it checks. The person turns it on in Muse.
  if (platform === "muse") {
    const setupUrl = museSetupPage()
    if (!known.muses || !setupUrl) return undefined
    return { kind: "chat", state: id && known.muses.has(id) ? "on" : "off", setupUrl }
  }
  // Kept on Cloud for all its Worktables: set up there, not here. Until it
  // is, a task set up here before still answers, and shows as it is.
  const cloud = platform === "claude" && id ? known.cloud?.get(id) : undefined
  // Its own task here can't be read: say nothing rather than Off, unless
  // Cloud keeps it.
  if (cloud && (cloud.on || known.tasks)) {
    const local = known.tasks?.get(id!)
    const kept = { url: cloud.url, on: cloud.on, ...(local ? { local: true } : {}) }
    return cloud.on
      ? { kind: "task", state: "on", cloud: kept }
      : { ...taskAutoReply(local), cloud: kept }
  }
  // Cloud's agent that hasn't called here yet: set up on Cloud too.
  const cloudUrl = connection.reach?.cloudUrl
  if (platform === "claude" && !id && cloudUrl && known.cloud)
    return { ...taskAutoReply(undefined), cloud: { url: cloudUrl, on: false } }
  if (platform === "claude" && known.tasks)
    return taskAutoReply(id ? known.tasks.get(id) : undefined)
  if (!known.modern) return undefined
  // Codex CLI and ChatGPT Desktop can't subscribe to events, but a running
  // chat can wait, as Claude Code's session does.
  if (platform === "claude-code" || agentConnectionOnCodexHost(connection))
    return { kind: "session", state: "off" }
  if (platform === "chatgpt")
    return known.watching ? { kind: "chat", state: "off" } : undefined
  return undefined
}

/** Tell open screens when an agent starts or stops answering on its own. */
export function startAutoReplyNotices(): () => void {
  const changed = () => notifyWorkspaceChange({ type: "participants" })
  const offWatching = onWatchingChange(changed)
  const offWaiting = onWaitingChange(changed)
  return () => {
    offWatching()
    offWaiting()
  }
}
