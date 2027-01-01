import { workspaceCacheKey } from "./workspace.ts"
import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import type {
  SpaceAccessGrant,
  SpaceAccessLevel,
  SpaceAccessPolicy,
  TeamAgent,
  TeamMember,
  WorktableThreadAccess,
} from "@worktable/types"
import { managesTeam } from "@worktable/types"
import { hasScope, type TokenIdentity } from "./token-store.ts"
import { currentScopesForStored } from "@worktable/types/agent-connections"
import {
  advanceTeamPolicy,
  currentTeamWorktable,
  requireTeamDatabase,
  openTeamDatabase,
  TeamStateError,
  teamRequestMemo,
} from "./team-database.ts"
import { findTeamMemberById } from "./team-members.ts"
import {
  accessSnapshot,
  grantedLevel,
  levelAtLeast,
  memberLevel,
  spaceInventory,
  teamCredentialAccepted,
} from "./team-access.ts"
import { localSpaceLimit } from "./local-agent-spaces.ts"
import { guestIdOf, guestSpace, openShare } from "./space-share-store.ts"

export class TeamAccessError extends Error {
  readonly code: string
  constructor(
    message = "You do not have access to this resource",
    code = "FORBIDDEN"
  ) {
    super(message)
    this.name = "TeamAccessError"
    this.code = code
  }
}

/** The signed-in account is not a member. Its own email says which it is. */
export class MembershipRequiredError extends TeamAccessError {
  readonly email: string
  constructor(message: string, email: string) {
    super(message, "MEMBERSHIP_REQUIRED")
    this.email = email
  }
}

/** A guest whose Space is no longer shared with them. */
export class SpaceShareEndedError extends TeamAccessError {
  constructor() {
    super("This Space is no longer shared with you.", "SPACE_SHARE_ENDED")
  }
}

const requestIdentity = new AsyncLocalStorage<TokenIdentity>()
const levels: Record<SpaceAccessLevel, number> = { read: 1, edit: 2, manage: 3 }

// ---- Link visitors --------------------------------------------------------
//
// Someone holding a share link has no identity. Everywhere else, no identity
// means trusted internal work, so a visitor must never look like that. Inside
// runAsLinkVisitor every check in this file says no, in solo and Teams mode
// alike and whatever identity a caller passes. The one exception is reading
// the link's own Space inside withLinkGrantRead, which only the link grant
// engine opens. Members pay one lookup per check.

interface LinkVisitorScope {
  /** The Space the grant engine is reading for the link, if any. */
  readonly grantRead: string | null
}

const linkVisitor = new AsyncLocalStorage<LinkVisitorScope>()
const OUTSIDE_GRANT: LinkVisitorScope = Object.freeze({ grantRead: null })

/** Runs a share link visitor's request: no identity, and every check fails closed. */
export function runAsLinkVisitor<T>(action: () => T): T {
  return requestIdentity.exit(() => linkVisitor.run(OUTSIDE_GRANT, action))
}

/**
 * Lets a link visitor's request read one Space: the link's own, for the
 * grant engine. Only that engine calls this; it widens nothing outside a
 * visitor's request.
 */
export function withLinkGrantRead<T>(spaceId: string, action: () => T): T {
  if (!linkVisitor.getStore())
    throw new Error("withLinkGrantRead runs only inside runAsLinkVisitor")
  if (!isSpaceIdShape(spaceId)) throw new TeamAccessError()
  return linkVisitor.run(Object.freeze({ grantRead: spaceId }), action)
}

function isSpaceIdShape(spaceId: string): boolean {
  return (
    Boolean(spaceId) &&
    spaceId !== "." &&
    spaceId !== ".." &&
    !/[\\/\0]/.test(spaceId)
  )
}

// ---- Guests of a shared Space ---------------------------------------------
//
// Without Teams, everyone with an identity is the owner or the owner's agent,
// so the checks below say yes to them. A guest isn't: they and their agents
// (space-share-store.ts) reach the one Space shared with them, never manage
// it, and see nothing outside it. Asked first by every check.

/** The Space a guest works in, null when out of it; undefined for anyone else. */
function guestAccess(identity: TokenIdentity): string | null | undefined {
  const guest = guestIdOf(identity)
  if (guest === null) return undefined
  // Guests exist only on a Worktable without Teams.
  return currentTeamWorktable() ? null : guestSpace(guest)
}

/** Whether this is a guest of a shared Space, or one of their agents. */
export function isSpaceGuest(
  identity: Parameters<typeof guestIdOf>[0] | undefined = currentRequestIdentity()
): boolean {
  return identity !== undefined && guestIdOf(identity) !== null
}

/**
 * When the history the reader may see begins, in epoch ms: a guest sees what
 * a Space held from the day it was shared, never what was taken out before.
 * Asked by the readers of kept versions and Record changes themselves.
 */
export function historyStart(spaceId: string): number {
  if (!isSpaceGuest()) return -Infinity
  const share = openShare(spaceId)
  return share ? Date.parse(share.createdAt) : Infinity
}

export function runWithTeamIdentity<T>(
  identity: TokenIdentity,
  action: () => T
): T {
  // A visitor's request can't take on anyone's identity.
  if (linkVisitor.getStore()) throw new TeamAccessError()
  return requestIdentity.run(identity, action)
}

/** Used only by trusted catalog/background work; outgoing results still require policy. */
export function runWithoutTeamIdentity<T>(action: () => T): T {
  return requestIdentity.exit(action)
}

export function currentRequestIdentity(): TokenIdentity | undefined {
  return requestIdentity.getStore()
}

interface SessionRow {
  userId: string
  expiresAt: number | string
}

function sessionMemoKey(sessionId: string): string {
  return `session:${sessionId}`
}

/** The session Better Auth just verified stands for the rest of this request. */
export function noteVerifiedTeamSession(
  sessionId: string,
  userId: string,
  expiresAt: Date
): void {
  teamRequestMemo<SessionRow | null>(sessionMemoKey(sessionId), () => ({
    userId,
    expiresAt: expiresAt.getTime(),
  }))
}

export function teamMemberForIdentity(
  identity: TokenIdentity
): TeamMember | null {
  if (linkVisitor.getStore()) return null
  const worktable = currentTeamWorktable()
  if (
    !worktable ||
    identity.team?.worktableId !== worktable.id ||
    identity.principal.type !== "human" ||
    !identity.team.memberId
  )
    return null
  // Working through an agent ends with the agent's own access.
  if (identity.through && !teamAgentForIdentity(identity.through)) return null
  if (identity.sessionId) {
    const sessionId = identity.sessionId
    // Sign-out removes the row without moving the policy revision, so the
    // session is read directly: once per request, or per turn on sockets.
    const session = teamRequestMemo(sessionMemoKey(sessionId), () =>
      requireTeamDatabase()
        .query<
          SessionRow,
          [string]
        >("SELECT userId, expiresAt FROM session WHERE id = ?")
        .get(sessionId)
    )
    const expiresAt = session
      ? typeof session.expiresAt === "number"
        ? session.expiresAt
        : Date.parse(session.expiresAt)
      : 0
    if (
      !session ||
      session.userId !== identity.team.userId ||
      !Number.isFinite(expiresAt) ||
      expiresAt <= Date.now()
    )
      return null
  }
  const member = findTeamMemberById(identity.team.memberId)
  return member &&
    member.userId === identity.team.userId &&
    member.actorId === identity.principal.id
    ? member
    : null
}

interface AgentRow {
  id: string
  actor_id: string
  participant_key: string
  name: string
  platform: string
  ownership: "personal" | "team"
  member_id: string | null
  space_ids: string | null
  mode: "on-demand" | "always-on"
  active: number
  scope_ceiling: string | null
  icon: string | null
  worktable_threads: WorktableThreadAccess
  join_requested_at: number | null
  access_cap: string | null
}

function parseAgent(row: AgentRow): TeamAgent {
  let spaceIds: string[] | null = null
  if (row.space_ids !== null) {
    const value: unknown = JSON.parse(row.space_ids)
    if (!Array.isArray(value) || value.some((id) => typeof id !== "string"))
      throw new TeamAccessError()
    spaceIds = value
  }
  return {
    id: row.id,
    actorId: row.actor_id,
    name: row.name,
    platform: row.platform,
    ownership: row.ownership,
    memberId: row.member_id,
    spaceIds,
    active: row.active === 1,
    mode: row.mode,
    scopeCeiling: teamScopeCeiling(row.scope_ceiling),
    icon: row.icon,
    worktableThreads: row.worktable_threads ?? "none",
    joinRequestedAt: row.join_requested_at ?? null,
    accessCap: teamScopeCeiling(row.access_cap ?? null),
  }
}

/**
 * A team agent's stored ceiling as it applies now: a ceiling made from a
 * choice of access follows the access groups as they stand today.
 */
export function teamScopeCeiling(stored: string | null): string[] | null {
  return stored === null
    ? null
    : currentScopesForStored(JSON.parse(stored) as string[])
}

export function teamAgentForIdentity(
  identity: TokenIdentity
): TeamAgent | null {
  return agentForIdentity(identity, false)
}

/**
 * The agent behind an identity, as it stands now: one that may work here, or
 * with `waiting`, one that still waits for approval.
 */
function agentForIdentity(
  identity: TokenIdentity,
  waiting: boolean
): TeamAgent | null {
  if (linkVisitor.getStore()) return null
  const worktable = currentTeamWorktable()
  if (
    !worktable ||
    identity.principal.type !== "agent" ||
    identity.team?.worktableId !== worktable.id ||
    !identity.team.agentId
  )
    return null
  const current = accessSnapshot()!
  const row = current.agents.get(identity.team.agentId)
  if (
    !row ||
    row.active !== 1 ||
    (row.join_requested_at !== null) !== waiting ||
    row.actor_id !== identity.principal.id
  )
    return null
  if (!identity.team.credentialKey) return null
  const credential = current.credentials.get(identity.team.credentialKey)
  if (
    !credential ||
    !credential.active ||
    credential.agentId !== identity.team.agentId ||
    (credential.sponsorMemberId &&
      !current.members.has(credential.sponsorMemberId)) ||
    (credential.minimumIssuedAt > 0 &&
      (identity.credentialIssuedAt ?? 0) < credential.minimumIssuedAt)
  )
    return null
  const agent = parseAgent(row)
  if (
    agent.scopeCeiling !== null &&
    identity.scopes.some((scope) => !hasScope(agent.scopeCeiling!, scope))
  )
    return null
  if (
    agent.ownership === "personal" &&
    (!agent.memberId || !findTeamMemberById(agent.memberId))
  )
    return null
  return agent
}

/** Background delivery eligibility; callers still check the agent's location grants. */
export function teamAgentForParticipantKey(key: string): TeamAgent | null {
  if (linkVisitor.getStore() || !currentTeamWorktable()) return null
  const snapshot = accessSnapshot()!
  const row = [...snapshot.agents.values()].find(
    (agent) => agent.participant_key === key
  )
  if (!row || row.active !== 1 || row.join_requested_at !== null) return null
  const agent = parseAgent(row)
  if (
    agent.ownership === "personal" &&
    (!agent.memberId || !findTeamMemberById(agent.memberId))
  )
    return null
  if (
    ![...snapshot.credentials.values()].some(
      (credential) =>
        credential.active &&
        credential.agentId === agent.id &&
        (!credential.sponsorMemberId ||
          snapshot.members.has(credential.sponsorMemberId))
    )
  )
    return null
  return agent
}

/**
 * Whether an identity is a current member or agent here. An agent waiting
 * for approval is refused with join_pending, except where `waiting` lets it
 * through: the MCP endpoint, whose tools then tell it so in their answers.
 */
export function assertCurrentTeamIdentity(
  identity: TokenIdentity,
  { waiting = false }: { waiting?: boolean } = {}
): void {
  if (linkVisitor.getStore()) throw new TeamAccessError()
  if (guestAccess(identity) === null) throw new SpaceShareEndedError()
  if (!currentTeamWorktable() || identity.operatorVerification) return
  if (
    identity.credentialExpiresAt !== undefined &&
    identity.credentialExpiresAt <= Date.now()
  )
    throw new TeamAccessError("The connection has expired")
  if (teamMemberForIdentity(identity) || teamAgentForIdentity(identity)) return
  if (isJoinPending(identity) && agentForIdentity(identity, true)) {
    if (waiting) return
    throw new TeamAccessError(JOIN_PENDING_MESSAGE, "join_pending")
  }
  throw new TeamAccessError("Worktable membership is required")
}

export function requireTeamHuman(identity: TokenIdentity): TeamMember {
  const member = identity.through ? null : teamMemberForIdentity(identity)
  if (!member)
    throw new TeamAccessError("A human member must perform this action")
  return member
}

/** Billing, deleting the Worktable and choosing its owners. */
export function requireTeamOwner(identity: TokenIdentity): TeamMember {
  const member = requireTeamHuman(identity)
  if (member.role !== "owner")
    throw new TeamAccessError("A Worktable owner must perform this action")
  return member
}

/** Everything else an owner does: people, agents and every Space. */
export function requireTeamManager(identity: TokenIdentity): TeamMember {
  const member = requireTeamHuman(identity)
  if (!managesTeam(member.role))
    throw new TeamAccessError("A Worktable owner or admin must perform this action")
  return member
}

function subjectGrant(
  spaceId: string,
  subjectType: "member" | "agent",
  subjectId: string
): SpaceAccessLevel | null {
  return grantedLevel(accessSnapshot()!, spaceId, subjectType, subjectId)
}

function memberHasSpaceAccess(
  member: TeamMember,
  spaceId: string,
  access: SpaceAccessLevel
): boolean {
  if (managesTeam(member.role)) return true
  return levelAtLeast(memberLevel(accessSnapshot()!, member, spaceId), access)
}

/** With no external request context, filesystem/catalog work remains trusted internal work. */
export function canAccessSpace(
  spaceId: string,
  access: SpaceAccessLevel = "read",
  identity = currentRequestIdentity()
): boolean {
  const visitor = linkVisitor.getStore()
  if (visitor) return access === "read" && visitor.grantRead === spaceId
  if (!identity) return true
  const guest = guestAccess(identity)
  if (guest !== undefined) return access !== "manage" && guest === spaceId
  // A person working through an agent: both must have access, and managing a
  // Space stays with the person alone.
  if (identity.through) {
    const { through, ...person } = identity
    return (
      access !== "manage" &&
      canAccessSpace(spaceId, access, person) &&
      canAccessSpace(spaceId, access, through)
    )
  }
  if (!currentTeamWorktable()) {
    // Without Teams, an agent its owner limited works only in its Spaces,
    // and never manages one.
    const limit = localSpaceLimit(identity)
    return !limit || (access !== "manage" && limit.has(spaceId))
  }
  if (!isSpaceIdShape(spaceId)) return false
  if (identity.operatorVerification) return access === "read"
  const member = teamMemberForIdentity(identity)
  if (member) return memberHasSpaceAccess(member, spaceId, access)
  const agent = teamAgentForIdentity(identity)
  if (!agent || access === "manage") return false
  return teamAgentHasSpaceAccess(agent, spaceId, access)
}

/** Catalog eligibility uses the same grants; requests additionally require a live credential. */
export function teamAgentHasSpaceAccess(
  agent: Pick<TeamAgent, "id" | "ownership" | "memberId" | "spaceIds">,
  spaceId: string,
  access: "read" | "edit"
): boolean {
  if (linkVisitor.getStore()) return false
  if (agent.ownership === "personal") {
    if (agent.spaceIds !== null && !agent.spaceIds.includes(spaceId))
      return false
    const owner = agent.memberId ? findTeamMemberById(agent.memberId) : null
    return owner !== null && memberHasSpaceAccess(owner, spaceId, access)
  }
  const granted = subjectGrant(spaceId, "agent", agent.id)
  return granted !== null && levels[granted] >= levels[access]
}

/** A personal agent follows its member unless narrowed to some Spaces. */
export function agentWorktableThreadAccess(
  agent: Pick<TeamAgent, "ownership" | "spaceIds" | "worktableThreads">
): WorktableThreadAccess {
  if (linkVisitor.getStore()) return "none"
  if (agent.ownership === "personal")
    return agent.spaceIds === null ? "edit" : "none"
  return agent.worktableThreads
}

/**
 * Threads outside every Space: all members, and agents granted them. Without
 * Teams, every agent keeps them, a limited one too; a guest never has them.
 */
export function canAccessWorktableThreads(
  access: "read" | "edit" = "read",
  identity = currentRequestIdentity()
): boolean {
  if (linkVisitor.getStore()) return false
  if (identity && isSpaceGuest(identity)) return false
  if (!currentTeamWorktable() || !identity) return true
  if (identity.operatorVerification) return access === "read"
  if (identity.through && !canAccessWorktableThreads(access, identity.through))
    return false
  if (teamMemberForIdentity(identity)) return true
  const agent = teamAgentForIdentity(identity)
  if (!agent) return false
  const level = agentWorktableThreadAccess(agent)
  return level !== "none" && levels[level] >= levels[access]
}

/** Spaces this identity may read, or null when it may read every Space. */
export function readableSpaceIds(
  identity = currentRequestIdentity()
): string[] | null {
  if (linkVisitor.getStore()) return []
  if (!identity) return null
  const guest = guestAccess(identity)
  if (guest !== undefined) return guest === null ? [] : [guest]
  if (!currentTeamWorktable()) {
    const limit = localSpaceLimit(identity.through ?? identity)
    return limit ? [...limit] : null
  }
  if (identity.through)
    return spaceInventory().ids.filter((spaceId) =>
      canAccessSpace(spaceId, "read", identity)
    )
  if (managesTeam(teamMemberForIdentity(identity)?.role)) return null
  return spaceInventory().ids.filter((spaceId) =>
    canAccessSpace(spaceId, "read", identity)
  )
}

export function assertWorktableThreadAccess(
  access: "read" | "edit" = "read",
  identity = currentRequestIdentity()
): void {
  if (!canAccessWorktableThreads(access, identity)) throw new TeamAccessError()
}

/**
 * The Space access writing a comment or a reply needs. A person may comment
 * on what they can read; an agent's comments are writes like any other.
 */
export function commentAccess(
  identity = currentRequestIdentity()
): "read" | "edit" {
  return identity && !identity.through && teamMemberForIdentity(identity)
    ? "read"
    : "edit"
}

export function assertSpaceAccess(
  spaceId: string,
  access: SpaceAccessLevel = "read",
  identity = currentRequestIdentity()
): void {
  if (!canAccessSpace(spaceId, access, identity)) throw new TeamAccessError()
}

/**
 * Without Teams, any agent may create a Space; one its owner limited gets the
 * new Space added to its list (`addCreatedSpaceToAgentLimit`).
 */
export function canCreateTeamSpace(
  identity = currentRequestIdentity()
): boolean {
  if (linkVisitor.getStore()) return false
  if (identity && isSpaceGuest(identity)) return false
  if (!currentTeamWorktable() || !identity) return true
  if (identity.through || !hasScope(identity.scopes, "docs:write")) return false
  if (teamMemberForIdentity(identity)) return true
  const agent = teamAgentForIdentity(identity)
  return Boolean(agent?.ownership === "personal" && agent.spaceIds === null)
}

export function registerTeamSpace(spaceId: string, existing = false): boolean {
  if (linkVisitor.getStore()) throw new TeamAccessError()
  const worktable = currentTeamWorktable()
  if (!worktable) return false
  const db = requireTeamDatabase()
  const identity = currentRequestIdentity()
  const human = identity ? teamMemberForIdentity(identity) : null
  const agent = identity ? teamAgentForIdentity(identity) : null
  return db.transaction(() => {
    const added = db
      .query(
        "INSERT OR IGNORE INTO wt_space_policy(worktable_id, space_id, visibility) VALUES (?, ?, ?)"
      )
      .run(
        worktable.id,
        spaceId,
        existing || !identity ? "restricted" : "shared"
      )
    if (!added.changes) return false
    const managerId =
      human?.id ?? (agent?.ownership === "personal" ? agent.memberId : null)
    if (managerId)
      db.query(
        "INSERT INTO wt_space_grants(worktable_id, space_id, subject_type, subject_id, access) VALUES (?, ?, 'member', ?, 'manage')"
      ).run(worktable.id, spaceId, managerId)
    if (agent?.ownership === "team")
      db.query(
        "INSERT INTO wt_space_grants(worktable_id, space_id, subject_type, subject_id, access) VALUES (?, ?, 'agent', ?, 'edit')"
      ).run(worktable.id, spaceId, agent.id)
    advanceTeamPolicy(worktable.id)
    return true
  })()
}

/** Content-only replacement keeps people, but new content needs new grants. */
function resetTeamSpacePolicyRows(worktableId: string): void {
  const db = requireTeamDatabase()
  db.transaction(() => {
    db.query("DELETE FROM wt_space_grants WHERE worktable_id = ?").run(
      worktableId
    )
    db.query("DELETE FROM wt_space_policy WHERE worktable_id = ?").run(
      worktableId
    )
    // A pending invitation must never reach a Space that replaced its own.
    db.query(
      "UPDATE wt_invitation_details SET start_space_id = NULL WHERE worktable_id = ?"
    ).run(worktableId)
    db.query(
      "DELETE FROM wt_config WHERE key = 'content-policy-reset' AND value = ?"
    ).run(worktableId)
    advanceTeamPolicy(worktableId)
  })()
}

export function resetTeamSpacePoliciesAfterContentReplacement(): void {
  const worktable = currentTeamWorktable()
  if (worktable) resetTeamSpacePolicyRows(worktable.id)
}

/** Record the reset before publishing a restored root, so crash recovery can finish it. */
export function prepareTeamSpacePolicyResetForMissingRootRecovery(
  worktableId: string
): void {
  const db = openTeamDatabase()
  if (!db) {
    currentTeamWorktable()
    return
  }
  const worktable = db
    .query<
      { id: string },
      [string]
    >("SELECT id FROM wt_worktables WHERE root_key = ?")
    .get(workspaceCacheKey())
  if (!worktable) {
    currentTeamWorktable()
    return
  }
  if (worktable.id !== worktableId)
    throw new TeamStateError("Recovery belongs to another Worktable")
  db.query(
    "INSERT INTO wt_config(key, value) VALUES ('content-policy-reset', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(worktable.id)
}

export function finalizePendingTeamSpacePolicyReset(): void {
  const db = openTeamDatabase()
  const pending = db
    ?.query<
      { value: string },
      []
    >("SELECT value FROM wt_config WHERE key = 'content-policy-reset'")
    .get()
  if (!pending) return
  const worktable = currentTeamWorktable()
  if (!worktable || worktable.id !== pending.value)
    throw new TeamStateError("Content recovery belongs to another Worktable")
  resetTeamSpacePolicyRows(worktable.id)
}

export function retireTeamSpacePolicy(spaceId: string): void {
  const worktable = currentTeamWorktable()
  if (!worktable) return
  const db = requireTeamDatabase()
  db.transaction(() => {
    db.query(
      "DELETE FROM wt_space_grants WHERE worktable_id = ? AND space_id = ?"
    ).run(worktable.id, spaceId)
    db.query(
      "DELETE FROM wt_space_policy WHERE worktable_id = ? AND space_id = ?"
    ).run(worktable.id, spaceId)
    db.query(
      "UPDATE wt_invitation_details SET start_space_id = NULL WHERE worktable_id = ? AND start_space_id = ?"
    ).run(worktable.id, spaceId)
    advanceTeamPolicy(worktable.id)
  })()
}

export function getSpaceAccessPolicy(spaceId: string): SpaceAccessPolicy {
  assertSpaceAccess(spaceId, "manage")
  const worktable = currentTeamWorktable()
  if (!worktable)
    throw new TeamAccessError("Enable Teams before managing Space access")
  const db = requireTeamDatabase()
  const visibility =
    db
      .query<
        { visibility: "shared" | "restricted" },
        [string, string]
      >("SELECT visibility FROM wt_space_policy WHERE worktable_id = ? AND space_id = ?")
      .get(worktable.id, spaceId)?.visibility ?? "restricted"
  const grants = db
    .query<SpaceAccessGrant, [string, string]>(
      `
    SELECT subject_type AS subjectType, subject_id AS subjectId, access FROM wt_space_grants
    WHERE worktable_id = ? AND space_id = ? ORDER BY subject_type, subject_id
  `
    )
    .all(worktable.id, spaceId)
  return { spaceId, visibility, grants }
}

export function setSpaceAccessPolicy(
  policy: SpaceAccessPolicy,
  identity: TokenIdentity
): void {
  requireTeamHuman(identity)
  assertSpaceAccess(policy.spaceId, "manage", identity)
  const worktable = currentTeamWorktable()!
  for (const grant of policy.grants) {
    if (!(grant.access in levels))
      throw new TeamAccessError("Invalid Space permission")
    if (grant.subjectType === "member") {
      if (!findTeamMemberById(grant.subjectId))
        throw new TeamAccessError("Unknown member")
    } else {
      const target = requireTeamDatabase()
        .query<
          { id: string },
          [string, string]
        >("SELECT id FROM wt_agents WHERE worktable_id = ? AND id = ? AND ownership = 'team' AND active = 1")
        .get(worktable.id, grant.subjectId)
      if (!target || grant.access === "manage")
        throw new TeamAccessError(
          "Unknown team agent or invalid agent permission"
        )
    }
  }
  const db = requireTeamDatabase()
  db.transaction(() => {
    db.query(
      "INSERT INTO wt_space_policy(worktable_id, space_id, visibility) VALUES (?, ?, ?) ON CONFLICT(worktable_id, space_id) DO UPDATE SET visibility = excluded.visibility"
    ).run(worktable.id, policy.spaceId, policy.visibility)
    db.query(
      "DELETE FROM wt_space_grants WHERE worktable_id = ? AND space_id = ?"
    ).run(worktable.id, policy.spaceId)
    for (const grant of policy.grants)
      db.query(
        "INSERT INTO wt_space_grants(worktable_id, space_id, subject_type, subject_id, access) VALUES (?, ?, ?, ?, ?)"
      ).run(
        worktable.id,
        policy.spaceId,
        grant.subjectType,
        grant.subjectId,
        grant.access
      )
    advanceTeamPolicy(worktable.id)
  })()
}

export function createTeamAgent(
  input: Pick<TeamAgent, "name" | "platform" | "ownership">,
  identity: TokenIdentity
): TeamAgent {
  const member =
    input.ownership === "team"
      ? requireTeamManager(identity)
      : requireTeamHuman(identity)
  const worktable = currentTeamWorktable()!
  const agent: TeamAgent = {
    ...input,
    id: `agt_${randomUUID()}`,
    actorId: `agent:${randomUUID()}`,
    memberId: input.ownership === "personal" ? member.id : null,
    spaceIds: null,
    active: true,
    mode: "on-demand",
    scopeCeiling: null,
    icon: null,
    worktableThreads: "none",
    // A member's own agent waits for an owner or admin, who would approve
    // their own agents anyway.
    joinRequestedAt:
      input.ownership === "personal" && !managesTeam(member.role)
        ? Date.now()
        : null,
    accessCap: null,
  }
  requireTeamDatabase()
    .query(
      "INSERT INTO wt_agents(id, worktable_id, actor_id, participant_key, name, platform, ownership, member_id, join_requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      agent.id,
      worktable.id,
      agent.actorId,
      `principal:${agent.actorId}`,
      agent.name,
      agent.platform,
      agent.ownership,
      agent.memberId,
      agent.joinRequestedAt
    )
  advanceTeamPolicy(worktable.id)
  return agent
}

export function listTeamAgents(identity: TokenIdentity): TeamAgent[] {
  const member = requireTeamHuman(identity)
  const current = accessSnapshot()!
  const rows = current.agentOrder.map((id) => current.agents.get(id)!)
  return rows
    .filter(
      (row) =>
        managesTeam(member.role) ||
        row.ownership === "team" ||
        row.member_id === member.id
    )
    .map(parseAgent)
}

export function bindTeamAgentCredential(
  agentId: string,
  credentialKey: string,
  identity: TokenIdentity,
  dependsOnMember = false
): void {
  const member = requireTeamHuman(identity)
  const worktable = currentTeamWorktable()!
  const db = requireTeamDatabase()
  const agent = db
    .query<
      AgentRow,
      [string, string]
    >("SELECT * FROM wt_agents WHERE worktable_id = ? AND id = ? AND active = 1")
    .get(worktable.id, agentId)
  if (
    !agent ||
    (agent.ownership === "personal"
      ? agent.member_id !== member.id
      : !managesTeam(member.role))
  ) {
    throw new TeamAccessError("You cannot connect this agent")
  }
  const existing = db
    .query<
      { agent_id: string },
      [string]
    >("SELECT agent_id FROM wt_agent_credentials WHERE credential_key = ?")
    .get(credentialKey)
  if (existing && existing.agent_id !== agentId)
    throw new TeamAccessError(
      "This credential already belongs to another agent"
    )
  db.query(
    "INSERT INTO wt_agent_credentials(credential_key, agent_id, sponsor_member_id) VALUES (?, ?, ?) ON CONFLICT(credential_key) DO UPDATE SET active = 1, sponsor_member_id = excluded.sponsor_member_id"
  ).run(
    credentialKey,
    agentId,
    dependsOnMember || agent.ownership === "personal" ? member.id : null
  )
  advanceTeamPolicy(worktable.id)
}

export function resolveTeamAgentCredential(
  identity: TokenIdentity
): TokenIdentity | null {
  if (linkVisitor.getStore()) return null
  const worktable = currentTeamWorktable()
  if (!worktable) return identity
  const current = accessSnapshot()!
  if (
    !teamCredentialAccepted(
      current,
      identity.principal.id,
      identity.credentialIssuedAt ?? 0
    )
  )
    return null
  const binding = current.credentials.get(identity.principal.id)!
  const credential = current.agents.get(binding.agentId)!
  const agent = parseAgent(credential)
  // An agent waiting for approval is known, so it can be told it waits,
  // but may do nothing: no scopes, and every check that names it says no.
  const waiting = agent.joinRequestedAt !== null
  return {
    ...identity,
    user: agent.memberId ?? "team",
    agent: agent.platform,
    scopes: waiting
      ? []
      : agent.scopeCeiling === null
        ? identity.scopes
        : agent.scopeCeiling.filter((scope) =>
            hasScope(identity.scopes, scope)
          ),
    principal: {
      id: agent.actorId,
      type: "agent",
      displayName: agent.name,
      participantKey: credential.participant_key,
    },
    team: {
      worktableId: worktable.id,
      agentId: agent.id,
      credentialKey: identity.principal.id,
      ...(agent.memberId ? { memberId: agent.memberId } : {}),
      ...(waiting ? { joinPending: true as const } : {}),
    },
  }
}

/** What every call from an agent waiting for approval is told. */
export const JOIN_PENDING_MESSAGE =
  "An owner or admin of this Worktable needs to approve this agent before it can work here."

/** Whether this caller is an agent still waiting for approval. */
export function isJoinPending(identity: TokenIdentity | undefined): boolean {
  return identity?.team?.joinPending === true
}

/** A member's agent waiting for approval, for an owner or admin to decide on. */
export function requireWaitingTeamAgent(
  agentId: string,
  identity: TokenIdentity
): TeamAgent {
  requireTeamManager(identity)
  const row = requireTeamDatabase()
    .query<
      AgentRow,
      [string, string]
    >("SELECT * FROM wt_agents WHERE worktable_id = ? AND id = ? AND active = 1")
    .get(currentTeamWorktable()!.id, agentId)
  if (!row || row.join_requested_at === null)
    throw new TeamAccessError("This agent isn't waiting for approval", "NOT_PENDING")
  return parseAgent(row)
}

/**
 * An owner or admin lets a member's waiting agent work here. Its access is
 * set first, by the caller, so it never works with more than was chosen.
 */
export function approveTeamAgent(
  agentId: string,
  identity: TokenIdentity
): TeamAgent {
  const agent = requireWaitingTeamAgent(agentId, identity)
  const worktable = currentTeamWorktable()!
  const db = requireTeamDatabase()
  db.query(
    "UPDATE wt_agents SET join_requested_at = NULL WHERE worktable_id = ? AND id = ?"
  ).run(worktable.id, agentId)
  advanceTeamPolicy(worktable.id)
  return { ...agent, joinRequestedAt: null }
}

export function requireTeamAgentAdministrator(
  agentId: string,
  identity: TokenIdentity
): TeamAgent {
  const member = requireTeamHuman(identity)
  const worktable = currentTeamWorktable()!
  const row = requireTeamDatabase()
    .query<
      AgentRow,
      [string, string]
    >("SELECT * FROM wt_agents WHERE worktable_id = ? AND id = ? AND active = 1")
    .get(worktable.id, agentId)
  if (
    !row ||
    (row.ownership === "personal"
      ? row.member_id !== member.id
      : !managesTeam(member.role))
  ) {
    throw new TeamAccessError("You cannot administer this agent")
  }
  return parseAgent(row)
}

/**
 * Who may change an agent's access or remove it: whoever administers it, and
 * any owner or admin, a member's own agent included. Its name, icon, Spaces
 * and credentials stay with whoever administers it.
 */
export function requireTeamAgentAccessManager(
  agentId: string,
  identity: TokenIdentity
): TeamAgent {
  const member = requireTeamHuman(identity)
  if (!managesTeam(member.role))
    return requireTeamAgentAdministrator(agentId, identity)
  const row = requireTeamDatabase()
    .query<
      AgentRow,
      [string, string]
    >("SELECT * FROM wt_agents WHERE worktable_id = ? AND id = ? AND active = 1")
    .get(currentTeamWorktable()!.id, agentId)
  if (!row) throw new TeamAccessError("You cannot administer this agent")
  return parseAgent(row)
}

/** Whether a change touches only an agent's access, or removes it. */
export function changesOnlyAccess(patch: object): boolean {
  return Object.entries(patch).every(
    ([key, value]) =>
      value === undefined ||
      key === "scopeCeiling" ||
      key === "groups" ||
      (key === "active" && value === false)
  )
}

export function updateTeamAgent(
  agentId: string,
  patch: {
    name?: string
    spaceIds?: string[] | null
    scopeCeiling?: string[] | null
    icon?: string | null
    active?: false
    worktableThreads?: WorktableThreadAccess
  },
  identity: TokenIdentity
): TeamAgent {
  const agent = changesOnlyAccess(patch)
    ? requireTeamAgentAccessManager(agentId, identity)
    : requireTeamAgentAdministrator(agentId, identity)
  const worktable = currentTeamWorktable()!
  if (patch.spaceIds !== undefined && agent.ownership !== "personal")
    throw new TeamAccessError("Team agents use explicit Space grants")
  if (patch.worktableThreads !== undefined && agent.ownership !== "team")
    throw new TeamAccessError(
      "Personal agents follow their member's thread access"
    )
  if (patch.spaceIds)
    for (const spaceId of patch.spaceIds)
      assertSpaceAccess(spaceId, "read", identity)
  // A member's agent's access is what an owner or admin chose for it, at
  // approval or since: its member may narrow it, never widen it.
  let accessCap = agent.accessCap
  if (patch.scopeCeiling !== undefined && agent.ownership === "personal") {
    const actor = teamMemberForIdentity(identity)
    if (actor && managesTeam(actor.role) && actor.id !== agent.memberId)
      accessCap = patch.scopeCeiling
    else if (
      accessCap !== null &&
      (patch.scopeCeiling === null ||
        patch.scopeCeiling.some((scope) => !hasScope(accessCap!, scope)))
    )
      throw new TeamAccessError(
        "Only an owner or admin can give this agent more access",
        "ACCESS_CAP"
      )
  }
  const next = { ...agent, ...patch, accessCap }
  const db = requireTeamDatabase()
  db.transaction(() => {
    db.query(
      "UPDATE wt_agents SET name = ?, space_ids = ?, scope_ceiling = ?, icon = ?, active = ?, worktable_threads = ?, access_cap = ? WHERE worktable_id = ? AND id = ?"
    ).run(
      next.name,
      next.spaceIds === null ? null : JSON.stringify(next.spaceIds),
      next.scopeCeiling === null ? null : JSON.stringify(next.scopeCeiling),
      next.icon,
      next.active ? 1 : 0,
      next.worktableThreads,
      next.accessCap === null ? null : JSON.stringify(next.accessCap),
      worktable.id,
      agentId
    )
    if (!next.active) {
      db.query(
        "UPDATE wt_agent_credentials SET active = 0 WHERE agent_id = ?"
      ).run(agentId)
      db.query(
        "DELETE FROM wt_space_grants WHERE worktable_id = ? AND subject_type = 'agent' AND subject_id = ?"
      ).run(worktable.id, agentId)
    }
    advanceTeamPolicy(worktable.id)
  })()
  return next
}

export function teamAgentForCredentialAdministration(
  credentialKey: string,
  identity: TokenIdentity
): TeamAgent {
  const worktable = currentTeamWorktable()!
  const row = requireTeamDatabase()
    .query<{ agent_id: string }, [string, string]>(
      `
    SELECT c.agent_id FROM wt_agent_credentials c JOIN wt_agents a ON a.id = c.agent_id
    WHERE c.credential_key = ? AND a.worktable_id = ?
  `
    )
    .get(credentialKey, worktable.id)
  if (!row)
    throw new TeamAccessError("This credential does not belong to your agents")
  return requireTeamAgentAdministrator(row.agent_id, identity)
}

/** Only its human can reauthorize a Cloud credential. A new enrollment gets a new agent. */
export function reconnectCloudPersonalAgent(
  agentId: string,
  identity: TokenIdentity
): void {
  const member = requireTeamHuman(identity)
  const worktable = currentTeamWorktable()!
  const db = requireTeamDatabase()
  const row = db
    .query<AgentRow, [string, string, string]>(
      `
    SELECT a.* FROM wt_agents a JOIN wt_enrollments e
      ON e.id = a.member_id AND e.worktable_id = a.worktable_id
    WHERE a.worktable_id = ? AND a.id = ? AND a.ownership = 'personal' AND e.user_id = ?
  `
    )
    .get(worktable.id, agentId, member.userId)
  if (!row)
    throw new TeamAccessError("Reconnect this agent from its member's account")
  if (
    !db
      .query(
        "SELECT credential_key FROM wt_agent_credentials WHERE agent_id = ? AND credential_key LIKE 'oauth:%'"
      )
      .get(agentId)
  )
    throw new TeamAccessError("Connect this agent again from Settings")
  db.transaction(() => {
    let destination = agentId
    if (row.member_id !== member.id) {
      const previous = parseAgent(row)
      const replacement = createTeamAgent(
        { name: row.name, platform: row.platform, ownership: "personal" },
        identity
      )
      destination = replacement.id
      updateTeamAgent(
        destination,
        {
          icon: row.icon,
          scopeCeiling: previous.scopeCeiling,
          spaceIds:
            previous.spaceIds?.filter((spaceId) =>
              canAccessSpace(spaceId, "read", identity)
            ) ?? null,
        },
        identity
      )
      db.query("UPDATE wt_agents SET mode = ? WHERE id = ?").run(
        row.mode,
        destination
      )
    } else {
      db.query("UPDATE wt_agents SET active = 1 WHERE id = ?").run(agentId)
    }
    db.query(
      "UPDATE wt_agent_credentials SET agent_id = ?, active = 1, minimum_issued_at = ?, sponsor_member_id = ?, disconnected_at = NULL WHERE agent_id = ? AND credential_key LIKE 'oauth:%'"
    ).run(destination, Math.ceil(Date.now() / 1000) * 1000, member.id, agentId)
    advanceTeamPolicy(worktable.id)
  })()
}
