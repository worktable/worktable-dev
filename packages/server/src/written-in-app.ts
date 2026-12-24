import type { TokenIdentity } from "./token-store.ts"

/**
 * A person wrote this in the app, not an agent or a connected app: the only
 * words Worktable quotes to an agent unasked.
 */
export function writtenInAppByPerson(
  identity: Pick<
    TokenIdentity,
    "agent" | "credentialClass" | "principal" | "through"
  >
): boolean {
  return (
    identity.principal.type === "human" &&
    !identity.agent &&
    !identity.through &&
    identity.credentialClass !== "resource"
  )
}
