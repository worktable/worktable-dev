import {
  BILLING_HEADER,
  decodeTenantBilling,
  nextCloudPlan,
  type CloudPlanId,
  type PaidCloudPlanId,
  type TenantBilling,
} from "@worktable/hosted-contract"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { cameThroughGateway, gatewayAdmits, gatewaySecret, isHosted } from "./hosted.ts"
import { accessSnapshot } from "./team-access.ts"
import {
  currentTeamWorktable,
  refreshTeamStateForWrite,
  requireTeamDatabase,
  teamDatabasePath,
} from "./team-database.ts"
import { listTeamMembers } from "./team-members.ts"
import { setPlanStorageLimit } from "./storage-limit.ts"
import { TeamAccessError } from "./team-policy.ts"
import type { TeamRole } from "@worktable/types"

/**
 * The plan the gateway says this Worktable is on. Null off Cloud, and on any
 * request the gateway didn't admit, so nobody can claim a bigger plan.
 */
export function requestBilling(request: Request): TenantBilling | null {
  if (!isHosted() || !gatewaySecret() || !gatewayAdmits(request)) return null
  return decodeTenantBilling(request.headers.get(BILLING_HEADER))
}

let lastBillingHeader: string | null = null

/**
 * Take the plan's storage from a request the gateway admitted. The header is
 * the same on nearly every request, so it is decoded only when it changes.
 */
export function notePlanStorage(request: Request): void {
  if (!isHosted() || !gatewaySecret()) return
  const header = request.headers.get(BILLING_HEADER)
  if (!header || header === lastBillingHeader) return
  // Only with the gateway's secret: admission lets /health through without it.
  if (!cameThroughGateway(request)) return
  lastBillingHeader = header
  const bytes = decodeTenantBilling(header)?.storageLimitBytes
  if (bytes) setPlanStorageLimit(bytes)
}

function expiresAtMs(value: unknown): number {
  if (typeof value === "number") return value
  if (value instanceof Date) return value.getTime()
  return Date.parse(String(value))
}

/**
 * The people a plan holds: members and pending invitations that haven't
 * expired. Agents never count.
 */
export function peopleInWorktable(now = Date.now()): number {
  const worktable = currentTeamWorktable()
  if (!worktable) return 1
  const pending = requireTeamDatabase()
    .query<{ expiresAt: unknown }, [string]>(
      "SELECT expiresAt FROM invitation WHERE organizationId = ? AND status = 'pending'"
    )
    .all(worktable.organizationId)
    .filter((row) => expiresAtMs(row.expiresAt) > now).length
  return listTeamMembers().length + pending
}

export interface PlanRoom {
  plan: CloudPlanId
  limit: number | null
  used: number
  nextPlan: PaidCloudPlanId | null
  payerName: string | null
}

export function planRoom(billing: TenantBilling): PlanRoom {
  return {
    plan: billing.plan,
    limit: billing.peopleLimit,
    used: peopleInWorktable(),
    nextPlan: nextCloudPlan(billing.plan),
    payerName: billing.payer?.name || null,
  }
}

/** Inviting would take the Worktable past what its plan holds. */
export class PlanFullError extends Error {
  readonly code = "PLAN_FULL"
  readonly room: PlanRoom
  constructor(room: PlanRoom) {
    super("This Worktable's plan is full")
    this.room = room
  }
}

/** Refuse an invitation the plan has no room for. */
export function assertRoomForInvitation(billing: TenantBilling | null): void {
  if (!billing || billing.peopleLimit === null) return
  const room = planRoom(billing)
  if (room.used + 1 > billing.peopleLimit) throw new PlanFullError(room)
}

/**
 * Invite while no one else can add a person, counting after the wait, so two
 * invitations can't both take the last place. Joining holds the same lock.
 */
export function inviteWithinPlan<T>(
  billing: TenantBilling | null,
  invite: () => Promise<T>
): Promise<T> {
  return withCrossProcessLock(
    `${teamDatabasePath()}.members.lock`,
    { label: "Team invitation" },
    async () => {
      refreshTeamStateForWrite()
      assertRoomForInvitation(billing)
      return invite()
    }
  )
}

/**
 * Joining needs a place among the members. Pending invitations already hold
 * one, so this only refuses when the plan shrank after the invitation went out.
 * Check it while holding the members lock, so two joins can't both pass.
 */
export function assertRoomToJoin(billing: TenantBilling | null): void {
  if (!billing || billing.peopleLimit === null) return
  if (listTeamMembers().length + 1 > billing.peopleLimit)
    throw new PlanFullError(planRoom(billing))
}

/** Whether this member signs in as the person who pays for the Worktable. */
export function memberIsPayer(
  userId: string,
  billing: TenantBilling | null
): boolean {
  const subject = billing?.payer?.subject
  if (!subject) return false
  for (const [key, binding] of accessSnapshot()?.bindings ?? []) {
    if (binding.userId === userId && key.endsWith(`\0${subject}`)) return true
  }
  return false
}

/** The payer stays an owner until billing is handed over. */
export function assertPayerKeepsOwnership(
  userId: string,
  role: TeamRole | null,
  billing: TenantBilling | null
): void {
  if (role === "owner" || !memberIsPayer(userId, billing)) return
  throw new TeamAccessError(
    role === null
      ? "Hand over billing before removing the person who pays"
      : "Hand over billing before changing the role of the person who pays"
  )
}
