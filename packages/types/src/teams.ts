export type TeamRole = "owner" | "admin" | "member"

export function isTeamRole(value: unknown): value is TeamRole {
  return value === "owner" || value === "admin" || value === "member"
}

/**
 * Owners and admins manage people, agents and every Space. Only owners pay,
 * delete the Worktable, and choose who the owners are.
 */
export function managesTeam(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin"
}

export type SpaceVisibility = "shared" | "restricted"
export type SpaceAccessLevel = "read" | "edit" | "manage"
/** Team-agent access to threads that belong to the Worktable, not a Space. */
export type WorktableThreadAccess = "none" | "read" | "edit"

export interface TeamMember {
  id: string
  userId: string
  actorId: string
  name: string
  email: string
  role: TeamRole
  /** Listed members only: may operate the machine (self-hosted). */
  operator?: boolean
}

export interface SpaceAccessGrant {
  subjectType: "member" | "agent"
  subjectId: string
  access: SpaceAccessLevel
}

export interface SpaceAccessPolicy {
  spaceId: string
  visibility: SpaceVisibility
  grants: SpaceAccessGrant[]
}

export interface TeamAgent {
  id: string
  actorId: string
  name: string
  platform: string
  ownership: "personal" | "team"
  memberId: string | null
  /** null follows the member; a list narrows personal-agent access. */
  spaceIds: string[] | null
  mode: "on-demand" | "always-on"
  active: boolean
  scopeCeiling: string[] | null
  icon: string | null
  /** Team agents only; personal agents follow their member unless narrowed. */
  worktableThreads: WorktableThreadAccess
  /**
   * When a member's agent asked to join, while it waits for an owner or
   * admin to approve it; null once it may work here.
   */
  joinRequestedAt: number | null
  /**
   * The most access its member may give it: what an owner or admin chose.
   * null when the member decides.
   */
  accessCap: string[] | null
}

export interface TeamStatus {
  enabled: boolean
  worktableId: string
  member: TeamMember | null
  operator: boolean
  policyRevision: number
}
