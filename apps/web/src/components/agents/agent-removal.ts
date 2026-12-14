import type { ListedAgentConnection } from "@/lib/agent-connections-api"

/** Who may change an agent's access or remove it; off Teams, whoever manages it. */
export function managesAccess(connection: ListedAgentConnection): boolean {
  return connection.canManageAccess ?? connection.canManage !== false
}

/** Whether Remove applies: a Link app's sign-in is Cloud's. */
export function removable(connection: ListedAgentConnection | undefined) {
  return Boolean(connection && !connection.link && managesAccess(connection))
}
