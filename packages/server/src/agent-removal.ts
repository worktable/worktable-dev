import {
  disconnectAgentConnection,
  listAgentConnections,
} from "./agent-connection-store.ts"
import { removeCloudTask, signalCloudTaskChange } from "./cloud-task-store.ts"
import {
  readGrokBotCandidates,
  readGrokBots,
  removeGrokBot,
} from "./grok-bot-store.ts"

/**
 * Remove an agent, with the Auto-reply set up for it: its Grok routine and
 * its Claude cloud task would otherwise keep running, and an agent that
 * connects again would inherit them. True when it was connected.
 */
export async function removeAgentConnection(id: string): Promise<boolean> {
  const connection = (await listAgentConnections()).find(
    (entry) => entry.id === id
  )
  const disconnected = await disconnectAgentConnection(id)
  const participantId = connection?.participant?.id
  if (disconnected && participantId) {
    const ids = new Set([
      ...(await readGrokBots())
        .filter((grok) => grok.participantId === participantId)
        .map((grok) => grok.connectionId),
      ...(await readGrokBotCandidates())
        .filter((candidate) => candidate.participantId === participantId)
        .map((candidate) => candidate.id),
    ])
    for (const grok of ids) await removeGrokBot(grok, { forgetIdentity: true })
    await removeCloudTask(participantId)
    signalCloudTaskChange()
  }
  return disconnected
}
