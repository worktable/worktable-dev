// ============================================================
// Pending: what is waiting on the person reading Home
// ============================================================
//
// Only what is addressed to the reader: thread messages assigned to them,
// comments sent to them, their messages that could not be delivered,
// visitor comments on links they can answer, and agents' proposed skill
// library changes they may approve, and on a Team, members' agents asking to
// join, for owners and admins. Work sent to their agents is the
// agents' to do, and an agent's reply that asks nothing is not a request.
// Each source is read only when the reader has the scope that would let them
// open it.

import { managesTeam, markdownPlainText } from "@worktable/types"
import type {
  Annotation,
  PendingItem,
  PendingResult,
  SpaceFile,
} from "@worktable/types"
import { listAgentConnections } from "./agent-connection-store.ts"
import { withAutoReply } from "./auto-reply.ts"
import { readDocumentIdentities } from "./document-query.ts"
import { guestOfParticipant, resolveParticipant } from "./participant-store.ts"
import { historyFor, pendingFor, settlePendingReplies } from "./pending-list.ts"
import { canAccessWorktableThreads, canAccessSpace, teamMemberForIdentity } from "./team-policy.ts"
import { accessSnapshot } from "./team-access.ts"
import { teamsEnabled } from "./team-database.ts"
import { pendingSpaceSharing } from "./space-sharing.ts"
import { writtenInAppByPerson } from "./written-in-app.ts"
import { configuredMcpSurface } from "./mcp/surface.ts"
import { participantsByKey } from "./participant-store.ts"
import { decidedSkillProposals, isPerson, pendingSkillProposals } from "./skill-libraries.ts"
import { getSpaceArchiveInfo, listSpaces } from "./store.ts"
import { dismissAnnotationRequests } from "./annotation-store.ts"
import {
  dismissThreadRequests,
  listPendingThreadWork,
  type ViewerDeliveryFailure,
  type ViewerThreadRequest,
} from "./thread-service.ts"
import { hasScope, type TokenIdentity } from "./token-store.ts"
import { pendingVisitorComments } from "./visitor-comment-pending.ts"

/** Everything waiting on the reader, or only what belongs to one Space. */
export async function listPending(
  identity: TokenIdentity,
  spaceId?: string,
  visitorAccess?: (spaceId: string) => boolean
): Promise<PendingResult> {
  const canReadThreads = hasScope(identity.scopes, "threads:read")
  // People write comments; a comment sent to an agent waits in its own list.
  const canReadAnnotations =
    identity.principal.type === "human" &&
    hasScope(identity.scopes, "annotations:read")
  const canReviewSkills = isPerson(identity)
  const requests = spaceId ? [] : await agentJoinRequests(identity)
  if (!canReadThreads && !canReadAnnotations && !visitorAccess && !canReviewSkills) {
    return { items: requests, total: requests.length }
  }
  const spaces = await listSpaces()
  const [threadWork, comments, skills] = await Promise.all([
    canReadThreads
      ? listPendingThreadWork(identity, spaces, spaceId)
      : { requests: [], failures: [] },
    canReadAnnotations ? commentRequests(spaces, spaceId, identity) : [],
    canReviewSkills ? pendingSkillProposals(identity, spaceId) : [],
  ])
  const starts = await selfAnswering(threadWork.requests)
  const all = [
    ...requests,
    // For the person whose Worktable it is, never a guest or an agent.
    ...(!teamsEnabled() && writtenInAppByPerson(identity)
      ? pendingSpaceSharing(spaces)
      : []),
    ...threadRequests(
      threadWork.requests.filter(
        ({ forAgent, location }) =>
          location.kind !== "space" || !starts(forAgent, location.spaceId)
      )
    ),
    ...(visitorAccess&&canReadThreads ? await import("./thread-guests.ts").then(m=>m.pendingGuestReviews(identity,spaceId)).catch(()=>[]) : []),
    ...failedDeliveries(threadWork.failures),
    ...comments,
    // The private inbox is auxiliary to ordinary team work on Home.
    ...(visitorAccess
      ? await pendingVisitorComments(identity, spaces, spaceId, visitorAccess).catch(() => [])
      : []),
  ]
    .filter((item) => !spaceId || item.spaceId === spaceId)
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
  // Skill proposals come after the rest, so one never pushes a request down.
  const items = [...all, ...skills.sort((a, b) => b.at.localeCompare(a.at))]
  return { items, total: items.length }
}

/**
 * Members' agents waiting to join, for an owner or admin, who approves them
 * in Settings → Agents. Read from the access snapshot already in memory.
 */
async function agentJoinRequests(identity: TokenIdentity): Promise<PendingItem[]> {
  const reader = teamMemberForIdentity(identity)
  if (!reader || !managesTeam(reader.role)) return []
  const snapshot = accessSnapshot()!
  const waiting = [...snapshot.agents.values()].filter(
    (agent) =>
      agent.active === 1 &&
      agent.join_requested_at !== null &&
      agent.member_id !== null &&
      snapshot.members.has(agent.member_id)
  )
  if (waiting.length === 0) return []
  const participants = await participantsByKey()
  return waiting.map((agent) => {
    const member = snapshot.members.get(agent.member_id!)!
    const key = snapshot.participantKeys.get(member.id)
    return {
      kind: "agentJoinRequest",
      id: `agent-join:${agent.id}`,
      at: new Date(agent.join_requested_at!).toISOString(),
      spaceId: null,
      agentId: agent.id,
      agentName: agent.name,
      from: {
        kind: "person",
        id: (key && participants.get(key)?.id) ?? member.actorId,
        name: member.name,
      },
    }
  })
}

/**
 * Whether what was sent to a person needs them. An agent that can ask with
 * worktable_ask says so when it needs an answer; its other messages wait in
 * Threads, unless it speaks for someone else in a shared Space. `guestId`
 * names the person when they are a guest there.
 */
export function asksPerson(
  source: {
    kind: string
    from: { kind: string; id: string }
    question?: unknown
  },
  guestId: string | null = null
): boolean {
  return (
    source.kind === "comment" ||
    source.from.kind !== "agent" ||
    source.question !== undefined ||
    configuredMcpSurface() !== "preview" ||
    guestOfParticipant(source.from.id) !== guestId
  )
}

/**
 * Whether the agent an item is for answers in a Space by itself: what it is
 * asked there needs no one else. Looked up only when there is such an item.
 */
async function selfAnswering(
  items: readonly { forAgent?: string }[]
): Promise<(agentId: string | undefined, spaceId: string) => boolean> {
  const agents = items.some(({ forAgent }) => forAgent)
    ? await withAutoReply(await listAgentConnections())
    : []
  const covers = (spaceIds: string[] | null | undefined, spaceId: string) =>
    !spaceIds || spaceIds.includes(spaceId)
  return (agentId, spaceId) =>
    agentId !== undefined &&
    agents.some(
      ({ autoReply, mode, participant, spaceIds }) =>
        participant?.id === agentId &&
        covers(spaceIds, spaceId) &&
        (mode === "always-on" ||
          (autoReply?.state === "on" && covers(autoReply.spaceIds, spaceId)))
    )
}

/**
 * One item per thread, however many of its messages ask the reader: it is
 * dated by the newest ask and opens at the oldest one still waiting.
 */
function threadRequests(requests: ViewerThreadRequest[]): PendingItem[] {
  const byThread = new Map<string, ViewerThreadRequest[]>()
  for (const request of requests) {
    if (!asksPerson({ kind: "threadRequest", from: request.author, question: request.question }))
      continue
    const asks = byThread.get(request.threadId)
    if (asks) asks.push(request)
    else byThread.set(request.threadId, [request])
  }
  return [...byThread.values()].map((asks) => {
    asks.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    const oldest = asks[0]!
    const newest = asks[asks.length - 1]!
    // Questions come one at a time, in the order they were asked.
    const asked = asks.find((ask) => ask.question)
    const shown = asked ?? newest
    return {
      kind: "threadRequest",
      id: `thread:${newest.threadId}`,
      at: newest.createdAt,
      spaceId:
        newest.location.kind === "space" ? newest.location.spaceId : null,
      threadId: newest.threadId,
      threadTitle: newest.threadTitle,
      messageId: (asked ?? oldest).messageId,
      count: asks.length,
      from: {
        kind: shown.author.kind === "human" ? "person" : shown.author.kind,
        id: shown.author.id,
        name: shown.author.name,
      },
      excerpt: markdownPlainText(shown.excerpt),
      ...(asked || shown === oldest
        ? {}
        : { excerptMessageId: shown.messageId }),
      ...(asked ? { question: asked.question } : {}),
    }
  })
}

/** Comments sent to the reader. */
async function commentRequests(
  allSpaces: SpaceFile[],
  spaceId: string | undefined,
  identity: TokenIdentity
): Promise<PendingItem[]> {
  const reader = (await resolveParticipant(identity)).participant
  const entries = await pendingFor(reader.id)
  const active = new Set(
    allSpaces
      .filter((space) => (spaceId ? space.id === spaceId : !getSpaceArchiveInfo(space)))
      .map((space) => space.id)
  )
  const starts = await selfAnswering(entries)
  const waiting = entries.flatMap((entry) =>
    entry.source.kind === "comment" &&
    !starts(entry.forAgent, entry.source.spaceId) &&
    active.has(entry.source.spaceId) &&
    canAccessSpace(entry.source.spaceId, "read", identity)
      ? [{ entry, source: entry.source }]
      : []
  )
  const documents = new Map(
    await Promise.all(
      [...new Set(waiting.map(({ source }) => source.spaceId))].map(
        async (id) =>
          [id, (await readDocumentIdentities(id).catch(() => null))?.identities] as const
      )
    )
  )
  return waiting.flatMap(({ entry, source }): PendingItem[] => {
    const current = source.documentId
      ? documents.get(source.spaceId)?.current.get(source.documentId)
      : undefined
    // A Doc that no longer opens has nothing to show.
    if (source.documentId && !current) return []
    return [
      {
        kind: "commentRequest",
        id: `comment-request:${entry.itemId}`,
        at: entry.createdAt,
        spaceId: source.spaceId,
        annotationId: source.annotationId,
        docPath: current?.path ?? source.path,
        ...(current?.title ? { docTitle: current.title } : {}),
        from: source.from,
        excerpt: markdownPlainText(source.excerpt),
      },
    ]
  })
}

/** Past requests use today's access and Doc names, just like open requests. */
export async function listInboxHistory(
  identity: TokenIdentity,
  spaceId?: string
): Promise<PendingResult> {
  if (!isPerson(identity)) return { items: [], total: 0 }
  const reader = (await resolveParticipant(identity)).participant
  const active = new Set(
    (await listSpaces())
      .filter(space => spaceId ? space.id === spaceId : !getSpaceArchiveInfo(space))
      .map(space => space.id)
  )
  const documents = new Map<string, ReturnType<typeof readDocumentIdentities>>()
  const items: PendingItem[] = []
  for (const { closed, documentId } of await historyFor(reader.id)) {
    const id = closed.spaceId
    if (id ? !active.has(id) || !canAccessSpace(id, "read", identity)
      : spaceId || !canAccessWorktableThreads("read", identity)) continue
    if (closed.kind === "threadRequest") {
      if (hasScope(identity.scopes, "threads:read")) items.push(closed)
      continue
    }
    if (!hasScope(identity.scopes, "annotations:read")) continue
    if (!documentId) {
      items.push(closed)
      continue
    }
    const space = closed.spaceId
    if (!documents.has(space)) documents.set(space, readDocumentIdentities(space))
    const doc = (await documents.get(space)!)?.identities.current.get(documentId)
    if (doc) items.push({ ...closed, docPath: doc.path, docTitle: doc.title })
  }
  for (const decided of await decidedSkillProposals(identity)) {
    if (!spaceId || decided.spaceId === spaceId) items.push(decided)
  }
  items.sort((a, b) => b.at.localeCompare(a.at))
  return { items, total: items.length }
}

/** What marking an item done did, or why it could not be done. */
export type PendingDoneResult =
  | { refused: "not-found" | "not-allowed" }
  /** The comment as it now is, for whoever has its Doc open. */
  | {
      refused?: undefined
      comment?: {
        spaceId: string
        annotationId: string
        /** Absent when only the common API can show the comment. */
        annotation: Annotation | null
      }
    }

/**
 * The reader marks something that waits on them as done without answering
 * it. It stops waiting on them; whoever asked sees that it was let go.
 */
export async function markPendingDone(
  identity: TokenIdentity,
  id: string,
  /** The Space whose list showed it; an archived Space lists only there. */
  spaceId?: string,
  /** The item's `at` when it was shown. What was asked since still waits. */
  through?: string
): Promise<PendingDoneResult> {
  // Only a person lets a request go this way: an agent's requests carry
  // deliveries and holds that end with its reply.
  if (identity.principal.type !== "human") return { refused: "not-allowed" }
  const item = (await listPending(identity, spaceId)).items.find(
    (candidate) => candidate.id === id
  )
  if (!item) return { refused: "not-found" }
  if (item.kind === "threadRequest") {
    if (!hasScope(identity.scopes, "threads:write")) {
      return { refused: "not-allowed" }
    }
    await dismissThreadRequests(identity, {
      location: item.spaceId
        ? { kind: "space", spaceId: item.spaceId }
        : { kind: "worktable" },
      threadId: item.threadId,
      ...(through ? { through } : {}),
    })
    // Done lets go of the whole thread: replies to the reader there too.
    await settleRepliesIn(identity, { threadId: item.threadId }, through)
    return {}
  }
  if (item.kind === "commentRequest") {
    if (!hasScope(identity.scopes, "annotations:write")) {
      return { refused: "not-allowed" }
    }
    const reader = (await resolveParticipant(identity)).participant
    const annotation = await dismissAnnotationRequests(
      item.spaceId,
      item.docPath,
      item.annotationId,
      reader.id
    )
    await settleRepliesIn(
      identity,
      { annotationId: item.annotationId },
      through
    )
    return {
      comment: {
        spaceId: item.spaceId,
        annotationId: item.annotationId,
        annotation,
      },
    }
  }
  // The other kinds end by acting on them where they are.
  return { refused: "not-allowed" }
}

function failedDeliveries(failures: ViewerDeliveryFailure[]): PendingItem[] {
  return failures.map((failure) => ({
    kind: "deliveryFailed",
    id: `delivery:${failure.threadId}:${failure.activity.messageId}`,
    at: failure.activity.updatedAt,
    spaceId:
      failure.location.kind === "space" ? failure.location.spaceId : null,
    threadId: failure.threadId,
    threadTitle: failure.threadTitle,
    messageId: failure.activity.messageId,
    ...(failure.activity.identityId ? { identityId: failure.activity.identityId } : {}),
    ...(failure.excerpt ? { excerpt: markdownPlainText(failure.excerpt) } : {}),
    agentName: failure.recipientName ?? "the agent",
    ...(failure.activity.error?.code === "REMOTE_EXECUTION_UNCONFIRMED"
      ? { unconfirmed: true as const }
      : {}),
  }))
}

/**
 * A person wrote in one thread or on one comment: what only told them
 * something there before then leaves. Never throws: their words are saved.
 */
export async function settleRepliesAnswered(
  identity: TokenIdentity,
  where: Parameters<typeof settleRepliesIn>[1],
  writtenAt: string
): Promise<void> {
  await settleRepliesIn(identity, where, writtenAt).catch(() => undefined)
}

/** What only told the reader something in one thread or on one comment is let go. */
async function settleRepliesIn(
  identity: TokenIdentity,
  where: { threadId: string } | { annotationId: string },
  through?: string
): Promise<void> {
  const reader = (await resolveParticipant(identity)).participant
  const entries = await pendingFor(reader.id)
  settlePendingReplies(
    entries.flatMap(({ itemId, createdAt, forAgent, source }) => {
      if (through && createdAt > through) return []
      const here =
        "threadId" in where
          ? "threadId" in source && source.threadId === where.threadId
          : "annotationId" in source &&
            source.annotationId === where.annotationId
      return here &&
        (forAgent ||
          source.kind === "threadReply" ||
          source.kind === "commentReply")
        ? [itemId]
        : []
    })
  )
}
