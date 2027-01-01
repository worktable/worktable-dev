import type { TokenIdentity } from "../token-store.ts"
import { cachedParticipants } from "../participant-store.ts"
import { answeringAgents } from "../space-answering.ts"
import { guestIdOf, guestsIn, openShare } from "../space-share-store.ts"
import { canShareSpaces } from "../linked-sharing.ts"
import { mcpContentUrl } from "./chat-links.ts"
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

/**
 * How an agent helps its person share a Space by link: it brings the work
 * together, and the person looks over what guests will see and makes the
 * link. Null where a Space can't be shared, and for a guest's agent.
 */
export function sharingNote(
  origin: string,
  spaceId: string | undefined,
  identity: Pick<TokenIdentity, "principal">
): string | null {
  if (!canShareSpaces() || guestIdOf(identity) !== null) return null
  const at = (id: string) => mcpContentUrl(origin, `/spaces/${id}?share=1`)
  if (spaceId !== undefined && openShare(spaceId))
    return `To copy this Space's link or change who is in it, your person opens ${at(encodeURIComponent(spaceId))}`
  const address = spaceId
    ? at(encodeURIComponent(spaceId))
    : at("SPACE_ID").replace("SPACE_ID", "<spaceId>")
  return [
    "A Space can be shared by link with someone outside this Worktable, who then works in it with their own agents.",
    "When your person asks for that, bring the project together in one Space first: move its Docs and files there with worktable_files_update, leave threads where they are, and write a Doc \"Where We Left Off\" with what is done and what is still open.",
    `Then give your person this address, where they check what the other person will see and create the link: ${address}`,
  ].join(" ")
}
