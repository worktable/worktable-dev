import { directAgentForKey } from "./agent-connection-store.ts"
import { noteAgentMove } from "./linked-runtime.ts"

/**
 * `worktable login` signs a coding agent on this computer in to Cloud. Once
 * Cloud keeps the one agent list, the agent that program connected straight
 * to this Worktable with `key` becomes the one that signs in, instead of a
 * second agent beside it (Add to Your Worktables). True once Cloud has the
 * move, false when it couldn't take it now, null when there is nothing to
 * move or Cloud doesn't keep the list.
 */
export async function addProgramToWorktables(
  key: string,
  cloudOrigin: string
): Promise<boolean | null> {
  const connection = await directAgentForKey(key)
  // Cloud can give it only a level, so access set by hand stays here.
  if (connection?.reach?.worktables.length !== 1 || connection.access === "custom")
    return null
  return noteAgentMove({
    connectionId: connection.id,
    platform: connection.platform,
    clientId: null,
    cloudOrigin,
  })
}
