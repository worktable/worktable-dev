import type {
  ParticipantRef,
  Thread,
  ThreadActivity,
  ThreadLocation,
} from "@worktable/types"
import type { WorkspaceInfo } from "./api"

export function availableParticipantSelection(
  participants: ParticipantRef[],
  selectedId: string
): string {
  return participants.some((participant) => participant.id === selectedId)
    ? selectedId
    : ""
}

/** A draft for No one, where one left alone would be for the other person. */
export const CHOSE_NO_ONE = "none"

/**
 * Who a new thread in a shared Space is for unless changed: for a guest, the
 * person who shared it; for that person, their only guest.
 */
export function sharedSpacePerson(
  participants: ParticipantRef[],
  workspace: WorkspaceInfo | undefined,
  location: ThreadLocation
): string {
  if (workspace?.sharedSpace)
    return availableParticipantSelection(
      participants,
      workspace.presentations?.["local:owner"]?.id ?? ""
    )
  if (
    location.kind !== "space" ||
    !workspace?.sharedSpaces?.spaces[location.spaceId]
  )
    return ""
  const people = participants.filter(({ kind }) => kind === "human")
  return people.length === 1 ? people[0]!.id : ""
}

export function pendingHumanReplyTarget(
  thread: Thread,
  _activities: ThreadActivity[],
  viewerMemberId: string
): string | undefined {
  const viewer = thread.members.find((member) => member.id === viewerMemberId)
  if (viewer?.kind !== "human") return undefined
  const viewerIdentityIds = new Set(
    thread.identities
      .filter((identity) => identity.memberId === viewerMemberId)
      .map((identity) => identity.id)
  )
  return [...thread.messages].reverse().find((message) => {
    return (
      message.responseRequest?.status === "open" &&
      viewerIdentityIds.has(message.responseRequest.identityId)
    )
  })?.id
}
