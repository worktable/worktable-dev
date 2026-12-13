import type { LinkedRequestGrant } from "@worktable/hosted-contract"
import { permissionGroupsForLevel } from "@worktable/types"
import {
  AgentConnectionUpdateError,
  listAgentConnections,
  updateAgentConnection,
} from "./agent-connection-store.ts"
import { removeAgentConnection } from "./agent-removal.ts"
import { currentTeamWorktable } from "./team-database.ts"

type DirectAgentGrant = Extract<LinkedRequestGrant, { kind: "direct-agent" }>

const answer = (status: number, body: object) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } })

/**
 * The owner changed or removed, from Cloud's agent list, an agent connected
 * straight to this Worktable (agent-router preview). Cloud signs the request
 * for this device's owner, as it does an agent's MCP request. Only the
 * agents the heartbeat reports can change: a Team's belong to its members,
 * and an app that comes through Link is Cloud's own.
 */
export async function applyDirectAgentGrant(
  method: string,
  grant: DirectAgentGrant
): Promise<Response> {
  if (currentTeamWorktable()) return answer(404, { error: "NOT_FOUND" })
  const connection = (await listAgentConnections()).find(
    (candidate) => candidate.id === grant.id && !candidate.link
  )
  if (!connection) return answer(404, { error: "NOT_FOUND" })
  if (method === "DELETE") {
    await removeAgentConnection(connection.id)
    return answer(200, { ok: true })
  }
  try {
    const updated = await updateAgentConnection(connection.id, {
      groups: permissionGroupsForLevel(grant.access!),
    })
    return updated
      ? answer(200, { ok: true, access: updated.access })
      : answer(404, { error: "NOT_FOUND" })
  } catch (error) {
    // Such as an always-on agent made Read Only: say why, change nothing.
    if (error instanceof AgentConnectionUpdateError)
      return answer(409, { error: "REFUSED", message: error.message })
    throw error
  }
}
