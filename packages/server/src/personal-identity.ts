import type { Context } from "hono"
import type { TeamRole } from "@worktable/types"
import { adoptSignInPhoto, participantPhotoHash } from "./participant-photos.ts"
import { authRequired, canManageUserSettings } from "./auth.ts"
import { isHosted } from "./hosted.ts"
import { cachedParticipantForKey, participantKey } from "./participant-store.ts"
import { guestIdOf } from "./space-share-store.ts"
import { teamsEnabled } from "./team-database.ts"
import { canAccessSpace, teamMemberForIdentity } from "./team-policy.ts"

/**
 * The person whose own preferences this request may read and change: a team
 * member, or the owner of a Worktable without Teams. Agents never qualify.
 */
export function personalPreferencesKey(c: Context): string | null {
  const identity = c.get("identity")
  if (
    !identity ||
    identity.through ||
    identity.agent ||
    identity.principal.type !== "human"
  ) {
    return null
  }
  if (teamsEnabled()) {
    return teamMemberForIdentity(identity) ? participantKey(identity) : null
  }
  return canManageUserSettings(c) ? participantKey(identity) : null
}

/** The person reading, also where a chat app's panel reads for them. */
export function readerKey(c: Context): string | null {
  const identity = c.get("identity")
  if (!identity?.through) return personalPreferencesKey(c)
  return !teamsEnabled() || teamMemberForIdentity(identity)
    ? participantKey(identity)
    : null
}

export function canReadSpaceFor(c: Context): (spaceId: string) => boolean {
  const identity = c.get("identity")
  return (spaceId) => canAccessSpace(spaceId, "read", identity)
}

export interface PersonSummary {
  /** Their participant id where they have one, which Threads also show. */
  id: string
  name: string
  role: TeamRole
  /** How Activity names them as its actor, so it can say "You". */
  activityId: string
  /** How this person signs out here, or null when there is no session. */
  signOut: "team" | "cloud" | "password" | null
  /** Their photo, named by its content. */
  photo?: string
}

/** Who is using this Worktable, for the sidebar. */
export function personSummary(c: Context): PersonSummary | null {
  if (!readerKey(c)) return null
  const identity = c.get("identity")!
  const signOut = <T extends PersonSummary["signOut"]>(how: T) =>
    identity.through ? null : how
  const participant = cachedParticipantForKey(participantKey(identity))
  const member = teamsEnabled() ? teamMemberForIdentity(identity) : null
  const photo = participant ? participantPhotoHash(participant.id) : null
  // A Cloud sign-in's photo stands in until the person sets their own.
  if (participant && identity.picture) adoptSignInPhoto(participant.id, identity.picture)
  if (member) {
    return {
      ...(photo ? { photo } : {}),
      id: participant?.id ?? member.actorId,
      name: member.name,
      role: member.role,
      activityId: identity.principal.id,
      signOut: signOut(isHosted() ? "cloud" : "team"),
    }
  }
  const guest = guestIdOf(identity) !== null
  return {
    ...(photo ? { photo } : {}),
    id: participant?.id ?? identity.principal.id,
    name: guest
      ? identity.principal.displayName
      : (participant?.name ?? "Owner"),
    role: guest ? "member" : "owner",
    activityId: identity.principal.id,
    signOut: signOut(
      isHosted() ? "cloud" : authRequired() ? "password" : null
    ),
  }
}
