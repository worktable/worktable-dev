// Which agents answer whom in a shared Space. Everyone there names one agent
// of theirs, so a message that names nobody starts that one and no other of
// someone else's. Their own agents hear them as in any thread.

import { cachedParticipants } from "./participant-store.ts"
import {
  guestAgentKey,
  guestIdOfKey,
  guestsIn,
  openShare,
  spaceHadGuests,
} from "./space-share-store.ts"

/** The agents that answer in a Space shared now: each person's own. */
export function answeringAgents(
  spaceId: string
): { owner: string | null; guests: Map<string, string> } {
  const share = openShare(spaceId)
  const guests = new Map<string, string>()
  for (const { id, status, answers } of share ? guestsIn(share) : []) {
    const agent =
      status === "joined" && answers
        ? cachedParticipants().get(guestAgentKey(id, answers.key))
        : undefined
    if (agent) guests.set(id, agent.id)
  }
  return { owner: share?.answers ?? null, guests }
}

/** Whether what someone says to everyone in a thread is for an agent in it. */
export function hearsEveryone(
  spaceId: string,
  authorId: string
): (agentId: string) => boolean {
  if (!spaceHadGuests(spaceId)) return () => true
  const sides = new Map<string, string>()
  for (const [key, { id }] of cachedParticipants()) {
    const guest = guestIdOfKey(key)
    if (guest !== null) sides.set(id, guest)
  }
  const { owner, guests } = answeringAgents(spaceId)
  const answering = new Set([...(owner ? [owner] : []), ...guests.values()])
  const author = sides.get(authorId)
  return (agentId) => sides.get(agentId) === author || answering.has(agentId)
}
