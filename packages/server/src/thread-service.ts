import { guestMessageForReader } from "./thread-guest-message.ts"
import { isWorkspaceDraining } from "./workspace-request-lifecycle.ts"
import { participantPhotoHash } from "./participant-photos.ts"
import { grokBotPolicy, observeGrokBotCandidate, readGrokBots, resumeGrokBot } from "./grok-bot-store.ts"
import { currentTeamWorktable, requireTeamDatabase } from "./team-database.ts"
import { findTeamMemberById, listTeamMembers } from "./team-members.ts"
import { identityForTeamMember } from "./team-identity.ts"
import { anyLocalSpaceLimits, localKeyReaches } from "./local-agent-spaces.ts"
import {
  guestAgentKey,
  guestById,
  guestIdOf,
  guestIdOfKey,
  guestPrincipalId,
  isGuestAgentKey,
  guestSpace,
  openShare,
  spaceHadGuests,
} from "./space-share-store.ts"
import { agentWorktableThreadAccess, canAccessSpace, canAccessWorktableThreads, resolveTeamAgentCredential, TeamAccessError, teamAgentForParticipantKey, teamAgentHasSpaceAccess, teamScopeCeiling } from "./team-policy.ts"
import { currentActivityActor, recordActivity } from "./activity-log.ts"
import {
  deliveryConnectedBy,
  sharedSpaceSides,
  type ConnectedBy,
} from "./agent-owner.ts"
import type {
  AgentPlatformId,
  AnnotationRecipient,
  ParticipantRef,
  SpaceFile,
  Thread,
  ThreadActivity,
  ThreadAnswer,
  ThreadArchiveFilter,
  ThreadAsk,
  ThreadDeliveryState,
  ThreadLifetimeResult,
  ThreadLifetimeState,
  ThreadLocation,
  ThreadMessage,
  ThreadPostResult,
  ThreadQuestionSet,
  ThreadReadResult,
  ThreadSummary,
  ThreadWaitResult,
} from "@worktable/types"
import {
  defaultConversationIdentityId,
  isStoredThreadArchived,
  isThreadArchived,
  threadLifetimeChoice,
  threadLocation,
  threadLocationKey,
  ThreadTitleSchema,
  type ThreadRenameResult,
  bodyMentions,
  threadBodyMentions,
  messageAssignment,
  threadRoomMessages,
  threadTurnAnswers,
  mentionAsksByMessage,
  messageAsks,
} from "@worktable/types"
import { hasScope, listTokens, type TokenIdentity } from "./token-store.ts"
import { getAppDir } from "./app-storage.ts"
import { onWorkspaceChange } from "./workspace-events.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import { hasWorkspaceOwnerAuthority } from "./owner-authority.ts"
import {
  acceptThreadDelivery,
  claimThreadDelivery,
  guestMessageWaits,
  commitThreadDeliveryReply,
  failThreadDelivery,
  getThreadActivities,
  getThreadDeliveryView,
  retireThreadDelivery,
  retryThreadDelivery,
  getThreadActivity,
  latestThreadActivity,
  markThreadDeliveryReplied,
  noteRoomMessage,
  retireRoomMessage,
  retireSeenLines,
  turnAsks,
  noteThreadMessage,
  turnReadAt,
  noteTurnReadThrough,
  nextThreadDeliveryEligibleAt,
  releaseFromTurn,
  progressThreadDelivery,
  queueThreadDelivery,
  readThreadActivities,
  closeCommentDelivery,
  commentBatchReplied,
  commitCommentBatchReply,
  reconcileThreadDeliveries,
  requireThreadDeliveryLease,
  takesComments,
  requiresManagedDeliveryLease,
  ThreadDeliveryError,
  type ReconcileThreadDeliveryInput,
  type ClaimedDelivery,
  type ThreadActivityLookup,
} from "./thread-delivery-store.ts"
import { reconcileCommentTurns } from "./session-turns.ts"
import { configuredMcpSurface } from "./mcp/surface.ts"
import { moveThreadPlace, threadPlaces } from "./thread-places.ts"
import { personInApp, writtenInAppByPerson } from "./written-in-app.ts"
import {
  assertThreadAgentsReply,
  setThreadAgentsStopped,
  stoppedThreadAgents,
  threadAgentMessageAllowed,
  appendThreadMessage,
  assignThreadMessage,
  roomReadersWaiting,
  repliedIdentity,
  withdrawThreadRequests,
  withdrawThreadAsk,
  createThread,
  reactToThreadMessage,
  findThreadAppendRetry,
  findThreadCreationRetry,
  findThread,
  normalizeThreadLocation,
  readThread,
  messageForClient,
  threadForClient,
  threadOpenAsks,
  threadTitleChosen,
  renameThread,
  scanAllThreadDigests,
  setThreadLifetime,
  ThreadError,
  type ThreadDigestScan,
  type ThreadRequestDigest,
} from "./thread-store.ts"
import {
  findParticipant,
  listParticipantBindings,
  participantForPrincipal,
  participantKey,
  guestKeyOfCredential,
  guestOfParticipant,
  OWNER_PARTICIPANT_KEY,
  participantsByKey,
  requireParticipant,
  resolveParticipant,
} from "./participant-store.ts"
import { getSpaceArchiveInfo, listSpaces, readSpace } from "./store.ts"
import {
  markPendingDelivered,
  onPendingChange,
  pendingFor,
  pendingFrom,
  settledLines,
} from "./pending-list.ts"
import { ownerIdentity } from "./auth.ts"
import { askingTextHash } from "./annotation-requests.ts"
import { readDocumentIdentities } from "./document-query.ts"
import { DocumentAnnotationError } from "./document-annotation-service.ts"
import { readAnnotation, replyAnnotation } from "./annotation-store.ts"
import { wsManager } from "./ws.ts"
import {
  listAgentConnections,
  signInPresentations,
} from "./agent-connection-store.ts"
import {
  inboxSignalRevision,
  signalInbox,
  threadSignalRevision,
  waitForInboxSignal,
  waitForThreadSignal,
} from "./thread-waiters.ts"

const MAX_WAIT_SECONDS = 25
const THREAD_MESSAGE_PAGE_SIZE = 100
export type ThreadIdentity = Pick<
  TokenIdentity,
  "agent" | "credentialClass" | "principal" | "scopes"
>

export interface PostThreadInput {
  /** Internal only. Never inferred from an author's words or a client field. */
  guestDelivery?: ThreadMessage["guestDelivery"]
  guestAudience?: string
  /** Written where the thread's guests are named, so it is for them too. */
  forGuests?: true
  /**
   * The newest message the writer has read in the thread (preview). Others
   * having written since refuses the post with what they wrote.
   */
  readThrough?: number
  /**
   * Check a post under the lease of a runtime that reads turns whole
   * against what its turn showed it (preview).
   */
  checkTurnRead?: boolean
  title?: string
  location?: ThreadLocation
  /** @deprecated Use location instead. */
  spaceId?: string
  threadId?: string
  to?: string
  body: string
  idempotencyKey: string
  authorIdentityId?: string
  deliveryLeaseId?: string
  notifyIdentityIds?: string[]
  responseIdentityId?: string | null
  inReplyTo?: string
  /** Explicitly names the response request this message satisfies. */
  responseTo?: string | null
  expectsReply?: boolean
  /** The message the writer saw as the one they answer (the app sends it). */
  answering?: string
  /** What the message asks, with its choices (askInThread). */
  question?: ThreadQuestionSet
  /** Answers to the questions of the message responseTo names. */
  answers?: ThreadAnswer[]
  waitSeconds?: number
}

export interface ThreadProgressUpdate {
  activity: ThreadActivity
}

function boundedWaitSeconds(value: number | undefined): number {
  if (value === undefined) return 0
  return Math.max(0, Math.min(MAX_WAIT_SECONDS, value))
}

function latestActivity(
  activities: ThreadActivity[]
): ThreadActivity | undefined {
  return activities.reduce<ThreadActivity | undefined>(
    (latest, activity) =>
      !latest || activity.updatedAt >= latest.updatedAt ? activity : latest,
    undefined
  )
}

/** The replies that answered what a message asked: its assignment or mentions. */
function responseMessages(
  thread: Thread,
  messageId: string | undefined
): ThreadReadResult["messages"] {
  const source = messageId
    ? thread.messages.find((message) => message.id === messageId)
    : undefined
  if (!source) return []
  const respondedBy = new Set(
    messageAsks(thread, source).flatMap((ask) =>
      ask.respondedBy ? [ask.respondedBy] : []
    )
  )
  return thread.messages.filter((message) => respondedBy.has(message.id))
}

function expectedActivityTerminal(
  request: ThreadReadResult["thread"]["messages"][number]["responseRequest"],
  activity: ThreadActivity | undefined
): boolean {
  return (
    request?.status === "responded" ||
    request?.status === "withdrawn" ||
    activity?.state === "failed"
  )
}

function awaitedResult(
  result: ThreadReadResult,
  actorId: string,
  after: number,
  messageId?: string,
  expectedResponseMessages: ThreadReadResult["messages"] = []
): ThreadReadResult {
  const expectedResponseMessageIds = new Set(
    expectedResponseMessages.map((message) => message.id)
  )
  const windowMessageIds = new Set(result.messages.map((message) => message.id))
  const candidateMessages = [
    ...result.messages,
    ...expectedResponseMessages.filter(
      (message) => !windowMessageIds.has(message.id)
    ),
  ].sort((left, right) => left.sequence - right.sequence)
  const messages: ThreadReadResult["messages"] = []
  let cursor = after
  let cursorBlocked = false
  for (const message of candidateMessages) {
    const awaited =
      expectedResponseMessageIds.has(message.id) ||
      (!messageId && message.authorMemberId !== actorId)
    if (awaited) {
      messages.push(message)
      if (!cursorBlocked) cursor = Math.max(cursor, message.sequence)
      continue
    }
    // The caller already knows messages it authored, so they can be safely
    // acknowledged without returning them as replies. This comes after the
    // identity-specific match so a self-handoff can return a response spoken
    // through another conversation identity owned by the same member.
    if (message.authorMemberId === actorId) {
      if (!cursorBlocked) cursor = Math.max(cursor, message.sequence)
      continue
    }
    // A nonmatching message from anyone else must remain behind the cursor for
    // catch-up rather than being consumed by this targeted wait.
    cursorBlocked = true
  }
  return { ...result, messages, cursor }
}

async function participantForIdentity(identity: ThreadIdentity) {
  return resolveParticipant(identity)
}

function hasOwnerAuthority(identity: ThreadIdentity): boolean {
  return hasWorkspaceOwnerAuthority(identity)
}

function otherParticipant(
  participants: ParticipantRef[],
  participantId: string
): ParticipantRef | undefined {
  const others = participants.filter(
    (participant) => participant.id !== participantId
  )
  if (others.length > 1) {
    throw new ThreadError(
      "FORBIDDEN",
      "A recipient is required for threads with more than two participants"
    )
  }
  return others[0]
}

/**
 * Without Teams, every participant may be addressed, except an agent its
 * owner kept out of this Space: it could never claim what is sent.
 */
async function assertLocalRecipientsReach(
  location: Extract<ThreadLocation, { kind: "space" }>,
  actorId: string,
  recipient: ParticipantRef | undefined,
  input: Pick<PostThreadInput, "notifyIdentityIds" | "responseIdentityId">,
  thread?: ThreadReadResult["thread"]
): Promise<void> {
  const outside = new Map<string, string>()
  const participants = await participantsByKey()
  // A guest writes to the people and agents shown to them, and to whoever is
  // already in the thread.
  const shown = [...participants].some(
    ([key, { id }]) => id === actorId && guestIdOfKey(key) !== null
  )
    ? new Set([
        ...participantsOnSharedSpace(location.spaceId, participants),
        ...(thread?.members ?? []).map((member) => member.id),
      ])
    : null
  for (const [key, participant] of participants)
    if (!localKeyReaches(key, location) || (shown && !shown.has(participant.id)))
      outside.set(defaultConversationIdentityId(participant.id), participant.id)
  if (outside.size === 0) return
  const outsideIds = new Set(outside.values())
  const participantFor = (id: string) =>
    thread?.identities.find((identity) => identity.id === id)?.memberId ??
    outside.get(id) ??
    id
  const addressed = [
    ...(recipient ? [recipient.id] : []),
    ...[
      ...(input.notifyIdentityIds ?? []),
      ...(input.responseIdentityId ? [input.responseIdentityId] : []),
    ].map(participantFor),
  ]
  if (addressed.some((id) => outsideIds.has(id)))
    throw new ThreadError(
      "FORBIDDEN",
      "Choose a recipient who can read and reply in this location"
    )
}

/** The owner, as participants are kept: `participantKey(ownerIdentity())`. */

/**
 * Who is on a shared Space: its guests and their agents, the owner, and the
 * owner's agent that answers there. The owner's other agents stay unnamed to
 * guests unless they take part in something there.
 */
function participantsOnSharedSpace(
  spaceId: string,
  participants: ReadonlyMap<string, ParticipantRef>
): Set<string> {
  const answers = openShare(spaceId)?.answers
  return new Set(
    [...participants].flatMap(([key, { id }]) => {
      const guest = guestIdOfKey(key)
      const here =
        guest === null
          ? key === OWNER_PARTICIPANT_KEY || id === answers
          : guestSpace(guest) === spaceId
      return here ? [id] : []
    })
  )
}

/**
 * The others on a shared Space: its owner and everyone who joined, without
 * the person the writer is or works for, or null when it isn't shared. They
 * aren't in one app together, so what one of them or their agent says to
 * nobody in particular is for the person it answers.
 */
export async function othersOnSharedSpace(
  spaceId: string,
  writerId: string
): Promise<Set<string> | null> {
  if (!openShare(spaceId)) return null
  const writer = guestOfParticipant(writerId)
  return new Set(
    [...(await participantsByKey())].flatMap(([key, { id }]) => {
      const guest = guestIdOfKey(key)
      const person =
        guest === null
          ? key === OWNER_PARTICIPANT_KEY
          : !isGuestAgentKey(key) && guestSpace(guest) === spaceId
      return person && guest !== writer ? [id] : []
    })
  )
}

async function assertCurrentThreadRecipients(
  location: ThreadLocation,
  actorId: string,
  recipient: ParticipantRef | undefined,
  input: Pick<
    PostThreadInput,
    "notifyIdentityIds" | "responseIdentityId" | "expectsReply" | "responseTo"
  >,
  thread?: ThreadReadResult["thread"]
): Promise<void> {
  if (!currentTeamWorktable()) {
    if (location.kind === "space" && anyLocalSpaceLimits())
      await assertLocalRecipientsReach(
        location,
        actorId,
        recipient,
        input,
        thread
      )
    return
  }
  const available = await listThreadParticipants(undefined, location, false)
  const eligible = new Set([
    actorId,
    ...available.map((participant) => participant.id),
  ])
  const byIdentity = new Map(
    available.map((participant) => [
      defaultConversationIdentityId(participant.id),
      participant.id,
    ])
  )
  const memberForIdentity = (id: string) =>
    thread?.identities.find((identity) => identity.id === id)?.memberId ??
    byIdentity.get(id)
  const addressed = [
    ...(recipient ? [recipient.id] : []),
    ...[
      ...(input.notifyIdentityIds ?? []),
      ...(input.responseIdentityId ? [input.responseIdentityId] : []),
    ].map(memberForIdentity),
  ]
  if (addressed.some((id) => !id || !eligible.has(id)))
    throw new ThreadError(
      "FORBIDDEN",
      "Choose a recipient who can read and reply in this location"
    )
  const requested = [
    ...(recipient && input.expectsReply !== false && !input.responseTo
      ? [recipient.id]
      : []),
    ...(input.responseIdentityId
      ? [memberForIdentity(input.responseIdentityId)]
      : []),
  ]
  if (requested.length) {
    const respondents = new Set([
      actorId,
      ...(await listThreadParticipants(undefined, location)).map(
        (participant) => participant.id
      ),
    ])
    if (requested.some((id) => !id || !respondents.has(id)))
      throw new ThreadError(
        "FORBIDDEN",
        "Choose a recipient who can reply in this location"
      )
  }
}

/**
 * Of these identities, those whose member may reply here: a person's mention
 * asks only them, and only tells a reader.
 */
async function identitiesThatMayReply(
  location: ThreadLocation,
  identityIds: readonly string[],
  thread?: ThreadReadResult["thread"]
): Promise<string[]> {
  if (!identityIds.length) return []
  // Who may reply here, as the composer offers them: on Teams by their grant
  // to this Space, locally by Threads access and the Space limits their
  // owner set.
  const respondents = new Set(
    (await listThreadParticipants(undefined, location)).map(
      (participant) => participant.id
    )
  )
  return identityIds.filter((identityId) => {
    const memberId =
      thread?.identities.find((identity) => identity.id === identityId)
        ?.memberId ??
      [...respondents].find(
        (id) => defaultConversationIdentityId(id) === identityId
      )
    return memberId !== undefined && respondents.has(memberId)
  })
}

async function participantContextForUnknownDefaultIdentities(
  identities: ThreadReadResult["thread"]["identities"],
  identityIds: string[],
  location: ThreadLocation
): Promise<{
  participants: ParticipantRef[]
  availableParticipants: ParticipantRef[]
}> {
  const knownIdentityIds = new Set(
    identities.map((identity) => identity.id)
  )
  const unknownIdentityIds = [
    ...new Set(
      identityIds.filter((identityId) => !knownIdentityIds.has(identityId))
    ),
  ]
  if (unknownIdentityIds.length === 0) {
    return { participants: [], availableParticipants: [] }
  }

  const availableParticipants = currentTeamWorktable()
    ? await listThreadParticipants(undefined, location, false)
    : (await listParticipantBindings()).map((binding) => binding.participant)
  const participantsByIdentity = new Map(
    availableParticipants.map((participant) => [
      defaultConversationIdentityId(participant.id),
      participant,
    ])
  )
  const matches = unknownIdentityIds.map((identityId) =>
    participantsByIdentity.get(identityId)
  )
  const missingIdentityId = unknownIdentityIds.find(
    (identityId) => !participantsByIdentity.has(identityId)
  )
  if (missingIdentityId) {
    throw new ThreadError(
      "FORBIDDEN",
      `Conversation identity is not available in this workspace: ${missingIdentityId}`
    )
  }
  return {
    participants: matches.filter((participant): participant is ParticipantRef =>
      Boolean(participant)
    ),
    availableParticipants,
  }
}

async function readResult(
  location: ThreadLocation,
  threadId: string,
  options: { after?: number; before?: number },
  viewerParticipantId: string,
  /** An agent's read is its place; a person's moves only from the open view. */
  readerIsAgent: boolean,
  knownThread?: ThreadReadResult["thread"],
  agentContent = readerIsAgent
): Promise<ThreadReadResult> {
  const thread = knownThread ?? (await readThread(location, threadId))
  const messages =
    options.before !== undefined
      ? thread.messages
          .filter((message) => message.sequence < options.before!)
          .slice(-THREAD_MESSAGE_PAGE_SIZE)
      : options.after !== undefined
        ? thread.messages
            .filter((message) => message.sequence > options.after!)
            .slice(0, THREAD_MESSAGE_PAGE_SIZE)
        : thread.messages.slice(-THREAD_MESSAGE_PAGE_SIZE)
  const messageIds = new Set(messages.map((message) => message.id))
  const chat = configuredMcpSurface() === "preview"
  const view = await getThreadDeliveryView(location, threadId)
  const activities = view.activities.filter((activity) =>
    messageIds.has(activity.messageId) && (!stoppedThreadAgents(thread) ||
      !thread.members.some((member) => member.id === activity.participantId && member.kind === "agent"))
  )
  // What an agent is shown, it has read: its place moves to the newest of it.
  // A person's read can be a preload on hover, so their place moves only
  // from the open thread, through markThreadPlace.
  const newestShown = messages.at(-1)?.sequence
  if (chat && readerIsAgent && newestShown !== undefined)
    await moveThreadPlace(location, threadId, viewerParticipantId, newestShown)
  const viewerIdentity = thread.identities.find(
    (identity) =>
      identity.memberId === viewerParticipantId &&
      identity.default &&
      identity.status === "active"
  )
  const latestSequence = thread.messages.at(-1)?.sequence ?? 0
  const shown = threadForClient(thread, messages, agentContent)
  return {
    location,
    ...(location.kind === "space" ? { spaceId: location.spaceId } : {}),
    thread: shown,
    messages: shown.messages,
    cursor:
      messages.at(-1)?.sequence ??
      (options.after === undefined
        ? 0
        : Math.min(options.after, latestSequence)),
    oldestCursor: messages[0]?.sequence ?? options.before ?? 0,
    hasOlder: Boolean(
      messages[0] && thread.messages[0]!.sequence < messages[0].sequence
    ),
    hasNewer:
      messages.length > 0
        ? latestSequence > messages.at(-1)!.sequence
        : options.before !== undefined &&
          thread.messages.length > 0 &&
          latestSequence >= options.before,
    activities,
    activity: activities.at(-1),
    ...(chat
      ? {
          places: await threadPlaces(location, threadId),
          turns: stoppedThreadAgents(thread) ? [] : view.turns,
          turnsVersion: view.version,
          openAsks: threadOpenAsks(thread),
          openAsksRevision: thread.revision,
        }
      : {}),
    viewerMemberId: viewerParticipantId,
    ...(viewerIdentity ? { viewerIdentityId: viewerIdentity.id } : {}),
    viewerParticipantId,
  }
}

/**
 * The delivery a list row shows for its thread. `lapsed` names the members
 * whose open requests no longer wait: the agents of an archived thread.
 */
function latestThreadSummaryActivity(
  threadRequests: ThreadRequestDigest[],
  activities: ThreadActivity[],
  lapsed?: ReadonlySet<string>
): ThreadActivity | undefined {
  if (activities.length === 0) return undefined
  // A message can ask several identities: its assignment and its mentions.
  const requests = new Map(
    threadRequests.map((request) => [
      `${request.messageId}\0${request.responseRequest.identityId}`,
      request.responseRequest,
    ])
  )
  for (let index = activities.length - 1; index >= 0; index -= 1) {
    const activity = activities[index]!
    const request = requests.get(`${activity.messageId}\0${activity.identityId}`)
    if (!request) continue
    if (request.status === "open" && lapsed?.has(activity.participantId)) {
      continue
    }
    if (
      request.status === "open" ||
      (request.status === "responded" && activity.state === "replied")
    ) {
      return activity
    }
  }
  return undefined
}

/**
 * Whether a thread message asked this conversation identity for an answer,
 * answered or not. One the thread doesn't have is left for the append to
 * refuse.
 */
function asksIdentity(
  thread: Thread,
  messageId: string,
  identityId: string
): boolean {
  const message = thread.messages.find((candidate) => candidate.id === messageId)
  return (
    !message ||
    messageAsks(thread, message).some((ask) => ask.identityId === identityId)
  )
}

export async function postThreadMessage(
  identity: ThreadIdentity,
  input: PostThreadInput,
  onProgress?: (update: ThreadProgressUpdate) => void | Promise<void>
): Promise<ThreadPostResult> {
  return (await postThreadMessageWithStored(identity, input, onProgress)).result
}

/**
 * Post a message and also return it as stored, so the browser can show its own
 * message without reading the thread again. Agents keep the result shape above.
 */
export async function postThreadMessageWithStored(
  identity: ThreadIdentity,
  input: PostThreadInput,
  onProgress?: (update: ThreadProgressUpdate) => void | Promise<void>
): Promise<{ result: ThreadPostResult; message: ThreadMessage }> {
  // On a reply, the title names a thread that still carries its first
  // message's words, and leaves a chosen name as it is.
  if (input.title !== undefined) {
    input = { ...input, title: ThreadTitleSchema.parse(input.title) }
  }
  const actorBinding = await participantForIdentity(identity)
  const actor = actorBinding.participant
  if (input.guestAudience && (!input.threadId || !writtenInAppByPerson(identity) ||
    !input.responseIdentityId || input.expectsReply === false || input.to))
    throw new ThreadError("FORBIDDEN", "Choose an agent in a one-on-one thread.")
  let responseTo = input.responseTo ?? undefined
  // The turn message a runtime's reply under its lease is for. A turn also
  // carries messages that ask this agent nothing; a reply to one of those is
  // a plain reply to it, and still closes the turn.
  const turnMessage = input.deliveryLeaseId ? responseTo : undefined
  // The identity the reply is posted as, whose turn it answers.
  const replyingAs =
    input.authorIdentityId ?? defaultConversationIdentityId(actor.id)

  if (
    input.location &&
    input.spaceId &&
    (input.location.kind !== "space" ||
      input.location.spaceId !== input.spaceId)
  ) {
    throw new ThreadError(
      "THREAD_SPACE_MISMATCH",
      "location and deprecated spaceId must identify the same Space"
    )
  }
  let location: ThreadLocation | undefined =
    input.location ??
    (input.spaceId ? { kind: "space", spaceId: input.spaceId } : undefined)
  let recipient: ParticipantRef | undefined
  let result: Awaited<ReturnType<typeof createThread>>
  // Other asks of a turn this reply answers, beside the one it names.
  let alsoAnswers: string[] = []

  if (input.threadId) {
    const existing = await findThread(input.threadId, location)
    location = threadLocation(existing)
    // A retry is checked against what its saved message was, whatever has
    // changed since.
    const saved = existing.messages.find(
      (message) =>
        message.authorMemberId === actor.id &&
        message.idempotencyKey === input.idempotencyKey
    )
    if (actor.kind === "agent" && !saved) assertThreadAgentsReply(existing)
    // A person's @Name asks the member it names, as an assignment does:
    // read from the body, against the thread's identities, and added to
    // whom the message's own fields address. A retry takes the ones its
    // saved message named, not today's names; one saved with none on record
    // is read again.
    const mentioned =
      input.guestDelivery || actor.kind !== "human"
        ? []
        : ((saved && threadBodyMentions(existing)[saved.id]) ??
          bodyMentions(
            // Not the questions an answer quotes.
            input.answers
              ? input.answers.map((answer) => answer.text ?? "").join("\n")
              : input.body,
            existing.identities.filter(
              (candidate) => candidate.status === "active"
            ),
            actor.id
          ))
    // A turn's message, or a person's message to the room, may be answered
    // with responseTo though it asked this identity nothing: that is a plain
    // reply to it, which answers no ask and closes nothing. A retry keeps
    // what its saved reply was: an answer to the message, its assignment or
    // a mention, only if it was recorded as one, whatever was assigned since.
    // One message is answered: a response that names another to reply to is
    // refused, before anything is read as a plain reply.
    if (responseTo && input.inReplyTo && input.inReplyTo !== responseTo) {
      throw new ThreadError(
        "FORBIDDEN",
        "A response cannot reply to a different source message"
      )
    }
    // A retry is read from what its saved reply was, whether or not the
    // room's message is still among the newest kept.
    const plainReplyTarget =
      turnMessage ??
      (responseTo &&
      (threadRoomMessages(existing).includes(responseTo) ||
        saved?.inReplyTo === responseTo)
        ? responseTo
        : undefined)
    if (
      plainReplyTarget &&
      !(saved
        ? existing.messages.some(
            (message) =>
              message.id === plainReplyTarget &&
              messageAsks(existing, message).some(
                (ask) => ask.respondedBy === saved.id
              )
          )
        : asksIdentity(existing, plainReplyTarget, replyingAs))
    ) {
      input = { ...input, inReplyTo: input.inReplyTo ?? plainReplyTarget }
      responseTo = undefined
    }
    const replay = findThreadAppendRetry(existing, {
      guestAudience: input.guestAudience,
      forGuests: input.forGuests,
      author: actor,
      authorIdentityId: input.authorIdentityId,
      to: input.to,
      notifyIdentityIds: input.notifyIdentityIds,
      ...(mentioned.length ? { mentionedIdentityIds: mentioned } : {}),
      responseIdentityId: input.responseIdentityId,
      body: input.body,
      idempotencyKey: input.idempotencyKey,
      inReplyTo: input.inReplyTo,
      responseTo,
      expectsReply: input.expectsReply,
    })
    if (replay) {
      recipient = replay.recipient
      result = replay
    } else {
      const explicitRecipient = input.to
        ? await requireParticipant(input.to)
        : undefined
      const attentionContext =
        await participantContextForUnknownDefaultIdentities(existing.identities, [
          ...(input.notifyIdentityIds ?? []),
          ...(input.responseIdentityId ? [input.responseIdentityId] : []),
        ], location)
      const selectedAuthorIdentity = input.authorIdentityId
        ? existing.identities.find(
            (candidate) =>
              candidate.id === input.authorIdentityId &&
              candidate.memberId === actor.id &&
              candidate.status === "active"
          )
        : undefined
      if (input.authorIdentityId && !selectedAuthorIdentity) {
        throw new ThreadError(
          "FORBIDDEN",
          "The selected conversation identity does not belong to the authenticated member"
        )
      }
      const selectedAuthorIdentityId =
        selectedAuthorIdentity?.id ?? defaultConversationIdentityId(actor.id)
      if (
        !turnMessage &&
        !responseTo &&
        input.inReplyTo &&
        (await requiresManagedDeliveryLease({
          participantId: actor.id,
          messageId: input.inReplyTo,
          threadId: existing.id,
          location,
        }))
      ) {
        throw new ThreadDeliveryError(
          "LEASE_LOST",
          "Grok Bot replies must name the assignment in responseTo and include its current lease"
        )
      }
      const grok = turnMessage ?? responseTo ? await grokBotPolicy(actor.id) : undefined
      if (grok && grok.principalId !== identity.principal.id) {
        throw new ThreadError(
          "FORBIDDEN",
          "This Grok Bot connection belongs to a different authenticated principal"
        )
      }
      const leased = turnMessage ?? responseTo
      const managedReply =
        leased &&
        (await requiresManagedDeliveryLease({
          participantId: actor.id,
          messageId: leased,
          threadId: existing.id,
          location,
        }))
      if (managedReply && !input.deliveryLeaseId) {
        throw new ThreadDeliveryError(
          "LEASE_LOST",
          "Grok Bot replies require the current delivery lease"
        )
      }
      if (input.deliveryLeaseId && leased && !managedReply) {
        await requireThreadDeliveryLease({
          location,
          threadId: existing.id,
          messageId: leased,
          identityId: selectedAuthorIdentityId,
          participantId: actor.id,
          leaseId: input.deliveryLeaseId,
        })
      }
      // A message that names nobody, in a thread of three or more, is for
      // the room: there is no one "other" member to infer, and it asks
      // nobody. In a thread of two it is for the other member, as before.
      const toRoom =
        existing.members.filter((member) => member.id !== actor.id).length > 1
      recipient = explicitRecipient
        ? explicitRecipient
        : input.notifyIdentityIds === undefined &&
            input.responseIdentityId === undefined &&
            !toRoom
          ? otherParticipant(existing.members, actor.id)
          : undefined
      // What the writer has read: what it says, or for a runtime that reads
      // turns whole, posting under its lease, the thread as its claim read it,
      // or as far as a checked post under that lease has since shown it read.
      // A post the check never saw, such as one over HTTP, moves nothing.
      let readThrough = input.readThrough
      if (
        readThrough === undefined &&
        input.checkTurnRead &&
        input.deliveryLeaseId
      ) {
        const read = await turnReadAt(actor.id, input.deliveryLeaseId)
        if (read)
          readThrough =
            read.readThrough ??
            // A turn handed out before what its claim read was kept.
            existing.messages
              .filter((message) => message.createdAt <= read.handedAt)
              .reduce((newest, message) => Math.max(newest, message.sequence), 0)
      }
      // An agent posting with no lease, a session, has read as far as its
      // place in the thread, which its reads move, and at least the message
      // it answers. With neither, nothing says what it read, and the post
      // isn't checked.
      if (
        readThrough === undefined &&
        input.checkTurnRead &&
        !input.deliveryLeaseId &&
        actor.kind === "agent"
      ) {
        const place = (await threadPlaces(threadLocation(existing), existing.id)).find(
          (candidate) => candidate.memberId === actor.id
        )?.sequence
        const answered = responseTo ?? input.inReplyTo
        const target = answered
          ? existing.messages.find((message) => message.id === answered)?.sequence
          : undefined
        const read = Math.max(place ?? 0, target ?? 0)
        if (read > 0) readThrough = read
      }
      const replyLocation = location
      const sharedWith =
        !input.guestDelivery &&
        !input.guestAudience &&
        replyLocation.kind === "space"
          ? await othersOnSharedSpace(replyLocation.spaceId, actor.id)
          : null
      // The turn is the unit: a reply under its lease answers every ask the
      // turn handed this identity, not only the one it names.
      alsoAnswers =
        // Only a claim on the preview surface hands out a turn of several
        // asks; any other lease holds one.
        input.deliveryLeaseId && turnMessage
          ? (
              await turnAsks({
                participantId: actor.id,
                leaseId: input.deliveryLeaseId,
                identityId: selectedAuthorIdentityId,
                threadId: existing.id,
                location: replyLocation,
              })
            ).filter((messageId) => messageId !== turnMessage)
          : []
      const append = async () => {
        await assertCurrentThreadRecipients(
          replyLocation,
          actor.id,
          recipient,
          input,
          existing
        )
        return appendThreadMessage(replyLocation, existing.id, {
          author: actor,
          authorIdentityId: input.authorIdentityId,
          recipient,
          notifyIdentityIds: input.notifyIdentityIds,
          ...(mentioned.length ? { mentionedIdentityIds: mentioned } : {}),
          responseIdentityId: input.responseIdentityId,
          body: input.body,
          idempotencyKey: input.idempotencyKey,
          inReplyTo: input.inReplyTo,
          responseTo,
          ...(alsoAnswers.length ? { alsoAnswers } : {}),
          expectsReply: input.expectsReply,
          ...(input.answering ? { answering: input.answering } : {}),
          ...(input.question ? { question: input.question } : {}),
          ...(input.answers ? { answers: input.answers } : {}),
          ...(input.title !== undefined ? { nameIfUnnamed: input.title } : {}),
          ...(actor.kind === "human"
            ? {
                mentionAskIdentityIds: await identitiesThatMayReply(
                  replyLocation,
                  [...(input.notifyIdentityIds ?? []), ...mentioned],
                  existing
                ),
              }
            : {}),
          ...(readThrough !== undefined ? { readThrough } : {}),
          toRoom: actor.kind === "human" && configuredMcpSurface() === "preview",
          ...(sharedWith ? { sharedWith } : {}),
          guestDelivery: input.guestDelivery,
          guestAudience: input.guestAudience,
          forGuests: input.forGuests,
          writtenInApp: !input.guestDelivery && writtenInAppByPerson(identity),
          participants: attentionContext.participants,
          availableParticipants: attentionContext.availableParticipants,
        })
      }
      result =
        managedReply && leased && input.deliveryLeaseId
          ? await commitThreadDeliveryReply(
              {
                location,
                threadId: existing.id,
                messageId: leased,
                identityId: selectedAuthorIdentityId,
                participantId: actor.id,
                leaseId: input.deliveryLeaseId,
              },
              append,
              async () =>
                findThreadAppendRetry(
                  await findThread(existing.id, replyLocation),
                  { ...input, responseTo, author: actor }
                )
            )
          : await append()
      // A checked post under a turn's lease shows its writer read up to it.
      if (
        result.created &&
        readThrough !== undefined &&
        input.checkTurnRead &&
        input.deliveryLeaseId
      ) {
        await noteTurnReadThrough(
          actor.id,
          input.deliveryLeaseId,
          result.message.sequence
        )
        // The check passed, so it read everything said before its post: a
        // line said during its turn that it read then doesn't come back as a
        // turn of its own. Only early cleanup; it may fail.
        await retireSeenLines({
          participantId: actor.id,
          location: threadLocation(result.thread),
          threadId: result.thread.id,
          messageIds: result.thread.messages
            .filter(
              (message) =>
                message.sequence < result.message.sequence &&
                message.authorMemberId !== actor.id
            )
            .map((message) => message.id),
        }).catch(() => undefined)
      }
    }
  } else {
    location =
      location ??
      (actorBinding.defaultSpaceId
        ? { kind: "space", spaceId: actorBinding.defaultSpaceId }
        : { kind: "worktable" })
    if (location.kind === "space") {
      const space = await readSpace(location.spaceId)
      if (!space.data) {
        throw new ThreadError(
          "THREAD_SPACE_MISMATCH",
          space.error ?? `Space not found: ${location.spaceId}`
        )
      }
    }
    const replay = await findThreadCreationRetry(location, {
      title: input.title,
      author: actor,
      authorIdentityId: input.authorIdentityId,
      to: input.to,
      notifyIdentityIds: input.notifyIdentityIds,
      responseIdentityId: input.responseIdentityId,
      body: input.body,
      idempotencyKey: input.idempotencyKey,
      inReplyTo: input.inReplyTo,
      responseTo,
      expectsReply: input.expectsReply,
    })
    if (replay) {
      recipient = replay.recipient
      result = replay
    } else {
      recipient = input.to ? await requireParticipant(input.to) : undefined
      const targetIds = [
        ...(input.notifyIdentityIds ?? []),
        ...(input.responseIdentityId ? [input.responseIdentityId] : []),
      ]
      const offered = targetIds.length ? await listThreadParticipants(identity, location) : []
      const attentionContext = await participantContextForUnknownDefaultIdentities([], targetIds, location)
      await assertCurrentThreadRecipients(location, actor.id, recipient, input)
      result = await createThread(location, {
        ...(actor.kind === "human"
          ? {
              mentionAskIdentityIds: await identitiesThatMayReply(
                location,
                input.notifyIdentityIds ?? []
              ),
            }
          : {}),
        title: input.title,
        author: actor,
        authorIdentityId: input.authorIdentityId,
        recipient,
        notifyIdentityIds: input.notifyIdentityIds,
        responseIdentityId: input.responseIdentityId,
        body: input.body,
        idempotencyKey: input.idempotencyKey,
        inReplyTo: input.inReplyTo,
        responseTo,
        expectsReply: input.expectsReply,
        writtenInApp: writtenInAppByPerson(identity),
        ...(input.question ? { question: input.question } : {}),
        participants: attentionContext.participants,
        availableParticipants: offered,
      })
    }
  }

  if (responseTo) {
    // The ask it answers is its author's: the assignment, or a mention.
    const responseRequest = result.thread.messages.find(
      (message) => message.id === responseTo
    )?.responseRequest
    await markThreadDeliveryReplied({
      messageId: responseTo,
      threadId: result.thread.id,
      location: threadLocation(result.thread),
      participantId: actor.id,
      identityId:
        responseRequest?.identityId === result.message.authorIdentityId
          ? responseRequest.identityId
          : result.message.authorIdentityId,
    })
  } else if (turnMessage) {
    await markThreadDeliveryReplied({
      messageId: turnMessage,
      threadId: result.thread.id,
      location: threadLocation(result.thread),
      participantId: actor.id,
      identityId: replyingAs,
    })
  }
  // The other asks of its turn that it answered too, as the thread saved
  // them: an ask reassigned meanwhile isn't among them, and a replay finds
  // them though its lease is gone.
  for (const answer of threadTurnAnswers(result.thread)) {
    if (answer.respondedBy !== result.message.id) continue
    await markThreadDeliveryReplied({
      messageId: answer.messageId,
      threadId: result.thread.id,
      location: threadLocation(result.thread),
      participantId: actor.id,
      identityId: answer.identityId,
    })
  }
  // Guests of a shared thread see what is said in it from here on. A
  // private-store failure leaves the message unshared, never overshared.
  if (result.created)
    await import("./thread-guests.ts")
      .then((module) =>
        module.shareWithGuests(identity, result.thread, result.message)
      )
      .catch(() => {})
  const resultLocation = threadLocation(result.thread)
  // Its author's place is at least its own message (preview).
  if (configuredMcpSurface() === "preview")
    await moveThreadPlace(
      resultLocation,
      result.thread.id,
      actor.id,
      result.message.sequence
    )
  // Replays, including one that lost a race for the thread lock, created
  // nothing new.
  if (result.created) {
    recordActivity({
      spaceId:
        resultLocation.kind === "space" ? resultLocation.spaceId : null,
      action: input.threadId ? "thread.replied" : "thread.started",
      actor: currentActivityActor() ?? {
        kind: actor.kind === "human" ? "person" : actor.kind,
        id: actor.id,
        name: actor.name,
      },
      target: {
        kind: "thread",
        threadId: result.thread.id,
        title: result.thread.title,
      },
      ...(!input.threadId || result.message.responseRequest
        ? { quote: result.message.body }
        : {}),
    })
  }
  // Every open ask of the message waits on its identity: its assignment,
  // and each member a person's mention asked. The first is its activity.
  let activity: ThreadActivity | undefined
  for (const request of messageAsks(result.thread, result.message)) {
    if (request.status !== "open") continue
    const target = result.thread.identities.find(
      (identity) => identity.id === request.identityId
    )
    if (!target) {
      throw new ThreadError(
        "FORBIDDEN",
        `Response target is not part of this thread: ${request.identityId}`
      )
    }
    const queued =
      (await getThreadActivity(
        resultLocation,
        result.thread.id,
        result.message.id,
        request.identityId
      )) ??
      (await queueThreadDelivery({
        messageId: result.message.id,
        threadId: result.thread.id,
        location: resultLocation,
        authorId: actor.id,
        participantId: target.memberId,
        identityId: target.id,
        threadRevision: result.thread.revision,
      }))
    activity ??= queued
  }
  // A person's message to a room of three or more, naming nobody, is for
  // every agent there to read: a runtime that reads turns whole gets it as a
  // turn (preview), and sessions find it in what waits for them. A replay
  // notes it again for agents the thread shows haven't read it yet, in case
  // the first try was saved but stopped before this.
  if (threadRoomMessages(result.thread).includes(result.message.id)) {
    for (const participantId of await noteRoomMessage({
      location: resultLocation,
      threadId: result.thread.id,
      messageId: result.message.id,
      authorId: actor.id,
      createdAt: result.message.createdAt,
      recipients: (
        await Promise.all(
          roomReadersWaiting(result.thread, result.message).map(async (reader) =>
            (
              await linesSeenBy(result.thread, reader.memberId, [result.message])
            ).has(result.message.id)
              ? []
              : [reader]
          )
        )
      )
        .flat()
        .map((reader) => ({
          participantId: reader.memberId,
          identityId: reader.identityId,
        })),
    }))
      signalInbox(participantId)
  }
  // A reply to an agent's message is new in that conversation for the agent:
  // a line of its next turn there (preview). A person's reply starts that
  // turn; an agent's only rides in one, so agents answering each other stop.
  // A replay notes it again only for an agent that hasn't written since.
  const repliedTo = repliedIdentity(result.thread, result.message)
  if (repliedTo && configuredMcpSurface() === "preview") {
    const identity = result.thread.identities.find(
      (candidate) => candidate.id === repliedTo
    )
    const member = result.thread.members.find(
      (candidate) => candidate.id === identity?.memberId
    )
    // A replay queues it again only while the agent hasn't seen it.
    if (
      identity &&
      member?.kind === "agent" &&
      member.id !== actor.id &&
      !(
        await linesSeenBy(result.thread, member.id, [result.message])
      ).has(result.message.id)
    ) {
      const woken = await noteRoomMessage({
        location: resultLocation,
        threadId: result.thread.id,
        messageId: result.message.id,
        authorId: actor.id,
        createdAt: result.message.createdAt,
        recipients: [{ participantId: member.id, identityId: identity.id }],
        rides: actor.kind !== "human",
      })
      if (actor.kind === "human")
        for (const participantId of woken) signalInbox(participantId)
    }
  }
  // An agent's answer to a person's message to the room: the room has its
  // answer, so other agents' copies of it are let go, at once if they wait
  // and once their turn ends if a turn holds them.
  const answeredRoom =
    actor.kind === "agent"
      ? (result.message.inReplyTo ?? result.message.answers?.messageId)
      : undefined
  if (answeredRoom && threadRoomMessages(result.thread).includes(answeredRoom))
    await retireRoomMessage({
      location: resultLocation,
      threadId: result.thread.id,
      messageId: answeredRoom,
      answeredBy: actor.id,
    })
  // Writing after a reply or a message to the room ends it for the writer,
  // as its waiting item does: no later turn brings it again (preview).
  if (actor.kind === "agent" && configuredMcpSurface() === "preview") {
    const mine = new Set(
      result.thread.identities
        .filter((identity) => identity.memberId === actor.id)
        .map((identity) => identity.id)
    )
    const rooms = new Set(threadRoomMessages(result.thread))
    const before = result.thread.messages.filter(
      (message) => message.sequence < result.message.sequence
    )
    const lastWrote = [...before]
      .reverse()
      .find((message) => message.authorMemberId === actor.id)?.sequence
    const seen = before.flatMap((message) => {
      if (lastWrote !== undefined && message.sequence <= lastWrote) return []
      const replied = repliedIdentity(result.thread, message)
      return rooms.has(message.id) || (replied && mine.has(replied))
        ? [message.id]
        : []
    })
    // Only early cleanup: a claim drops a line the agent wrote after anyway,
    // so the post stands if this fails.
    await retireSeenLines({
      participantId: actor.id,
      location: resultLocation,
      threadId: result.thread.id,
      messageIds: seen,
    }).catch(() => undefined)
  }
  // Agents in the middle of a turn here read it in their next one. A replay
  // notes it again, in case the first try was saved but stopped before this.
  if (threadAgentMessageAllowed(result.thread, result.message)) await noteThreadMessage({
    location: resultLocation,
    threadId: result.thread.id,
    messageId: result.message.id,
    sequence: result.message.sequence,
    authorId: actor.id,
    createdAt: result.message.createdAt,
  })

  const waitSeconds = boundedWaitSeconds(input.waitSeconds)
  if (!result.message.responseRequest || waitSeconds === 0) {
    return {
      result: {
        threadId: result.thread.id,
        location: resultLocation,
        ...(resultLocation.kind === "space"
          ? { spaceId: resultLocation.spaceId }
          : {}),
        messageId: result.message.id,
        cursor: result.message.sequence,
        createdThread: input.threadId === undefined && result.created,
        activity,
        replies: [],
        timedOut: false,
      },
      message: messageForClient(result.thread, result.message),
    }
  }

  const waited = await waitForThreadReply(identity, {
    location: resultLocation,
    threadId: result.thread.id,
    after: result.message.sequence,
    activityRevision:
      activity?.state === "failed" || activity?.state === "replied"
        ? -1
        : activity?.revision,
    waitSeconds,
    messageId: result.message.id,
    onProgress,
  })
  return {
    result: {
      threadId: result.thread.id,
      location: resultLocation,
      ...(resultLocation.kind === "space"
        ? { spaceId: resultLocation.spaceId }
        : {}),
      messageId: result.message.id,
      cursor: waited.cursor,
      createdThread: input.threadId === undefined && result.created,
      activity: waited.activity ?? activity,
      replies: waited.messages,
      timedOut: waited.timedOut,
    },
    message: messageForClient(result.thread, result.message),
  }
}

export async function listThreadParticipants(
  identity?: ThreadIdentity,
  location?: ThreadLocation,
  replyRequired = true
): Promise<
  Array<
    ParticipantRef & {
      defaultIdentityId: string
      alwaysOn: boolean
      of?: string
    }
  >
> {
  const actorId = identity
    ? (await participantForIdentity(identity)).participant.id
    : undefined
  const grokIds = new Set((await readGrokBots()).filter((c) => c.enabled && c.verifiedAt).map((c) => c.participantId))
  const team = currentTeamWorktable()
  if (team) {
    const humans = await Promise.all(
      listTeamMembers()
        .filter(
          (member) =>
            location?.kind !== "space" ||
            canAccessSpace(
              location.spaceId,
              replyRequired ? "edit" : "read",
              identityForTeamMember(member)
            )
        )
        .map((member) =>
          resolveParticipant(identityForTeamMember(member), {
            initialName: member.name,
          })
        )
    )
    const agents = requireTeamDatabase()
      .query<
        {
          participant_key: string
          id: string
          actor_id: string
          name: string
          platform: string
          space_ids: string | null
          member_id: string | null
          ownership: string
          scope_ceiling: string | null
          mode: string
          worktable_threads: "none" | "read" | "edit"
        },
        [string]
      >(
        "SELECT a.* FROM wt_agents a WHERE a.worktable_id = ? AND a.active = 1 AND a.join_requested_at IS NULL AND EXISTS (SELECT 1 FROM wt_agent_credentials c WHERE c.agent_id = a.id AND c.active = 1)"
      )
      .all(team.id)
      .filter(
        (agent) =>
          agent.ownership === "team" ||
          (agent.member_id && findTeamMemberById(agent.member_id))
      )
    const tokens = await listTokens()
    const credentials = requireTeamDatabase()
      .query<
        {
          credential_key: string
          agent_id: string
          sponsor_member_id: string | null
        },
        []
      >("SELECT credential_key, agent_id, sponsor_member_id FROM wt_agent_credentials WHERE active = 1")
      .all()
    const eligibleAgents = agents.filter((agent) => {
      // The unscoped list serves composers in every location; only an
      // explicit Worktable thread applies the Worktable-thread grant.
      if (location?.kind === "worktable") {
        const level = agentWorktableThreadAccess({
          ownership: agent.ownership as "team" | "personal",
          spaceIds:
            agent.space_ids === null ? null : JSON.parse(agent.space_ids),
          worktableThreads: agent.worktable_threads,
        })
        if (level === "none" || (replyRequired && level !== "edit"))
          return false
      }
      if (
        location?.kind === "space" &&
        !teamAgentHasSpaceAccess(
          {
            id: agent.id,
            ownership: agent.ownership as "team" | "personal",
            memberId: agent.member_id,
            spaceIds:
              agent.space_ids === null ? null : JSON.parse(agent.space_ids),
          },
          location.spaceId,
          replyRequired ? "edit" : "read"
        )
      )
        return false
      const bound = credentials.filter(
        (credential) =>
          credential.agent_id === agent.id &&
          (!credential.sponsor_member_id ||
            findTeamMemberById(credential.sponsor_member_id))
      )
      const keys = new Set(bound.map((credential) => credential.credential_key))
      const local = tokens.some((token) => {
        if (
          token.revokedAt ||
          token.workspace !== getWorkspaceRoot() ||
          !keys.has(token.principal.id)
        )
          return false
        const resolved = resolveTeamAgentCredential(token)
        return (
          resolved &&
          hasScope(resolved.scopes, "threads:read") &&
          (!replyRequired || hasScope(resolved.scopes, "threads:write"))
        )
      })
      const ceiling = teamScopeCeiling(agent.scope_ceiling)
      return (
        local ||
        Boolean(
          ceiling &&
          hasScope(ceiling, "threads:read") &&
          (!replyRequired || hasScope(ceiling, "threads:write")) &&
          bound.some((credential) =>
            credential.credential_key.startsWith("oauth:")
          )
        )
      )
    })
    await Promise.all(
      eligibleAgents.map((agent) =>
        resolveParticipant({
          agent: agent.platform,
          principal: {
            id: agent.actor_id,
            type: "agent",
            displayName: agent.name,
            participantKey: agent.participant_key,
          },
        })
      )
    )
    const alwaysOnKeys = new Set(
      eligibleAgents
        .filter((agent) => agent.mode === "always-on")
        .map((agent) => agent.participant_key)
    )
    const byKey = await participantsByKey()
    const alwaysOnIds = new Set(
      [...byKey]
        .filter(([key]) => alwaysOnKeys.has(key))
        .map(([, participant]) => participant.id)
    )
    const agentKeys = new Set(
      eligibleAgents.map((agent) => agent.participant_key)
    )
    const members = [
      ...humans.map((binding) => binding.participant),
      ...[...byKey]
        .filter(([key]) => agentKeys.has(key))
        .map(([, participant]) => participant),
    ]
    return members
      .filter((participant) => participant.id !== actorId)
      .map((participant) => ({
        ...participant,
        defaultIdentityId: defaultConversationIdentityId(participant.id),
        alwaysOn: alwaysOnIds.has(participant.id) || grokIds.has(participant.id),
      }))
  }
  const [bindings, connections, tokens, participants, signIns] =
    await Promise.all([
      listParticipantBindings(),
      listAgentConnections(),
      listTokens(),
      participantsByKey(),
      signInPresentations(),
    ])
  const alwaysOnParticipantIds = new Set(
    connections.flatMap((connection) =>
      connection.mode === "always-on" && connection.participant
        ? [connection.participant.id]
        : []
    )
  )
  // An agent none of whose credentials has Threads (read and reply) cannot
  // take part in one, so it is not offered.
  const workspace = getWorkspaceRoot()
  const readsThreads = new Map<string, boolean>()
  for (const token of tokens) {
    if (!token.agent || token.revokedAt || token.workspace !== workspace) {
      continue
    }
    const participant = participants.get(
      participantKey({ agent: token.agent, principal: token.principal })
    )
    if (!participant) continue
    readsThreads.set(
      participant.id,
      readsThreads.get(participant.id) === true ||
        (hasScope(token.scopes, "threads:read") &&
          hasScope(token.scopes, "threads:write"))
    )
  }
  // A sign-in agent on Cloud whose owner took Threads away, likewise.
  for (const [key, signIn] of signIns) {
    const participant = participants.get(key)
    if (participant && signIn.threads === false) {
      readsThreads.set(participant.id, false)
    }
  }
  const withoutThreads = new Set(
    [...readsThreads].flatMap(([id, reads]) => (reads ? [] : [id]))
  )
  // An agent its owner kept out of this Space can't answer here, and a guest
  // answers only in the Space shared with them.
  if (anyLocalSpaceLimits()) {
    for (const [key, participant] of participants) {
      const guest = guestIdOfKey(key)
      const reaches = location
        ? localKeyReaches(key, location)
        : guest === null || guestSpace(guest) !== null
      if (!reaches) withoutThreads.add(participant.id)
    }
  }
  const reader = identity ? guestIdOf(identity) : null
  /** Whose agent each one is, for a guest, who can't tell from its name. */
  const owners = new Map<string, string>()
  if (reader !== null) {
    const shown = participantsOnSharedSpace(guestSpace(reader) ?? "", participants)
    const keyed = new Map([...participants].map(([key, { id }]) => [key, id]))
    for (const [key, { id, kind }] of participants) {
      if (!shown.has(id)) withoutThreads.add(id)
      if (kind === "agent") {
        const guest = guestIdOfKey(key)
        const person = keyed.get(
          guest === null
            ? OWNER_PARTICIPANT_KEY
            : `principal:${guestPrincipalId(guest)}`
        )
        if (person) owners.set(id, person)
      }
      // Former agents still identify their messages, but no longer answer.
      if (isGuestAgentKey(key)) {
        const guest = guestById(guestIdOfKey(key)!)
        if (!guest?.answers || key !== guestAgentKey(guest.id, guest.answers.key))
          withoutThreads.add(id)
      }
    }
  }
  return bindings
    .map((binding) => binding.participant)
    .filter(
      (participant) =>
        participant.id !== actorId && !withoutThreads.has(participant.id)
    )
    .map((participant) => ({
      ...participant,
      defaultIdentityId: defaultConversationIdentityId(participant.id),
      alwaysOn: alwaysOnParticipantIds.has(participant.id) || grokIds.has(participant.id),
      ...(owners.has(participant.id) ? { of: owners.get(participant.id) } : {}),
    }))
}

/** A person's saved identity, or an agent's name, platform, and chosen icon. */

export interface ParticipantPresentation {
  id?: string
  /** An agent's Threads participant, also under the principal IDs it writes with. */
  participantId?: string
  name?: string
  platform?: AgentPlatformId
  icon?: string | null
  /** A person's photo, named by its content. */
  photo?: string
}

/**
 * Current identities as the web app shows them. Agents also carry their
 * platform and chosen icon, including when no longer offered as recipients.
 * Principal IDs alias the same identity for activity and document contributors.
 */
export async function listThreadParticipantsForDisplay(
  identity?: ThreadIdentity,
  location?: ThreadLocation,
  /** False lists who may read there too, as comments allow. */
  replyRequired = true
): Promise<{
  participants: Array<
    ParticipantRef & {
      defaultIdentityId: string
      alwaysOn: boolean
    } & ParticipantPresentation
  >
  presentations: Record<string, ParticipantPresentation>
}> {
  const participants = await listThreadParticipants(identity, location, replyRequired)
  const guest = identity ? guestIdOf(identity) : null
  const presentations =
    guest === null
      ? await buildParticipantPresentations()
      : await presentationsForGuest(guest)
  return {
    participants: participants.map((participant) => ({
      ...participant,
      ...presentations[participant.id],
    })),
    presentations,
  }
}

// Display metadata reads only identity/configuration files, never portable
// Threads. Carry one cached copy with boot/workspace so avatars need no request.
type DisplayPresentations = Record<string, ParticipantPresentation>
let displayCache:
  | { key: string; readers: Map<string, Promise<DisplayPresentations>> }
  | undefined
onWorkspaceChange((event) => {
  if (event.type === "participants" || event.type === "workspaceReset") displayCache = undefined
})

export function cachedParticipantPresentations(readerKey: string, policyRevision = 0): Promise<DisplayPresentations> {
  const key = `${getAppDir()}\0${getWorkspaceRoot()}\0${policyRevision}`
  if (displayCache?.key !== key) displayCache = { key, readers: new Map() }
  let value = displayCache.readers.get(readerKey)
  if (!value) {
    const cache = displayCache
    const pending: Promise<DisplayPresentations> = buildParticipantPresentations().catch(() => {
      if (cache.readers.get(readerKey) === pending) cache.readers.delete(readerKey)
      return {}
    })
    value = pending
    cache.readers.set(readerKey, value)
  }
  return value
}

/** The same, for a guest: only who is on the Space shared with them. */
export async function presentationsForGuest(
  guestId: string
): Promise<DisplayPresentations> {
  const [all, participants] = await Promise.all([
    cachedParticipantPresentations("guests"),
    participantsByKey(),
  ])
  const shown = participantsOnSharedSpace(guestSpace(guestId) ?? "", participants)
  return Object.fromEntries(
    Object.entries(all).filter(([key, { id, participantId }]) =>
      shown.has(participantId ?? id ?? key)
    )
  )
}

async function buildParticipantPresentations(): Promise<Record<string, ParticipantPresentation>> {
  const connections = await listAgentConnections()
  const presentations: Record<string, ParticipantPresentation> =
    Object.fromEntries(
      connections.flatMap((connection) =>
        connection.participant
          ? [
              [
                connection.participant.id,
                {
                  name: connection.displayName,
                  platform: connection.platform,
                  icon: connection.icon,
                },
              ],
            ]
          : []
      )
    )
  // Sign-in agents (Claude, ChatGPT on Cloud) carry what their owner chose.
  const [bindings, signIns, tokens] = await Promise.all([
    participantsByKey(),
    signInPresentations(),
    listTokens(),
  ])
  for (const [key, signIn] of signIns) {
    const participant = bindings.get(key)
    if (!participant || presentations[participant.id]) continue
    presentations[participant.id] = {
      name: participant.name,
      ...(signIn.platform ? { platform: signIn.platform } : {}),
      icon: signIn.icon ?? null,
    }
  }
  for (const grok of await readGrokBots()) {
    const participant = bindings.get(grok.participantKey)
    presentations[grok.participantId] = {
      ...presentations[grok.participantId],
      ...(participant ? { name: participant.name } : {}),
      platform: "grok-bot",
    }
    presentations[grok.principalId] = presentations[grok.participantId]!
  }
  for (const [key, participant] of bindings) {
    if (participant.kind === "human") {
      const photo = participantPhotoHash(participant.id)
      presentations[participant.id] = {
        id: participant.id,
        name: participant.name,
        ...(photo ? { photo } : {}),
      }
    }
    // Only identities this reader may see have a presentation to extend.
    const presentation = presentations[participant.id]
    // A person's entry names its participant as id already.
    if (presentation && participant.kind === "agent") {
      presentation.participantId = participant.id
    }
    if (key.startsWith("principal:") && presentation) {
      presentations[key.slice("principal:".length)] = presentation
    }
    // A Teams agent writes as its actor, which a migrated agent's key doesn't name.
    const teamAgent = presentation && participant.kind === "agent" ? teamAgentForParticipantKey(key) : null
    if (teamAgent && presentation) presentations[teamAgent.actorId] = presentation
  }
  // Activity records credential principals, while Threads use participant IDs.
  // Include rotated credentials so earlier edits retain the agent's avatar.
  for (const token of tokens) {
    if (token.workspace !== getWorkspaceRoot()) continue
    const participant = bindings.get(
      participantKey({ agent: token.agent, principal: token.principal })
    )
    const presentation = participant && presentations[participant.id]
    if (participant?.kind === "agent" && presentation) {
      presentations[`local-token:${token.id}`] = presentation
    }
  }
  return presentations
}

/** Whether a listed thread has left lists; see `isThreadArchived`. */
export function isSummaryArchived(
  summary: Pick<ThreadSummary, "lastMessage" | "lifetime">,
  nowMs: number = Date.now()
): boolean {
  return isThreadArchived(
    { lastMessageAt: summary.lastMessage.createdAt, lifetime: summary.lifetime },
    nowMs
  )
}

/** A listed thread, and the member its last message replies to. */
export interface ListedThread {
  summary: ThreadSummary
  repliedMemberId?: string
}

export async function listThreadSummaries(
  ...query: Parameters<typeof listThreads>
): Promise<ThreadSummary[]> {
  return (await listThreads(...query)).map(({ summary }) => summary)
}

export async function listThreads(
  identity: ThreadIdentity,
  locationInput?: ThreadLocation | string,
  participantId?: string,
  deliveryState?: ThreadDeliveryState,
  /** Leave archived threads out, or return only them. Everything by default. */
  archived?: ThreadArchiveFilter,
  /**
   * Whose deliveries `activity` and `deliveryState` describe: everyone's, as
   * a person's view of the Worktable shows them, or only the caller's, as an
   * agent's list must, so it never takes another agent's request for its own.
   */
  deliveries: "all" | "own" = "all",
  guestReviews?: ReadonlySet<string>
): Promise<ListedThread[]> {
  const location = locationInput
    ? normalizeThreadLocation(locationInput)
    : undefined
  if (location?.kind === "space") {
    const space = await readSpace(location.spaceId)
    if (!space.data) {
      throw new ThreadError(
        "THREAD_SPACE_MISMATCH",
        space.error ?? `Space not found: ${location.spaceId}`
      )
    }
  }
  const actor = (await participantForIdentity(identity)).participant
  // One scan of the threads and one read of the delivery state serve both
  // delivery reconciliation and the list.
  const spaces = await listSpaces()
  const scan = await scanAllThreadDigests(spaces)
  const activities = await reconcileParticipantDeliveries(actor.id, scan)
  const activeSpaceIds = new Set(
    spaces
      .filter((space) => !getSpaceArchiveInfo(space))
      .map((space) => space.id)
  )
  const locationKey = location ? threadLocationKey(location) : undefined
  // Archiving follows the clock, so it is decided per list rather than kept
  // with the digest of a thread file.
  const nowMs = Date.now()
  const threads = scan.threads.filter(({ summary }) => {
    const storedLocation = summary.location
    return (
      (archived === undefined ||
        (isSummaryArchived(summary, nowMs) &&
          !guestReviews?.has(summary.id)) ===
          (archived === "only")) &&
      (locationKey !== undefined
        ? threadLocationKey(storedLocation) === locationKey
        : storedLocation.kind === "worktable" ||
          activeSpaceIds.has(storedLocation.spaceId)) &&
      (!participantId ||
        summary.members.some((member) => member.id === participantId))
    )
  })
  const listed = threads.map(({ summary, requests, replies }) => ({
    // Nobody has written after the last message, so its reply still stands.
    repliedMemberId: replies.find(
      ({ message }) => message.id === summary.lastMessage.id
    )?.memberId,
    summary: {
      ...summary,
      lastMessage: guestMessageForReader(summary.lastMessage, actor.kind === "agent"),
      activity: latestThreadSummaryActivity(
        requests,
        deliveries === "own"
          ? activities(summary.location, summary.id).filter(
              (activity) => activity.participantId === actor.id
            )
          : activities(summary.location, summary.id),
        // An archived thread's open requests to agents no longer wait.
        isSummaryArchived(summary, nowMs)
          ? new Set(
              summary.members
                .filter((member) => member.kind === "agent")
                .map((member) => member.id)
            )
          : undefined
      ),
    },
  }))
  return deliveryState
    ? listed.filter(({ summary }) => summary.activity?.state === deliveryState)
    : listed
}

export interface ViewerThreadRequest {
  location: ThreadLocation
  threadId: string
  threadTitle: string
  messageId: string
  createdAt: string
  excerpt: string
  author: { kind: ParticipantRef["kind"]; id: string; name: string }
  question?: ThreadQuestionSet
  /** The viewer's agent it asks; they are only told. */
  forAgent?: string
}

export interface ViewerDeliveryFailure {
  location: ThreadLocation
  threadId: string
  threadTitle: string
  activity: ThreadActivity
  recipientName?: string
  /** How the message begins. */
  excerpt?: string
}

/**
 * What in the threads waits on the reader, from the pending list: reply
 * requests addressed to them that are still open, and their messages whose
 * delivery failed while the reply request is still open. Every failed request
 * counts, not only each thread's latest.
 *
 * Covers everything outside archived Spaces, or exactly the named Space,
 * archived or not. `spaces` is the current Space list.
 */
export async function listPendingThreadWork(
  identity: ThreadIdentity,
  spaces: SpaceFile[],
  spaceId?: string
): Promise<{
  requests: ViewerThreadRequest[]
  failures: ViewerDeliveryFailure[]
}> {
  const viewer = (await participantForIdentity(identity)).participant
  const activeSpaceIds = new Set(
    spaces
      .filter((space) => !getSpaceArchiveInfo(space))
      .map((space) => space.id)
  )
  const knownSpaceIds = new Set(spaces.map((space) => space.id))
  const reader = identity as TokenIdentity
  const visible = (location: ThreadLocation) =>
    location.kind === "space"
      ? (spaceId
          ? location.spaceId === spaceId && knownSpaceIds.has(spaceId)
          : activeSpaceIds.has(location.spaceId)) &&
        canAccessSpace(location.spaceId, "read", reader)
      : !spaceId && canAccessWorktableThreads("read", reader)
  const requests = (await pendingFor(viewer.id)).flatMap(
    ({ source, forAgent }): ViewerThreadRequest[] =>
      source.kind === "threadRequest" && visible(source.location)
        ? [
            {
              location: source.location,
              threadId: source.threadId,
              threadTitle: source.threadTitle,
              messageId: source.messageId,
              createdAt: source.createdAt,
              excerpt: source.excerpt,
              ...(source.question ? { question: source.question } : {}),
              ...(forAgent ? { forAgent } : {}),
              author: {
                kind: source.from.kind === "person" ? "human" : source.from.kind,
                id: source.from.id,
                name: source.from.name ?? "Someone",
              },
            },
          ]
        : []
  )
  const awaiting = (await pendingFrom(viewer.id)).flatMap(
    ({ source, recipient }) =>
      source.kind === "threadRequest" &&
      recipient.identityId &&
      visible(source.location)
        ? [{ request: source, identityId: recipient.identityId }]
        : []
  )
  if (awaiting.length === 0) return { requests, failures: [] }
  const activities = await readThreadActivities()
  const failures = awaiting.flatMap(({ request, identityId }) =>
    activities(request.location, request.threadId).flatMap(
      (activity): ViewerDeliveryFailure[] =>
        activity.state === "failed" &&
        activity.messageId === request.messageId &&
        activity.identityId === identityId
          ? [
              {
                location: request.location,
                threadId: request.threadId,
                threadTitle: request.threadTitle,
                activity,
                recipientName: request.recipientName,
                excerpt: request.excerpt,
              },
            ]
          : []
    )
  )
  return { requests, failures }
}


export async function readThreadMessages(
  identity: ThreadIdentity,
  threadId: string,
  options: {
    location?: ThreadLocation
    /** @deprecated Use location instead. */
    spaceId?: string
    after?: number
    before?: number
  } = {}
): Promise<ThreadReadResult> {
  const thread = await findThread(
    threadId,
    options.location ??
      (options.spaceId
        ? { kind: "space", spaceId: options.spaceId }
        : undefined)
  )
  const actor = (await participantForIdentity(identity)).participant
  await reconcileParticipantDeliveries(actor.id)
  return readResult(
    threadLocation(thread),
    thread.id,
    { after: options.after, before: options.before },
    actor.id,
    actor.kind === "agent",
    thread
  )
}

export async function readThreadMessage(
  identity: ThreadIdentity,
  input: {
    location?: ThreadLocation
    threadId: string
    messageId: string
  }
) {
  const thread = await findThread(input.threadId, input.location)
  const message = thread.messages.find(
    (candidate) => candidate.id === input.messageId
  )
  if (!message) {
    throw new ThreadError("THREAD_NOT_FOUND", "Message not found")
  }
  const agent = !!message.guestDelivery && (await participantForIdentity(identity)).participant.kind === "agent"
  return { message: messageForClient(thread, message, agent) }
}

/** Whether a thread message still waits on this identity's answer. */
export async function threadAskOpen(input: {
  location?: ThreadLocation
  threadId: string
  messageId: string
  identityId: string
}): Promise<boolean> {
  const thread = await findThread(input.threadId, input.location)
  const message = thread.messages.find(
    (candidate) => candidate.id === input.messageId
  )
  if (!message) {
    throw new ThreadError("THREAD_NOT_FOUND", "Message not found")
  }
  return messageAsks(thread, message).some(
    (ask) => ask.status === "open" && ask.identityId === input.identityId
  )
}

async function threadForManagement(
  identity: ThreadIdentity,
  location: ThreadLocation,
  threadId: string
) {
  const thread = await readThread(location, threadId)
  return {
    thread,
    actor: (await participantForIdentity(identity)).participant,
  }
}

/** A person stops or releases every agent in this shared thread. */
export async function changeThreadAgentReplies(
  identity: ThreadIdentity,
  input: { location: ThreadLocation; threadId: string; stopped: boolean }
): Promise<Thread> {
  if (!personInApp(identity)) throw new ThreadError("FORBIDDEN", "Only a person can stop or let agents reply.")
  const { actor } = await threadForManagement(identity, input.location, input.threadId)
  const thread = await setThreadAgentsStopped(input.location, input.threadId, actor, input.stopped)
  if (input.stopped) {
    for (const member of thread.members.filter((member) => member.kind === "agent")) {
      await retireThreadDelivery({
        participantId: member.id,
        location: input.location,
        threadId: thread.id,
        messageIds: thread.messages.map((message) => message.id),
      })
    }
  }
  return thread
}

export async function renameThreadTitle(input: {
  location: ThreadLocation
  threadId: string
  title: string
  expectedTitle?: string
  onlyIfAutomatic?: boolean
}): Promise<ThreadRenameResult> {
  const thread = await renameThread(input.location, input.threadId, input)
  return {
    threadId: thread.id,
    title: thread.title,
    revision: thread.revision,
    updatedAt: thread.updatedAt,
  }
}

/** Keep a thread, archive it, or return it to the usual quiet-period rule. */
export async function setThreadLifetimeChoice(input: {
  location: ThreadLocation
  threadId: string
  state: ThreadLifetimeState
}): Promise<ThreadLifetimeResult> {
  const thread = await setThreadLifetime(
    input.location,
    input.threadId,
    input.state
  )
  if (input.state === "archived") {
    await import("./thread-guests.ts").then((module) =>
      module.endThreadInvitations(thread)
    )
  }
  const lifetime = threadLifetimeChoice(thread)!
  return {
    threadId: thread.id,
    revision: thread.revision,
    lifetime,
    archived: isStoredThreadArchived(thread, Date.now()),
  }
}

export async function assignResponseRequest(
  identity: ThreadIdentity,
  input: {
    location: ThreadLocation
    threadId: string
    messageId: string
    identityId: string | null
  }
) {
  const { thread, actor } = await threadForManagement(
    identity,
    input.location,
    input.threadId
  )
  const message = thread.messages.find(
    (candidate) => candidate.id === input.messageId
  )
  if (!message) {
    throw new ThreadError("THREAD_NOT_FOUND", "Message not found")
  }
  if (message.authorMemberId !== actor.id && !hasOwnerAuthority(identity)) {
    throw new ThreadError(
      "FORBIDDEN",
      "Only the message author can change its assignment"
    )
  }
  const participantContext =
    input.identityId &&
    !thread.identities.some((candidate) => candidate.id === input.identityId)
      ? await participantContextForUnknownDefaultIdentities(thread.identities, [
          input.identityId,
        ], input.location)
      : undefined
  const addedParticipant = participantContext?.participants[0]
  if (input.identityId) await assertCurrentThreadRecipients(input.location, actor.id, undefined, {responseIdentityId: input.identityId}, thread)
  const { thread: updated, replacedIdentityId } = await assignThreadMessage(
    input.location,
    input.threadId,
    input.messageId,
    input.identityId,
    addedParticipant,
    participantContext?.availableParticipants
  )
  const affectedMemberIds = new Set(
    [replacedIdentityId, input.identityId].flatMap((identityId) => {
      const target = updated.identities.find(
        (candidate) => candidate.id === identityId
      )
      return target ? [target.memberId] : []
    })
  )
  await Promise.all(
    [...affectedMemberIds].map((memberId) =>
      reconcileParticipantDeliveries(memberId)
    )
  )
  return updated
}

/**
 * Add or remove the caller's emoji on a message. It wakes nobody, asks
 * nothing and closes nothing: a request for a reply waits for a reply.
 */
export async function reactToMessage(
  identity: ThreadIdentity,
  input: {
    location?: ThreadLocation
    threadId: string
    messageId: string
    emoji: string
    remove?: boolean
  }
): Promise<{ threadId: string; revision: number; message: ThreadMessage }> {
  const existing = await findThread(input.threadId, input.location)
  const actor = (await participantForIdentity(identity)).participant
  const { thread, message } = await reactToThreadMessage(
    threadLocation(existing),
    existing.id,
    {
      messageId: input.messageId,
      reactor: actor,
      emoji: input.emoji,
      remove: input.remove ?? false,
    }
  )
  return {
    threadId: thread.id,
    revision: thread.revision,
    message: messageForClient(thread, message),
  }
}

/** The reader lets go of what a thread asked them, without replying. */
export async function dismissThreadRequests(
  identity: ThreadIdentity,
  input: { location: ThreadLocation; threadId: string; through?: string }
): Promise<void> {
  const { actor } = await threadForManagement(
    identity,
    input.location,
    input.threadId
  )
  await withdrawThreadRequests(
    input.location,
    input.threadId,
    actor.id,
    input.through
  )
}

/**
 * A person has read an open thread up to this message as it arrived
 * (preview). Their place never moves past the thread's newest message.
 */
export async function markThreadPlace(
  identity: ThreadIdentity,
  input: { location: ThreadLocation; threadId: string; sequence: number }
): Promise<void> {
  if (configuredMcpSurface() !== "preview") return
  const thread = await readThread(input.location, input.threadId)
  const newest = thread.messages.at(-1)?.sequence ?? 0
  const { participant } = await participantForIdentity(identity)
  await moveThreadPlace(
    threadLocation(thread),
    thread.id,
    participant.id,
    Math.min(input.sequence, newest)
  )
}

/**
 * The agent a message's ask names, when that ask is still open, or in one of
 * the other states the caller can finish from.
 */
async function openAskOf(
  input: {
    location: ThreadLocation
    threadId: string
    messageId: string
    identityId: string
  },
  states: readonly ThreadAsk["status"][] = ["open"]
) {
  const thread = await readThread(input.location, input.threadId)
  const asked = thread.identities.find(
    (identity) => identity.id === input.identityId
  )
  const message = thread.messages.find(
    (candidate) => candidate.id === input.messageId
  )
  if (!asked || !message) {
    throw new ThreadError("THREAD_NOT_FOUND", "Message not found")
  }
  if (
    !messageAsks(thread, message).some(
      (ask) =>
        states.includes(ask.status) && ask.identityId === input.identityId
    )
  ) {
    throw new ThreadDeliveryError(
      "DELIVERY_FAILED",
      "This message no longer waits on an answer"
    )
  }
  return {
    participantId: asked.memberId,
    messageId: message.id,
    threadId: thread.id,
    location: threadLocation(thread),
    identityId: asked.id,
  }
}

/** A person starts a failed ask over: its agent gets it again as a new turn. */
export async function retryThreadAsk(input: {
  location: ThreadLocation
  threadId: string
  messageId: string
  identityId: string
}): Promise<void> {
  const delivery = await openAskOf(input)
  await retryThreadDelivery(delivery)
  signalInbox(delivery.participantId)
  // A Grok connection that stopped on a failed wake wakes again for it.
  const grok = (await readGrokBots()).find(
    (connection) => connection.participantId === delivery.participantId
  )
  if (grok?.enabled) await resumeGrokBot(grok)
}

/**
 * A person withdraws a message's ask of one agent: it no longer waits on an
 * answer, and its delivery ends where it stands.
 */
export async function withdrawAsk(input: {
  location: ThreadLocation
  threadId: string
  messageId: string
  identityId: string
}): Promise<void> {
  // Withdrawn already, its delivery may not have ended: a retry finishes it.
  const delivery = await openAskOf(input, ["open", "withdrawn"])
  await withdrawThreadAsk(
    delivery.location,
    delivery.threadId,
    delivery.messageId,
    delivery.identityId
  )
  await retireThreadDelivery(delivery)
}

export async function waitForThreadReply(
  identity: ThreadIdentity,
  input: {
    location?: ThreadLocation
    spaceId?: string
    threadId: string
    after: number
    activityRevision?: number
    waitSeconds?: number
    messageId?: string
    onProgress?: (update: ThreadProgressUpdate) => void | Promise<void>
  }
): Promise<ThreadWaitResult> {
  const preferredLocation =
    input.location ??
    (input.spaceId
      ? { kind: "space" as const, spaceId: input.spaceId }
      : undefined)
  const thread = await findThread(input.threadId, preferredLocation)
  const location = threadLocation(thread)
  const actor = (await participantForIdentity(identity)).participant
  const actorId = actor.id
  // What the wait hands back an agent, it has read: its place moves as far
  // as the result's cursor, past what it returns and what it wrote, and no
  // further than messages a targeted wait leaves for later (preview).
  // The newest message of the reading the result comes from: a cursor
  // asked past the end can't make a place nothing later corrects.
  let snapshotNewest = 0
  const finish = async (result: ThreadWaitResult): Promise<ThreadWaitResult> => {
    if (actor.kind === "agent" && configuredMcpSurface() === "preview")
      await moveThreadPlace(
        location,
        thread.id,
        actorId,
        Math.min(result.cursor, snapshotNewest)
      )
    return result
  }
  const awaitedMessage = input.messageId
    ? thread.messages.find((message) => message.id === input.messageId)
    : undefined
  if (input.messageId && !awaitedMessage) {
    throw new ThreadError(
      "THREAD_NOT_FOUND",
      `Message not found in thread ${thread.id}: ${input.messageId}`
    )
  }
  let activityIdentityId = awaitedMessage?.responseRequest?.identityId
  await reconcileParticipantDeliveries(actorId)
  const deadline =
    Date.now() +
    boundedWaitSeconds(input.waitSeconds ?? MAX_WAIT_SECONDS) * 1000
  let activityRevision =
    input.activityRevision ??
    (input.messageId
      ? -1
      : ((await latestThreadActivity(location, thread.id))?.revision ?? -1))
  while (true) {
    const signalRevision = threadSignalRevision(location, thread.id)
    const freshThread = await readThread(location, thread.id)
    snapshotNewest = freshThread.messages.at(-1)?.sequence ?? 0
    const freshAwaitedMessage = input.messageId
      ? freshThread.messages.find((message) => message.id === input.messageId)
      : undefined
    const expectedResponseMessages = responseMessages(
      freshThread,
      input.messageId
    )
    const current = awaitedResult(
      await readResult(
        location,
        thread.id,
        { after: input.after },
        actorId,
        false,
        freshThread,
        actor.kind === "agent"
      ),
      actorId,
      input.after,
      input.messageId,
      expectedResponseMessages
    )
    const replies = current.messages
    const expectedReplyIdentityId =
      freshAwaitedMessage?.responseRequest?.identityId
    if (expectedReplyIdentityId !== activityIdentityId) {
      activityIdentityId = expectedReplyIdentityId
      activityRevision = -1
    }
    const requestedActivities = input.messageId
      ? (await getThreadActivities(location, thread.id)).filter(
          (activity) =>
            activity.messageId === input.messageId &&
            (!expectedReplyIdentityId ||
              activity.identityId === expectedReplyIdentityId)
        )
      : []
    const activity = input.messageId
      ? latestActivity(requestedActivities)
      : await latestThreadActivity(location, thread.id)
    if (replies.length > 0 && !expectedReplyIdentityId) {
      return finish({ ...current, messages: replies, activity, timedOut: false })
    }
    if (input.messageId && expectedReplyIdentityId) {
      if (activity && activity.revision > activityRevision) {
        activityRevision = activity.revision
        await input.onProgress?.({ activity })
      }
      if (
        expectedActivityTerminal(
          freshAwaitedMessage
            ? messageAssignment(freshThread, freshAwaitedMessage)
            : undefined,
          activity
        )
      ) {
        return finish({
          ...current,
          messages: replies,
          activity,
          timedOut: false,
        })
      }
    } else if (activity && activity.revision > activityRevision) {
      activityRevision = activity.revision
      await input.onProgress?.({ activity })
      if (activity.state === "failed" || activity.state === "replied") {
        return finish({
          ...current,
          messages: replies,
          activity,
          timedOut: false,
        })
      }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      return finish({ ...current, messages: replies, activity, timedOut: true })
    }
    const changed = await waitForThreadSignal(
      location,
      thread.id,
      remaining,
      signalRevision
    )
    if (!changed) {
      const finalThread = await readThread(location, thread.id)
      snapshotNewest = finalThread.messages.at(-1)?.sequence ?? 0
      const final = awaitedResult(
        await readResult(
          location,
          thread.id,
          { after: input.after },
          actorId,
          false,
          finalThread,
          actor.kind === "agent"
        ),
        actorId,
        input.after,
        input.messageId,
        responseMessages(finalThread, input.messageId)
      )
      const finalExpectedReplyIdentityId = input.messageId
        ? finalThread.messages.find((message) => message.id === input.messageId)
            ?.responseRequest?.identityId
        : undefined
      const finalActivities = input.messageId
        ? (await getThreadActivities(location, thread.id)).filter(
            (activity) =>
              activity.messageId === input.messageId &&
              (!finalExpectedReplyIdentityId ||
                activity.identityId === finalExpectedReplyIdentityId)
          )
        : []
      return finish({
        ...final,
        activity: input.messageId
          ? latestActivity(finalActivities)
          : await latestThreadActivity(location, thread.id),
        timedOut: true,
      })
    }
  }
}

/**
 * Bring a participant's delivery state in line with the thread files. When
 * neither a thread file nor the delivery state changed since the last time,
 * this takes no lock and writes nothing.
 */
export async function reconcileParticipantDeliveries(
  participantId: string,
  knownScan?: ThreadDigestScan,
  /** This claim asks for comments, so they join even before it is recorded. */
  options: { comments?: boolean } = {}
): Promise<ThreadActivityLookup> {
  const deliveries: ReconcileThreadDeliveryInput[] = []
  const scan = knownScan ?? (await scanAllThreadDigests())
  for (const { summary: thread, requests } of scan.threads) {
    for (const request of requests) {
      const responseRequest = request.responseRequest
      if (responseRequest.status === "withdrawn") continue
      const targetIdentity = thread.identities.find(
        (candidate) => candidate.id === responseRequest.identityId
      )
      if (targetIdentity?.memberId !== participantId) continue
      deliveries.push({
        messageId: request.messageId,
        threadId: thread.id,
        location: thread.location,
        authorId: request.authorMemberId,
        participantId,
        identityId: responseRequest.identityId,
        replied: request.repliedAt !== undefined,
        createdAt: request.createdAt,
        repliedAt: request.repliedAt,
        threadRevision: thread.revision,
      })
    }
  }
  // Comments sent to an agent whose runtime takes them join its deliveries;
  // nobody else claims them. The revision is read first, so anything the
  // list sees after it is newer than the snapshot.
  if (options.comments || (await takesComments(participantId)))
    await reconcileCommentTurns(participantId)
  return reconcileThreadDeliveries(participantId, deliveries, {
    retireMissing: scan.complete,
    scannedLocations: scan.locations,
    threads: scan.threads.map(({ summary: thread }) => ({
      threadId: thread.id,
      location: thread.location,
      revision: thread.revision,
    })),
    sourceStamp: scan.stamp,
  })
}

/** One comment in a batch, with what an agent needs to act on it. */
export interface ClaimedComment {
  annotationId: string
  requestId: string
  /** The commented passage, when the comment is on one. */
  quote?: string
  /** The words that asked: the comment, or the reply that asked again. */
  body: string
  /** Who asked, as a thread member, so the owner rule reads it as it does a message. */
  from: {
    id: string
    kind: "human" | "agent" | "system"
    name: string
    /**
     * For an agent, the person who connected it, as `connectedBy.author`
     * says for the lead: each author on a page is judged on its own.
     */
    connectedBy?: string | null
  }
  replies: Array<{ from: string; body: string }>
}

/**
 * The members of a thread in a shared Space who are on another side of it
 * than this agent, by name: guests for the owner's agents, everyone but their
 * own person's for a guest's.
 */
async function outsidersFor(
  thread: Thread,
  participantId: string
): Promise<Map<string, string>> {
  const location = threadLocation(thread)
  if (location.kind !== "space" || !spaceHadGuests(location.spaceId))
    return new Map()
  const sides = await sharedSpaceSides()
  const own = sides.get(participantId) ?? null
  return new Map(
    thread.members.flatMap((member) =>
      member.kind !== "system" && (sides.get(member.id) ?? null) !== own
        ? [[member.id, member.name] as const]
        : []
    )
  )
}

/** The message as a runtime that knows guests reads it: from one. */
function asGuestMessage(
  message: ThreadMessage,
  outsiders: ReadonlyMap<string, string>
): ThreadMessage {
  const name = outsiders.get(message.authorMemberId)
  return name === undefined || message.guestDelivery
    ? message
    : {
        ...message,
        guestDelivery: {
          guestId: message.authorMemberId,
          format: "plain",
          name,
          questionIds: [],
          reviewer: null,
        },
      }
}

/** What every claim hands a runtime: the lead it reports against, and the turn's lease. */
type HandedDelivery = Omit<ClaimedDelivery, "comments" | "turnId" | "messages">

/**
 * The turn's messages a person wrote in reply to one of this agent's own:
 * they don't ask, but they get a response rather than a quiet end.
 */
function personRepliesIn(
  thread: Thread,
  agentId: string,
  turn: ReadonlyArray<{ message: ThreadMessage; ask: boolean }>
): { personReplies?: string[] } {
  const people = new Set(
    thread.members.flatMap((member) => (member.kind === "human" ? [member.id] : []))
  )
  const replies = turn.flatMap(({ message, ask }) => {
    if (ask || !people.has(message.authorMemberId)) return []
    // The stored relation, however the reply was made: inReplyTo, or the
    // app's reply to the message it answers.
    const replied = repliedIdentity(thread, message)
    const identity = thread.identities.find((candidate) => candidate.id === replied)
    return identity?.memberId === agentId ? [message.id] : []
  })
  return replies.length ? { personReplies: replies } : {}
}

/** A thread turn, as a runtime that reads turns whole is handed it. */
export interface ClaimedTurn {
  /** The same on every retry of this turn. */
  id: string
  messages: ThreadMessage[]
  /** The messages that ask you to answer; answer each with responseTo. */
  asks: string[]
  /**
   * A person's replies to your own messages: each gets a response, even one
   * saying what you can't do from here. Absent when there are none.
   */
  personReplies?: string[]
  /** Who connected each agent that wrote in the turn, by member id. */
  connectedBy: Record<string, string | null>
}

/**
 * The comments waiting for an agent on one page, handed out together under
 * one lease: one turn answers them, through worktable_delivery_report.
 */
export interface ClaimedCommentDelivery extends HandedDelivery {
  /** The turn, the same on every retry of it. */
  batchId: string
  kind: "comments"
  page: { spaceId: string; path: string; title: string; id?: string }
  comments: ClaimedComment[]
  connectedBy: ConnectedBy
}

type ClaimedThreadMessage = Exclude<
  Awaited<ReturnType<typeof claimNextDelivery>>,
  ClaimedCommentDelivery | null
>

/** A thread message for this identity, never a comment. */
export async function claimNextThreadDelivery(
  identity: ThreadIdentity,
  waitSeconds = MAX_WAIT_SECONDS,
  supportedThreadLocationVersion?: 2
): Promise<ClaimedThreadMessage | null> {
  return (await claimNextDelivery(
    identity,
    waitSeconds,
    supportedThreadLocationVersion
  )) as ClaimedThreadMessage | null
}

/**
 * The replies to this agent and messages to the room here that it has seen:
 * it wrote in the thread after them, or read or let go of them (preview).
 * Decided from the thread and the pending list's marks, as their waiting
 * items are, never from whether a delivery record is still there, so a turn
 * never brings one again whatever was or wasn't cleaned up before. Other
 * lines, such as what was said during a turn, aren't judged here.
 */
async function linesSeenBy(
  thread: Thread,
  participantId: string,
  messages: readonly ThreadMessage[]
): Promise<Set<string>> {
  if (!messages.length || configuredMcpSurface() !== "preview") return new Set()
  const identities = thread.identities
    .filter((identity) => identity.memberId === participantId)
    .map((identity) => identity.id)
  const rooms = new Set(threadRoomMessages(thread))
  const lines = messages.filter((message) => {
    const replied = repliedIdentity(thread, message)
    return rooms.has(message.id) || (replied !== undefined && identities.includes(replied))
  })
  if (!lines.length) return new Set()
  const lastWrote = Math.max(
    -1,
    ...thread.messages
      .filter((message) => message.authorMemberId === participantId)
      .map((message) => message.sequence)
  )
  const seen = new Set(
    lines
      .filter((message) => message.sequence < lastWrote)
      .map((message) => message.id)
  )
  const rest = lines.filter((message) => !seen.has(message.id))
  if (rest.length)
    for (const id of await settledLines(
      thread.id,
      identities,
      rest.map((message) => message.id)
    ))
      seen.add(id)
  return seen
}

/** Whether a claim that came back empty passed over a guest's message. */
export async function passedOverGuest(identity: ThreadIdentity): Promise<boolean> {
  return guestMessageWaits((await resolveParticipant(identity)).participant.id)
}

/** The next thread message or, when the runtime takes them, page of comments. */
export async function claimNextDelivery(
  identity: ThreadIdentity,
  waitSeconds = MAX_WAIT_SECONDS,
  supportedThreadLocationVersion?: 2,
  options: {
    comments?: boolean
    /** The runtime can distinguish an external guest from its owner. */
    guestMessages?: boolean
    /** The runtime reads a thread turn whole (preview). */
    turns?: boolean
    /**
     * The credential may read threads. Without it, a runtime gets only what
     * asks it, never other messages said while it held a turn.
     */
    readsThreads?: boolean
    /** Aborts when the caller goes away: the wait ends and takes nothing. */
    signal?: AbortSignal
  } = {}
): Promise<
  | ClaimedCommentDelivery
  | (HandedDelivery & {
      thread: ThreadReadResult["thread"]
      message: ThreadReadResult["messages"][number]
      /**
       * For a runtime that reads turns whole: every message waiting for it in
       * this conversation, oldest first, and which of them ask it to answer.
       * The rest came while it last held the conversation, to read.
       */
      turn?: ClaimedTurn
      /**
       * Who connected the agent this delivery is for, and who connected the
       * author when that is an agent. An adapter that acts on its own machine
       * decides from these whose messages it runs.
       */
      connectedBy: ConnectedBy
      /** Whether someone named the thread, rather than its first message. */
      titleChosen: boolean
    })
  | null
> {
  const { participant, threadLocationVersion } = await resolveParticipant(
    identity,
    {
      threadLocationVersion: supportedThreadLocationVersion,
    }
  )
  await observeGrokBotCandidate(identity, participant)
  const grok = await grokBotPolicy(participant.id)
  if (grok && grok.principalId !== identity.principal.id) return null
  // Read the signal revision before reconciling: a portable edit that lands
  // while reconciliation scans the old file must still wake this wait.
  let signalRevision = inboxSignalRevision(participant.id)
  await reconcileParticipantDeliveries(participant.id, undefined, {
    comments: options.comments === true,
  })
  const deadline = Date.now() + boundedWaitSeconds(waitSeconds) * 1000
  // Only a claim that waits for work waits for a page to settle.
  const waits = boundedWaitSeconds(waitSeconds) > 0
  // Requests in threads this identity cannot currently reply in stay queued;
  // they arrive if access returns.
  const isDeliverable = (location: ThreadLocation) =>
    location.kind === "space"
      ? canAccessSpace(location.spaceId, "edit")
      : canAccessWorktableThreads("edit")
  const { signal } = options
  while (true) {
    if (signal?.aborted) return null
    const allowWorktable = threadLocationVersion === 2
    const claim = await claimThreadDelivery(participant.id, {
      allowWorktable,
      isDeliverable,
      authenticatedPrincipalId: identity.principal.id,
      allowComments: options.comments === true,
      guestMessages: options.guestMessages === true,
      turns: options.turns === true,
      readsThreads: options.readsThreads !== false,
      settle: waits,
    })
    if (claim?.comments) {
      const handed = await commentClaim(claim, participant.id, signal)
      // A page that can't be read now, or whose caller has gone, waits for a
      // later claim, not this one.
      if (handed === "unavailable") return null
      if (handed) return handed
      continue
    }
    if (claim) {
      let thread: Awaited<ReturnType<typeof readThread>>
      try {
        thread = await readThread(claim.location, claim.threadId)
      } catch (error) {
        if (error instanceof TeamAccessError) {
          // Access changed after the claim; release it to wait for access.
          await failThreadDelivery({
            messageId: claim.messageId,
            leaseId: claim.leaseId,
            participantId: participant.id,
            retryable: true,
            spendAttempt: false,
            code: "ACCESS_CHANGED",
            message: "Access to this thread changed while it was being delivered.",
          })
          continue
        }
        if (
          error instanceof ThreadError &&
          (error.code === "THREAD_NOT_FOUND" ||
            error.code === "THREAD_SPACE_MISMATCH")
        ) {
          await failThreadDelivery({
            messageId: claim.messageId,
            leaseId: claim.leaseId,
            participantId: participant.id,
            retryable: false,
            code: "THREAD_NOT_FOUND",
            message: "The portable thread for this delivery no longer exists.",
          })
          continue
        }
        throw error
      }
      const targetIdentity = thread.identities.find(
        (candidate) => candidate.id === claim.identityId
      )
      const targetMember = targetIdentity
        ? thread.members.find(
            (candidate) => candidate.id === targetIdentity.memberId
          )
        : undefined
      const present = targetIdentity?.memberId === participant.id &&
        targetIdentity.status === "active" &&
        targetMember !== undefined
      // Each message of the turn is checked as it is now: an ask must still
      // wait on this identity, and a message to read must still be there.
      // A line that asks nothing must still be one the agent hasn't seen.
      const current: Array<{ message: ThreadMessage; ask: boolean }> = []
      const stale: string[] = []
      let missing = false
      const mentions = mentionAsksByMessage(thread)
      const seen = await linesSeenBy(
        thread,
        participant.id,
        (claim.messages ?? []).flatMap((member) => {
          if (member.ask) return []
          const message = thread.messages.find(
            (candidate) => candidate.id === member.messageId
          )
          return message ? [message] : []
        })
      )
      for (const member of claim.messages ?? []) {
        const message = thread.messages.find(
          (candidate) => candidate.id === member.messageId
        )
        missing ||= !message
        const applies =
          message !== undefined &&
          threadAgentMessageAllowed(thread, message) &&
          present &&
          (member.ask
            ? messageAsks(thread, message, mentions).some(
                (ask) => ask.status === "open" && ask.identityId === claim.identityId
              )
            : !seen.has(message.id))
        if (applies) current.push({ message, ask: member.ask })
        else stale.push(member.messageId)
      }
      if (!current.length) {
        await failThreadDelivery({
          messageId: claim.messageId,
          leaseId: claim.leaseId,
          participantId: participant.id,
          ...(missing
            ? {
                retryable: false,
                code: "THREAD_NOT_FOUND",
                message: "The portable message for this delivery no longer exists.",
              }
            : {
                canonicalThreadRevision: thread.revision,
                retryable: false,
                code: "DELIVERY_RETIRED",
                message: "This message is no longer assigned to this identity.",
              }),
        })
        continue
      }
      if (stale.length) {
        await releaseFromTurn({
          participantId: participant.id,
          leaseId: claim.leaseId,
          messageIds: stale,
        })
      }
      // Old runtimes see the approving participant as the portable author.
      // Never hand them a guest request, including inside a mixed turn. Only
      // the guest's messages leave the turn: the rest of it goes out, and so
      // does whatever else waits for this agent.
      // In a shared Space, what someone from another side of it wrote is a
      // guest's message to this agent too, with nobody's invitation to check.
      const outsiders = await outsidersFor(thread, participant.id)
      const guests = current.filter(
        (item) =>
          item.message.guestDelivery || outsiders.has(item.message.authorMemberId)
      )
      if (guests.length) {
        const asked = guests.filter(
          (item) => item.ask && item.message.guestDelivery
        )
        const allowed = asked.length
          ? await import("./thread-guests.ts")
              .then((module) =>
                module.guestDeliveriesAllowed(
                  thread,
                  asked.map((item) => item.message),
                  claim.identityId
                )
              )
              .catch(() => new Set<string>())
          : new Set<string>()
        const closed = asked.filter((item) => !allowed.has(item.message.id))
        const unsupported = options.guestMessages
          ? []
          : guests.filter((item) => !closed.includes(item))
        for (const [items, reason] of [
          [
            closed,
            {
              code: "GUEST_REQUEST_CLOSED",
              message: "Guest access is no longer available.",
            },
          ],
          [unsupported, { awaitConnector: true }],
        ] as const) {
          if (!items.length) continue
          await releaseFromTurn({
            participantId: participant.id,
            leaseId: claim.leaseId,
            messageIds: items.map((item) => item.message.id),
            ...reason,
          })
          for (const item of items) current.splice(current.indexOf(item), 1)
        }
        // None of the turn is left: look for the agent's next message.
        if (!current.length) continue
      }
      const lead = current.find((item) => item.ask) ?? current[0]!
      const message = lead.message
      // The message the claim named may just have left the turn: from here
      // the lease is held, and given back, by one that is still in it.
      const holding = { ...claim, messageId: message.id }
      // The thread as this claim read it is what the turn shows: a message
      // written after this read is checked against later, whatever its time.
      if (options.turns)
        await noteTurnReadThrough(
          participant.id,
          claim.leaseId,
          thread.messages.at(-1)?.sequence ?? 0
        )
      const author = thread.members.find(
        (candidate) => candidate.id === message.authorMemberId
      )
      let connectedBy: ConnectedBy
      // For a turn read whole: who connected each agent that wrote in it, so
      // the owner rule judges every author on their own.
      const agentOwners: Record<string, string | null> = {}
      try {
        const inSpace =
          claim.location.kind === "space" ? claim.location.spaceId : undefined
        connectedBy = await deliveryConnectedBy(
          participant.id,
          author?.kind === "agent" ? author.id : null,
          inSpace
        )
        if (options.turns) {
          for (const { message: item } of current) {
            const writer = thread.members.find(
              (candidate) => candidate.id === item.authorMemberId
            )
            if (writer?.kind !== "agent" || writer.id in agentOwners) continue
            agentOwners[writer.id] = (
              await deliveryConnectedBy(participant.id, writer.id, inSpace)
            ).author
          }
        }
      } catch (error) {
        // Not knowing is not the same as nobody: hand the claim back unspent
        // rather than deliver it without its facts, and let this claim fail
        // so the agent comes back for it.
        await failThreadDelivery({
          messageId: holding.messageId,
          leaseId: holding.leaseId,
          participantId: participant.id,
          retryable: true,
          spendAttempt: false,
          code: "CONNECTED_BY_UNAVAILABLE",
          message: "Worktable could not tell who connected this agent.",
        })
        throw error
      }
      if (signal?.aborted) {
        await handBackAbandoned(holding, participant.id)
        return null
      }
      const { turnId, messages: _members, ...handed } = holding
      void _members
      // What its turn hands the agent, it reads: its place moves to the
      // newest message of the thread it returns (preview).
      if (configuredMcpSurface() === "preview")
        await moveThreadPlace(
          claim.location,
          thread.id,
          participant.id,
          Math.max(message.sequence, thread.messages.at(-1)?.sequence ?? 0)
        )
      const read = (item: ThreadMessage) =>
        guestMessageForReader(asGuestMessage(item, outsiders), true)
      return {
        // A runtime reports against the lead; the lease is the turn's.
        ...handed,
        thread:
          outsiders.size || thread.messages.some((m) => m.guestDelivery)
            ? { ...thread, messages: thread.messages.map(read) }
            : thread,
        message: read(message),
        connectedBy,
        // An adapter asks its agent for a topic only while none was chosen.
        titleChosen: threadTitleChosen(thread),
        ...(options.turns
          ? {
              turn: {
                id: turnId,
                messages: current.map((item) => read(item.message)),
                asks: current.flatMap((item) =>
                  item.ask ? [item.message.id] : []
                ),
                ...personRepliesIn(thread, participant.id, current),
                connectedBy: agentOwners,
              },
            }
          : {}),
      }
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) return null
    const eligibleAt = await nextThreadDeliveryEligibleAt(participant.id, {
      allowWorktable,
      isDeliverable,
      allowComments: options.comments === true,
      guestMessages: options.guestMessages === true,
      settle: waits,
    })
    if (eligibleAt !== undefined && eligibleAt <= Date.now()) continue
    const waitMs = Math.min(
      remaining,
      eligibleAt === undefined ? remaining : eligibleAt - Date.now()
    )
    const changed = await waitForInboxSignal(
      participant.id,
      waitMs,
      signalRevision,
      signal
    )
    if (
      !changed &&
      (waitMs >= remaining || isWorkspaceDraining() || signal?.aborted)
    )
      return null
    if (changed) {
      signalRevision = inboxSignalRevision(participant.id)
      await reconcileParticipantDeliveries(participant.id, undefined, {
        comments: options.comments === true,
      })
    }
  }
}

/**
 * The comments a claim leased, each checked as a thread claim is: still
 * open, still for this agent. Ones that no longer apply are retired; null
 * when none is left.
 */
async function commentClaim(
  claim: ClaimedDelivery,
  participantId: string,
  signal?: AbortSignal
): Promise<ClaimedCommentDelivery | "unavailable" | null> {
  const refs = claim.comments!
  const spaceId = refs[0]!.spaceId
  const comments: ClaimedComment[] = []
  const gone: string[] = []
  let path: string | undefined
  for (const ref of refs) {
    let annotation: Awaited<ReturnType<typeof readAnnotation>> | null
    try {
      annotation = await readAnnotation(spaceId, ref.annotationId)
    } catch (error) {
      if (!commentMissing(error)) {
        // Access that changed or storage that failed may come back: the
        // page waits again, with its attempt returned.
        await failThreadDelivery({
          messageId: claim.messageId,
          leaseId: claim.leaseId,
          participantId,
          retryable: true,
          spendAttempt: false,
          code: "COMMENT_UNAVAILABLE",
          message: "A comment couldn't be read just now.",
        })
        return "unavailable"
      }
      annotation = null
    }
    const request = annotation?.requests?.find((r) => r.id === ref.requestId)
    if (
      !annotation ||
      annotation.status === "resolved" ||
      request?.status !== "open" ||
      request.to.id !== participantId
    ) {
      gone.push(ref.requestId)
      continue
    }
    const target = annotation.target as { docPath?: string; widgetId?: string }
    path ??= target.docPath ?? target.widgetId
    const asked = request.requestedIn
      ? annotation.thread.find((message) => message.id === request.requestedIn)
      : undefined
    const author = asked?.author ?? annotation.author
    const quote = (annotation.target as { quote?: string }).quote
    const body = asked?.body ?? annotation.body
    // A person's words changed after they asked, by anyone who can edit the
    // page's comments, aren't theirs to vouch for, as the pending list
    // already treats them. The runtime's owner rule refuses such an author.
    const rewritten =
      author.type === "user" &&
      request.textHash !== undefined &&
      request.textHash !== askingTextHash(body)
    comments.push({
      annotationId: annotation.id,
      requestId: request.id,
      ...(quote ? { quote } : {}),
      body,
      from: rewritten
        ? { id: "", kind: "system", name: "an edited comment" }
        : await commentAuthor(author, spaceId),
      replies: annotation.thread.map((message) => ({
        from: message.author.name ?? message.author.id,
        body: message.body,
      })),
    })
  }
  for (const requestId of gone)
    await closeCommentDelivery(participantId, requestId, "withdrawn")
  if (!comments.length || !path) {
    if (comments.length)
      for (const comment of comments)
        await closeCommentDelivery(participantId, comment.requestId, "withdrawn")
    return null
  }
  const { identities } = await readDocumentIdentities(spaceId).catch(() => ({
    identities: null,
  }))
  const found = [...(identities?.current.entries() ?? [])].find(
    ([, document]) => document.path === path
  )
  const title = found?.[1].title ?? path
  const lead = comments[0]!
  let connectedBy: ConnectedBy
  try {
    connectedBy = await deliveryConnectedBy(
      participantId,
      lead.from.kind === "agent" ? lead.from.id : null,
      spaceId
    )
    const agents = new Map<string, string | null>()
    for (const comment of comments) {
      if (comment.from.kind !== "agent") continue
      if (!agents.has(comment.from.id))
        agents.set(
          comment.from.id,
          (await deliveryConnectedBy(participantId, comment.from.id, spaceId))
            .author
        )
      comment.from.connectedBy = agents.get(comment.from.id)!
    }
  } catch (error) {
    // Nothing reached the runtime: the page waits again, attempt returned.
    await failThreadDelivery({
      messageId: claim.messageId,
      leaseId: claim.leaseId,
      participantId,
      retryable: true,
      spendAttempt: false,
      code: "COMMENT_UNAVAILABLE",
      message: "A comment couldn't be read just now.",
    })
    throw error
  }
  if (signal?.aborted) {
    await handBackAbandoned(claim, participantId)
    return "unavailable"
  }
  // Shown to the agent's runtime now: Delivered, as a notice would mark it.
  markPendingDelivered(
    comments.map((comment) => `cmt:${comment.annotationId}:${comment.requestId}`)
  )
  const { comments: _refs, turnId, messages: _messages, ...rest } = claim
  void _refs
  void _messages
  return {
    ...rest,
    batchId: turnId,
    // The lease is reported against the first comment still in the batch.
    messageId: lead.requestId,
    threadId: lead.annotationId,
    kind: "comments",
    // The page's id, when it has one, stays the same when it is renamed.
    page: { spaceId, path, title, ...(found ? { id: found[0] } : {}) },
    comments,
    connectedBy,
  }
}

/**
 * A lease whose caller went away before it was handed over: nobody will
 * answer it, so it waits for the next claim with its attempt returned.
 */
async function handBackAbandoned(
  claim: Pick<ClaimedDelivery, "messageId" | "leaseId">,
  participantId: string
): Promise<void> {
  await failThreadDelivery({
    messageId: claim.messageId,
    leaseId: claim.leaseId,
    participantId,
    retryable: true,
    spendAttempt: false,
    code: "CLAIM_ABANDONED",
    message: "The agent's runtime went away while claiming this delivery.",
  })
}

/** Whether reading a comment failed because it is gone, not for now. */
function commentMissing(error: unknown): boolean {
  return (
    (error instanceof DocumentAnnotationError && error.reason === "not-found") ||
    (error instanceof Error && /^Annotation not found:/.test(error.message))
  )
}

/**
 * The thread member an agent's comments come from. Comments name the
 * agent's credential; members are bound to it by its participant key.
 */
async function agentParticipantId(
  principalId: string,
  spaceId: string
): Promise<string | null> {
  const guest = guestKeyOfCredential(principalId, spaceId)
  const seen = guest === null && participantForPrincipal(principalId)
  if (seen) return seen
  const byKey = await participantsByKey()
  const direct = byKey.get(guest ?? `principal:${principalId}`)
  if (direct) return direct.id
  const workspace = getWorkspaceRoot()
  for (const token of await listTokens()) {
    if (token.workspace !== workspace || token.principal.id !== principalId)
      continue
    const bound = byKey.get(participantKey(token))
    if (bound) return bound.id
  }
  return null
}

/** A comment's author as a thread member, when they are one. */
async function commentAuthor(
  author: { type: string; id: string; name?: string },
  spaceId: string
): Promise<ClaimedComment["from"]> {
  const kind =
    author.type === "user" ? "human" : author.type === "agent" ? "agent" : "system"
  const name = author.name ?? (kind === "human" ? "Owner" : author.id)
  if (kind === "human" && currentTeamWorktable()) {
    const member = listTeamMembers().find((m) => m.actorId === author.id)
    if (member) {
      const { participant } = await resolveParticipant(
        identityForTeamMember(member)
      )
      return { id: participant.id, kind, name: member.name }
    }
  }
  if (kind === "human" && !currentTeamWorktable()) {
    const key = `principal:${author.id}`
    if (guestIdOfKey(key) !== null) {
      const guest = (await participantsByKey()).get(key)
      return { id: guest?.id ?? author.id, kind, name: guest?.name ?? name }
    }
    const { participant } = await resolveParticipant(ownerIdentity())
    return { id: participant.id, kind, name }
  }
  if (kind === "agent") {
    const id = await agentParticipantId(author.id, spaceId)
    if (id) return { id, kind, name }
  }
  return { id: author.id, kind, name }
}

/**
 * Who wrote a message on a comment, as a person or agent a reply can be
 * told to: the participant a newer reply names, or the author mapped to one.
 */
export async function commentWriterParticipant(
  message: {
    author: { type: string; id: string; name?: string }
    by?: string
  },
  spaceId: string
): Promise<AnnotationRecipient | null> {
  if (message.by) {
    const participant = await findParticipant(message.by).catch(() => null)
    if (participant && participant.kind !== "system") {
      return { id: participant.id, kind: participant.kind, name: participant.name }
    }
  }
  const from = await commentAuthor(message.author, spaceId)
  if (from.kind === "system" || !from.id.startsWith("ptc_")) return null
  return { id: from.id, kind: from.kind, name: from.name }
}

// A comment sent to an agent wakes its waiting claim at once, and one that
// stops waiting closes its delivery with the reason.
onPendingChange((change) => {
  if (change.entry.kind !== "comment") return
  const participantId = change.entry.recipient.participantId
  if (change.type === "added") {
    signalInbox(participantId)
    return
  }
  if (change.type !== "closed") return
  const source = change.entry.source
  if (source.kind !== "comment") return
  void closeCommentDelivery(participantId, source.requestId, change.reason).catch(
    () => {
      console.error("[Worktable] A comment delivery could not be closed")
    }
  )
})

/**
 * A runtime's answer to a page of comments: posted as its reply on each one
 * its lease still holds open, then the batch is done. Comments the agent
 * answered itself during the turn are left out. A retry after a lost answer
 * finds the batch done and posts nothing again.
 */
/** Whether a comment still asks this agent to answer it. */
export async function commentRequestOpen(
  spaceId: string,
  annotationId: string,
  requestId: string,
  participantId: string
): Promise<boolean> {
  const annotation = await readAnnotation(spaceId, annotationId).catch(
    (error: unknown) => {
      if (commentMissing(error)) return null
      throw error
    }
  )
  const request = annotation?.requests?.find((r) => r.id === requestId)
  return (
    !!annotation &&
    annotation.status !== "resolved" &&
    request?.status === "open" &&
    request.to.id === participantId
  )
}

export async function replyToCommentBatch(
  identity: ThreadIdentity,
  input: { messageId: string; leaseId: string; body: string }
): Promise<ThreadActivity> {
  const { participant } = await participantForIdentity(identity)
  const author = {
    type: "agent" as const,
    id: identity.principal.id,
    name: participant.name,
  }
  try {
    return await commitCommentBatchReply(
      { participantId: participant.id, ...input },
      async (waiting) => {
        for (const ref of waiting) {
          // Answered already, by the agent itself or by an earlier try of
          // this reply that failed partway: it gets no second answer.
          if (
            !(await commentRequestOpen(
              ref.spaceId,
              ref.annotationId,
              ref.requestId,
              participant.id
            ))
          )
            continue
          const result = await replyAnnotation(
            ref.spaceId,
            ref.annotationId,
            input.body,
            author,
            { replier: { participantId: participant.id, kind: "agent" } }
          )
          wsManager.broadcast(ref.spaceId, {
            type: "annotation_update",
            spaceId: ref.spaceId,
            data: {
              annotationId: ref.annotationId,
              annotation: result.annotation,
              event: "replied",
            },
          })
        }
      }
    )
  } catch (error) {
    if (error instanceof ThreadDeliveryError && error.code === "LEASE_LOST") {
      const done = await commentBatchReplied(participant.id, input.leaseId)
      if (done) return done
    }
    throw error
  }
}

async function deliveryActor(identity: ThreadIdentity): Promise<string> {
  return (await participantForIdentity(identity)).participant.id
}

export async function acceptDelivery(
  identity: ThreadIdentity,
  messageId: string,
  leaseId: string
) {
  return acceptThreadDelivery({
    messageId,
    leaseId,
    participantId: await deliveryActor(identity),
  })
}

export async function progressDelivery(
  identity: ThreadIdentity,
  input: {
    messageId: string
    leaseId: string
    phase: "working" | "receiving"
    receivedCharacters?: number
  }
) {
  return progressThreadDelivery({
    ...input,
    participantId: await deliveryActor(identity),
  })
}

export async function failDelivery(
  identity: ThreadIdentity,
  input: {
    messageId: string
    leaseId: string
    retryable: boolean
    code: string
    message: string
  }
) {
  return failThreadDelivery({
    ...input,
    participantId: await deliveryActor(identity),
  })
}
