import { guestIdOf } from "./space-share-store.ts"
import type { TokenIdentity } from "./token-store.ts"

type Writer = Pick<
  TokenIdentity,
  "agent" | "credentialClass" | "principal" | "through"
>

/**
 * A person wrote this in the app, not an agent or a connected app: the only
 * words Worktable quotes to an agent unasked. A guest of a shared Space isn't
 * one of them: their words wait until the owner's agent opens them.
 */
export function writtenInAppByPerson(identity: Writer): boolean {
  return (
    identity.principal.type === "human" &&
    !identity.agent &&
    !identity.through &&
    identity.credentialClass !== "resource"
  )
}

/**
 * A person is reading and answering in the app itself. That is also a guest
 * on their page, who works through nobody but themselves.
 */
export function personInApp(identity: Writer): boolean {
  return writtenInAppByPerson(identity) || isGuestPage(identity)
}

/** A guest of a shared Space on their page, not one of their agents. */
export function isGuestPage(
  identity: Pick<TokenIdentity, "principal" | "through">
): boolean {
  return (
    identity.principal.type === "human" &&
    guestIdOf(identity) !== null &&
    identity.through?.principal.id === identity.principal.id
  )
}
