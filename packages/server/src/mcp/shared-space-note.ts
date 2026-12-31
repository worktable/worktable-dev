import type { TokenIdentity } from "../token-store.ts"
import { guestIdOf, guestsIn, openShare } from "../space-share-store.ts"
import { SHARED_SPACE_CARE } from "./instructions.ts"

/** Someone else's name, kept to one short line. */
const called = (name: string) =>
  name.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().slice(0, 60) || "Someone"

/**
 * Who else reads a shared Space, for an agent that opens it or a thread in
 * it: what it writes there leaves its own person's Worktable. Null for a
 * Space nobody shares.
 */
export function sharedSpaceNote(
  spaceId: string,
  identity: Pick<TokenIdentity, "principal">
): string | null {
  const share = openShare(spaceId)
  if (!share) return null
  const guest = guestIdOf(identity)
  const others = [
    ...(guest === null ? [] : [share.ownerName]),
    ...guestsIn(share).flatMap(({ id, name, status }) =>
      status === "joined" && id !== guest ? [name] : []
    ),
  ].map(called)
  const readers = others.length
    ? `This Space is shared with ${new Intl.ListFormat("en").format(others)}.`
    : "This Space is shared by a link, though nobody has joined yet."
  return `${readers} ${SHARED_SPACE_CARE}`
}
