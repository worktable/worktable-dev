import { initialSpaceVisibility } from "./getting-started.ts"
import {
  beginTeamInitialization,
  finishTeamInitialization,
  recoverTeamInitialization,
  getInitialTeamOrganization,
} from "./team-initialization.ts"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { APIError } from "better-auth/api"
import {
  admitWorkspaceRequest,
  waitForWorkspaceAdmission,
  WRITE_ADMISSION_WAIT_MS,
} from "./workspace-request-lifecycle.ts"
import { ENV, type TenantBilling } from "@worktable/hosted-contract"
import type { TokenIdentity } from "./token-store.ts"
import {
  bindVerifiedCloudIdentity,
  cloudTeamSessionHeaders,
  getTeamAuth,
} from "./team-auth.ts"
import {
  currentTeamWorktable,
  advanceTeamPolicy,
  currentWorktableId,
  openTeamDatabase,
  refreshTeamStateForWrite,
  requireTeamDatabase,
  teamDatabasePath,
  writeTeamMarker,
} from "./team-database.ts"
import { withCrossProcessLock } from "./cross-process-lock.ts"
import { assertRoomToJoin } from "./hosted-billing.ts"
import {
  moveOwnerSetup,
  noteAgentPairedForSetup,
  setupKeyForIdentity,
  setupSummary,
} from "./personal-setup.ts"
import {
  DEFAULT_WORKSPACE_NAME,
  ensureWorkspaceManifest,
  getWorkspaceManifestPath,
  workspaceCacheKey,
  getWorkspaceRoot,
  writeWorkspaceManifest,
} from "./workspace.ts"
import { findTeamMember } from "./team-members.ts"
import {
  invitationLandingSpace,
  maskEmail,
  unavailableInvitation,
} from "./team-invitations.ts"
import { accessSnapshot } from "./team-access.ts"
import { identityForTeamMember } from "./team-identity.ts"
import { listSpaces } from "./store.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { isHosted } from "./hosted.ts"
import { installForSignInPrincipal } from "@worktable/types"
import { cloudInstallMembersEnabled } from "./oauth-jwt.ts"
import {
  completeInstall,
  pendingInstall,
  UNKNOWN_INSTALL_MESSAGE,
} from "./cloud-installs.ts"
import {
  bindTeamAgentCredential,
  createTeamAgent,
  updateTeamAgent,
  resolveTeamAgentCredential,
  MembershipRequiredError,
  TeamAccessError,
} from "./team-policy.ts"

let initializationHookForTests: (() => void) | null = null
export function setCloudTeamInitializationHookForTests(
  hook: (() => void) | null
): void {
  initializationHookForTests = hook
}

/**
 * An agent can connect and work before its owner first opens the Worktable,
 * which is when its team begins. That progress carries over to the owner, and
 * an agent that already connected has done what first-run setup asks for.
 */
async function carryOverEarlySetup(ownerKey: string): Promise<void> {
  await moveOwnerSetup(ownerKey)
  const manifest = ensureWorkspaceManifest()
  if (
    manifest.onboarding?.status === "pending" &&
    setupSummary(ownerKey).items["connect-agent"]
  )
    writeWorkspaceManifest({
      ...manifest,
      onboarding: {
        version: 1,
        status: "complete",
        completedAt: new Date().toISOString(),
      },
    })
}

/** The longest name a Worktable takes, as Settings allows. */
const CLOUD_NAME_MAX = 200

/**
 * A hosted Worktable still under the default name goes by the one Cloud gave
 * it, so an agent that connects before its owner first opens it reads the
 * right name. A name anyone chose stays: once its team begins, its owner
 * names it here, and Cloud learns the name from its team directory.
 */
export function adoptInitialName(): void {
  if (!isHosted()) return
  const name = process.env[ENV.INITIAL_NAME]?.trim()
  if (!name || name.length > CLOUD_NAME_MAX) return
  // Only an existing workspace: a missing one is recovery's to restore.
  if (!existsSync(getWorkspaceManifestPath())) return
  if (currentTeamWorktable()) return
  const manifest = ensureWorkspaceManifest()
  if (manifest.name === DEFAULT_WORKSPACE_NAME) writeWorkspaceManifest({ ...manifest, name })
}

/**
 * `enrollment` admits a verified non-member. `"deferred"` admits one without
 * binding their identity yet, for the acceptance route, which binds only
 * after the invitation is checked.
 */
export async function resolveVerifiedCloudMember(
  origin: string,
  proof: NonNullable<TokenIdentity["cloudIdentity"]>,
  enrollment: boolean | "deferred" = false,
  initialWorktableName?: string
): Promise<TokenIdentity | null> {
  if (!isHosted()) return null
  recoverTeamInitialization()
  if (!currentTeamWorktable()) {
    const release =
      admitWorkspaceRequest() ??
      ((await waitForWorkspaceAdmission("write", WRITE_ADMISSION_WAIT_MS))
        ? admitWorkspaceRequest()
        : null)
    if (!release)
      throw new APIError("SERVICE_UNAVAILABLE", {
        code: "WORKTABLE_BUSY",
        message: "Team setup is paused for a backup. Try again shortly.",
      })
    try {
      await withCrossProcessLock(
        `${teamDatabasePath()}.activation.lock`,
        { label: "Cloud Worktable" },
        async () => {
          openTeamDatabase(true)
          if (currentTeamWorktable()) return
          if (proof.subject !== process.env[ENV.OWNER_SUBJECT])
            throw new TeamAccessError(
              "The initial owner must open this Worktable first"
            )
          if (initialWorktableName)
            writeWorkspaceManifest({
              ...ensureWorkspaceManifest(),
              name: initialWorktableName,
            })
          const worktableId = currentWorktableId()
          const userId = await bindVerifiedCloudIdentity(origin, proof)
          beginTeamInitialization("cloud", userId)
          const { organizationId, ownerMemberId } =
            await getInitialTeamOrganization(origin, userId)
          const db = requireTeamDatabase()
          const spaces = await listSpaces()
          const actorId = `human:${randomUUID()}`
          try {
            db.transaction(() => {
              db.query(
                "INSERT INTO wt_worktables(id, organization_id, root_key) VALUES (?, ?, ?)"
              ).run(worktableId, organizationId, workspaceCacheKey())
              db.query(
                "INSERT INTO wt_actors(id, worktable_id, user_id, name, participant_key) VALUES (?, ?, ?, ?, ?)"
              ).run(
                actorId,
                worktableId,
                userId,
                proof.name,
                `principal:${actorId}`
              )
              db.query(
                "INSERT INTO wt_enrollments(id, worktable_id, user_id, actor_id, created_at) VALUES (?, ?, ?, ?, ?)"
              ).run(ownerMemberId, worktableId, userId, actorId, Date.now())
              for (const space of spaces)
                db.query(
                  "INSERT INTO wt_space_policy(worktable_id, space_id, visibility) VALUES (?, ?, ?)"
                ).run(worktableId, space.id, initialSpaceVisibility(space))
              writeTeamMarker(worktableId)
              initializationHookForTests?.()
            })()
            finishTeamInitialization()
          } catch (error) {
            recoverTeamInitialization()
            throw error
          }
          await carryOverEarlySetup(`principal:${actorId}`)
        }
      )
    } finally {
      release()
    }
  }
  const known = accessSnapshot()?.bindings.get(
    `${proof.issuer}\0${proof.subject}`
  )
  let binding: { user_id: string } | null = known
    ? { user_id: known.userId }
    : null
  // Most requests carry an unchanged identity: read it without the lock.
  const unchanged =
    known !== undefined &&
    known.email?.toLowerCase() === proof.email.toLowerCase() &&
    (!proof.companyId || proof.companyId === known.companyId)
  if (enrollment === "deferred" && !binding)
    return {
      user: `pending:${proof.subject}`,
      workspace: getWorkspaceRoot(),
      credentialClass: "browser",
      scopes: [],
      agent: null,
      principal: {
        id: `workos:${proof.subject}`,
        type: "human",
        displayName: proof.name,
      },
      cloudIdentity: proof,
    }
  if (enrollment === true || (binding && !unchanged)) {
    const release =
      admitWorkspaceRequest() ??
      ((await waitForWorkspaceAdmission("write", WRITE_ADMISSION_WAIT_MS))
        ? admitWorkspaceRequest()
        : null)
    if (!release)
      throw new APIError("SERVICE_UNAVAILABLE", {
        code: "WORKTABLE_BUSY",
        message: "Team sign-in is paused for a backup. Try again shortly.",
      })
    try {
      binding = { user_id: await bindVerifiedCloudIdentity(origin, proof) }
    } finally {
      release()
    }
  }
  if (!binding)
    throw new MembershipRequiredError(
      "You are not a member of this Worktable",
      proof.email
    )
  const member = findTeamMember(binding.user_id)
  if (member) return { ...identityForTeamMember(member), cloudIdentity: proof }
  if (!enrollment)
    throw new MembershipRequiredError(
      "You are no longer a member of this Worktable",
      proof.email
    )
  return {
    user: binding.user_id,
    workspace: getWorkspaceRoot(),
    credentialClass: "browser",
    scopes: [],
    agent: null,
    principal: {
      id: `workos:${proof.subject}`,
      type: "human",
      displayName: proof.name,
    },
    cloudIdentity: proof,
  }
}

/**
 * Only the invitation acceptance route admits an identified non-member. A
 * Cloud invitation is emailed to one address and only that verified address
 * can accept it; a forwarded link does not make someone else a member.
 */
export async function acceptCloudTeamInvitation(
  origin: string,
  proof: NonNullable<TokenIdentity["cloudIdentity"]>,
  invitationId: string,
  billing: TenantBilling | null
): Promise<{ spaceId?: string }> {
  return withCrossProcessLock(
    `${teamDatabasePath()}.members.lock`,
    { label: "Team invitation" },
    async () => {
      // Counted after the wait, so two people can't both take the last place.
      refreshTeamStateForWrite()
      assertRoomToJoin(billing)
      // Refuse an unusable invitation or a different address before this
      // identity is bound, so a wrong-account attempt leaves nothing behind.
      const db = requireTeamDatabase()
      const invitation = db
        .query<
          {
            email: string
            status: string
            expiresAt: number | string
            organizationId: string
          },
          [string]
        >(
          "SELECT email, status, expiresAt, organizationId FROM invitation WHERE id = ?"
        )
        .get(invitationId)
      const unavailable = unavailableInvitation(
        invitation &&
          invitation.organizationId === currentTeamWorktable()!.organizationId
          ? invitation
          : null
      )
      if (unavailable) throw unavailable
      if (invitation!.email.toLowerCase() !== proof.email.toLowerCase())
        throw new TeamAccessError(
          `This invitation is for ${maskEmail(invitation!.email)}. Sign in with that address to join.`,
          "INVITATION_EMAIL_MISMATCH"
        )
      const identity = await resolveVerifiedCloudMember(origin, proof, true)
      if (!identity) throw new TeamAccessError()
      const userId = identity.team?.userId ?? identity.user
      const auth = await getTeamAuth(origin)
      const headers = await cloudTeamSessionHeaders(auth, userId)
      db.query(
        "INSERT OR IGNORE INTO wt_invitation_recipients(worktable_id, invitation_id, invited_email, recipient_user_id) VALUES (?, ?, ?, ?)"
      ).run(currentTeamWorktable()!.id, invitationId, invitation!.email, userId)
      await auth.api.acceptInvitation({ headers, body: { invitationId } })
      db.query(
        "UPDATE wt_invitation_recipients SET recipient_user_id = ?, accepted_at = ? WHERE worktable_id = ? AND invitation_id = ?"
      ).run(userId, Date.now(), currentTeamWorktable()!.id, invitationId)
      const spaceId = invitationLandingSpace(invitationId, userId)
      return spaceId ? { spaceId } : {}
    }
  )
}

export function cloudTeamMemberForSubject(issuer: string, subject: string) {
  const binding = accessSnapshot()?.bindings.get(`${issuer}\0${subject}`)
  return binding ? findTeamMember(binding.userId) : null
}

/** Called only after resource-token signature, issuer and exact audience verification. */
export async function resolveCloudTeamAgentCredential(
  identity: TokenIdentity,
  issuer = process.env[ENV.AUTH_SERVER_URL]?.trim(),
  /** When the gateway saw this sign-in authorized again after a disconnect. */
  reauthorizedAt: number | null = null,
  /** The computer a coding agent at its own address was set up on. */
  machine: string | null = null
): Promise<TokenIdentity | null> {
  const existing = resolveTeamAgentCredential(identity)
  if (
    existing ||
    !currentTeamWorktable() ||
    identity.principal.type !== "agent"
  )
    return existing
  const authorizedBy = identity.principal.authorizedBy
  if (!issuer || !authorizedBy?.startsWith("workos:")) return null
  const member = cloudTeamMemberForSubject(
    issuer,
    authorizedBy.slice("workos:".length)
  )
  if (!member) return null
  return withCrossProcessLock(
    `${teamDatabasePath()}.agents.lock`,
    { label: "Cloud agent connection" },
    async () => {
      const current = resolveTeamAgentCredential(identity)
      if (current) return current
      const known = requireTeamDatabase()
        .query<
          {
            agent_id: string
            sponsor_member_id: string | null
            disconnected_at: number | null
          },
          [string]
        >(
          "SELECT agent_id, sponsor_member_id, disconnected_at FROM wt_agent_credentials WHERE credential_key = ?"
        )
        .get(identity.principal.id)
      if (known)
        return reconnectedAfterSignIn(identity, member.id, known, reauthorizedAt)
      const sponsor = identityForTeamMember(member)
      // At its own address, a coding agent is the agent its member added in
      // Settings, and nothing else.
      // At the shared install address, Cloud put the agent here.
      const installId =
        isHosted() && cloudInstallMembersEnabled() && !identity.routedInstall
          ? installForSignInPrincipal(identity.principal.id)
          : null
      const install = installId ? pendingInstall(installId) : null
      if (installId && install?.memberId !== member.id)
        throw new TeamAccessError(UNKNOWN_INSTALL_MESSAGE, "UNKNOWN_INSTALL")
      const agent = createTeamAgent(
        install
          ? { name: install.name, platform: install.platform, ownership: "personal" }
          : {
              name: identity.principal.displayName,
              platform: identity.agent ?? "agent",
              ownership: "personal",
            },
        sponsor
      )
      updateTeamAgent(agent.id, { scopeCeiling: identity.scopes }, sponsor)
      bindTeamAgentCredential(agent.id, identity.principal.id, sponsor, true)
      if (install) completeInstall(install.id, agent.id, machine)
      // An agent that signed in is connected, before it does anything else.
      await noteAgentPairedForSetup(setupKeyForIdentity(sponsor))
      // A request to join shows in Settings for owners and admins at once.
      if (agent.joinRequestedAt !== null)
        notifyWorkspaceChange({ type: "participants" })
      return resolveTeamAgentCredential(identity)
    }
  )
}

/**
 * Whether a member's own sign-in, disconnected earlier, may reconnect by
 * signing in again. Off unless WORKTABLE_AGENT_AUTO_RECONNECT is 1.
 */
export function agentAutoReconnectEnabled(): boolean {
  return process.env["WORKTABLE_AGENT_AUTO_RECONNECT"]?.trim() === "1"
}

/**
 * A member who disconnected their own agent and approved it again in the
 * browser gets it back on its next request. The gateway's fence proves the
 * approval: it revoked the old authorization at disconnect and reopens only
 * for a new one, so a refreshed old token never passes.
 */
function reconnectedAfterSignIn(
  identity: TokenIdentity,
  memberId: string,
  known: {
    agent_id: string
    sponsor_member_id: string | null
    disconnected_at: number | null
  },
  reauthorizedAt: number | null
): TokenIdentity | null {
  const disconnectedAt = known.disconnected_at
  if (
    !agentAutoReconnectEnabled() ||
    disconnectedAt === null ||
    reauthorizedAt === null ||
    reauthorizedAt < disconnectedAt ||
    (identity.credentialIssuedAt ?? 0) < disconnectedAt ||
    known.sponsor_member_id !== memberId
  )
    return null
  const db = requireTeamDatabase()
  const worktable = currentTeamWorktable()!
  // Only the member's own agent, still theirs.
  if (
    !db
      .query(
        "SELECT 1 FROM wt_agents WHERE id = ? AND worktable_id = ? AND ownership = 'personal' AND member_id = ?"
      )
      .get(known.agent_id, worktable.id, memberId)
  )
    return null
  db.transaction(() => {
    db.query("UPDATE wt_agents SET active = 1 WHERE id = ?").run(known.agent_id)
    db.query(
      "UPDATE wt_agent_credentials SET active = 1, minimum_issued_at = ?, disconnected_at = NULL WHERE credential_key = ?"
    ).run(disconnectedAt, identity.principal.id)
    advanceTeamPolicy(worktable.id)
  })()
  return resolveTeamAgentCredential(identity)
}
