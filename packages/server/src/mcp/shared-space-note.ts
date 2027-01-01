import type { TokenIdentity } from "../token-store.ts"
import { cachedParticipants } from "../participant-store.ts"
import { answeringAgents } from "../space-answering.ts"
import { guestIdOf, guestsIn, openShare } from "../space-share-store.ts"
import { SHARED_SPACE_CARE } from "./instructions.ts"

/** Someone else's name, kept to one short line. */
const called = (name: string) =>
  name.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 60) || "Someone"

const list = (items: string[]) => new Intl.ListFormat("en").format(items)

/**
 * Who else reads a shared Space, for an agent that opens it or a thread in
 * it: what it writes there leaves its own person's Worktable. With it, whom
 * to ask there. Null for a Space nobody shares.
 */
export function sharedSpaceNote(
  spaceId: string,
  identity: Pick<TokenIdentity, "principal">
): string | null {
  const share = openShare(spaceId)
  if (!share) return null
  const guest = guestIdOf(identity)
  const agents = answeringAgents(spaceId)
  const others = [
    ...(guest === null ? [] : [{ name: share.ownerName, agent: agents.owner }]),
    ...guestsIn(share).flatMap(({ id, name, status }) =>
      status === "joined" && id !== guest
        ? [{ name, agent: agents.guests.get(id) ?? null }]
        : []
    ),
  ].map(({ name, agent }) => ({ name: called(name), agent }))
  if (!others.length)
    return `This Space is shared by a link, though nobody has joined yet. ${SHARED_SPACE_CARE}`
  const names = new Map(
    [...cachedParticipants().values()].map(({ id, name }) => [id, name])
  )
  const answering = others.flatMap(({ name, agent }) => {
    const agentName = agent && names.get(agent)
    return agentName ? [`${called(agentName)} (${agent}) for ${name}`] : []
  })
  return [
    `This Space is shared with ${list(others.map(({ name }) => name))}.`,
    SHARED_SPACE_CARE,
    ...(answering.length
      ? [
          `Their agents answer in its threads: ${list(answering)}. Ask one with worktable_threads_post, naming it in to.`,
        ]
      : []),
  ].join(" ")
}
