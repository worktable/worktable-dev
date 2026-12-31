import { spaceLinkPath } from "@worktable/hosted-contract"
import {
  getHostedDocumentSharingConfig,
  type HostedDocumentSharingConfig,
} from "./hosted.ts"
import { getWorkspaceRoot } from "./workspace.ts"

let linked: { root: string; config: HostedDocumentSharingConfig } | null = null
export function setLinkedSharing(
  config: HostedDocumentSharingConfig | null
): void {
  linked = config ? { root: getWorkspaceRoot(), config } : null
}
export function getDocumentSharingConfig(): HostedDocumentSharingConfig | null {
  return (
    getHostedDocumentSharingConfig() ??
    (linked?.root === getWorkspaceRoot() ? linked.config : null)
  )
}

let guests: { root: string; origin: string; destinationId: string } | null =
  null

/** Kept while Cloud takes guests for this Worktable's Spaces; null when not. */
export function setLinkedSpaceGuests(
  address: { origin: string; destinationId: string } | null
): void {
  guests = address ? { root: getWorkspaceRoot(), ...address } : null
}

/** The link that opens a shared Space, or null while Spaces can't be shared. */
export function spaceShareLink(token: string): string | null {
  return guests?.root === getWorkspaceRoot()
    ? `${guests.origin}${spaceLinkPath(guests.destinationId, token)}`
    : null
}

export const canShareSpaces = (): boolean =>
  guests?.root === getWorkspaceRoot()
