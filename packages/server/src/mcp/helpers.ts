import { levelForScope } from "@worktable/types/agent-connections"
import type { RequestPrincipal } from "../token-store.ts"
import { JOIN_PENDING_MESSAGE } from "../team-policy.ts"

export const AGENT_ID = "worktable-agent"
export const DEFAULT_AGENT_PRINCIPAL: RequestPrincipal = {
  id: AGENT_ID,
  type: "agent",
  displayName: AGENT_ID,
  authorizedBy: "local:owner",
}

export function ok(data: unknown) {
  const structuredContent =
    data !== null && typeof data === "object" && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : undefined
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data),
      },
    ],
    ...(structuredContent ? { structuredContent } : {}),
  }
}

export { JOIN_PENDING_MESSAGE }

// Keep the refusal category off the wire and independent of the tool's text.
const accessRefusals = new WeakMap<object, "permission" | "approval_pending">()

/**
 * The answer to every call from an agent an owner or admin hasn't approved
 * yet, in the shape other refusals with a code take.
 */
export function mkJoinPendingErr() {
  const result = mkErr(
    JSON.stringify({ error: JOIN_PENDING_MESSAGE, code: "join_pending" }, null, 2)
  )
  accessRefusals.set(result, "approval_pending")
  return result
}

export function mkErr(message: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: message,
      },
    ],
  }
}

const ACCESS_LABELS = {
  edit: "Edit",
  "read-reply": "Read and Reply",
  "read-only": "Read Only",
} as const

/**
 * A call refused for the agent's access, naming the lowest access level that
 * allows it. No OAuth challenge: signing in again never adds access here,
 * choosing a level for the agent does.
 */
export function mkAccessErr(toolName: string, requiredScope: string) {
  const level = levelForScope(requiredScope)
  const label = level ? ACCESS_LABELS[level] : null
  const result = mkErr(
    !label
      ? `${toolName} isn't available to agents here.`
      : `${toolName} needs ${label} access, which this agent doesn't have here. Its owner can change its access in Settings → Agents.`
  )
  accessRefusals.set(result, "permission")
  return result
}

export function accessRefusalReason(result: unknown) {
  return typeof result === "object" && result !== null ? accessRefusals.get(result) : undefined
}
