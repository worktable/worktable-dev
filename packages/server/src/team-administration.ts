import type { TeamRole } from "@worktable/types"
import type { TokenIdentity } from "./token-store.ts"
import { cloudTeamSessionHeaders, getTeamAuth } from "./team-auth.ts"
import {
  currentTeamWorktable,
  refreshTeamStateForWrite,
  teamDatabasePath,
} from "./team-database.ts"
import { retirePasswordResets } from "./team-recovery.ts"
import { findTeamMemberById, listTeamMembers } from "./team-members.ts"
import {
  requireTeamHuman,
  requireTeamManager,
  TeamAccessError,
} from "./team-policy.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { isHosted } from "./hosted.ts"

export async function teamAdministrativeContext(
  origin: string,
  request: Request,
  identity: TokenIdentity
) {
  const member = requireTeamHuman(identity)
  const auth = await getTeamAuth(origin)
  const headers = isHosted()
    ? await cloudTeamSessionHeaders(auth, member.userId)
    : request.headers
  return { auth, headers, member, worktable: currentTeamWorktable()! }
}

/** Serialize ownership changes across processes, and recheck authority after waiting. */
export async function changeTeamMembership(
  origin: string,
  request: Request,
  identity: TokenIdentity,
  memberId: string,
  role: TeamRole | null
): Promise<void> {
  return withCrossProcessLock(
    `${teamDatabasePath()}.members.lock`,
    { label: "Team membership" },
    async () => {
      // Another process may have changed roles while this request waited.
      refreshTeamStateForWrite()
      const actor = requireTeamManager(identity)
      const member = findTeamMemberById(memberId)
      if (!member)
        throw new TeamAccessError("This person is no longer a member")
      // Admins manage everyone but the owners, and never make one.
      if (
        actor.role !== "owner" &&
        (member.role === "owner" || role === "owner")
      )
        throw new TeamAccessError("Only an owner can change the owners")
      if (
        member.role === "owner" &&
        role !== "owner" &&
        listTeamMembers().filter((item) => item.role === "owner").length === 1
      ) {
        throw new TeamAccessError("The Worktable must keep at least one owner")
      }
      const { auth, headers, worktable } = await teamAdministrativeContext(
        origin,
        request,
        identity
      )
      if (role === null)
        await auth.api.removeMember({
          headers,
          body: {
            organizationId: worktable.organizationId,
            memberIdOrEmail: memberId,
          },
        })
      else {
        // A new owner is recovered only from the machine.
        if (role === "owner") retirePasswordResets(member.userId)
        await auth.api.updateMemberRole({
          headers,
          body: { organizationId: worktable.organizationId, memberId, role },
        })
      }
    }
  )
}
