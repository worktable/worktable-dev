import type { PendingItem } from "@worktable/types"
import { guestDatabase } from "./visitor-comment-store.ts"
import { ownerIdentity } from "./auth.ts"
import { teamsEnabled } from "./team-database.ts"
import { findTeamMemberById } from "./team-members.ts"
import { identityForTeamMember } from "./team-identity.ts"
import { writtenInAppByPerson } from "./written-in-app.ts"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import {
  ThreadFileName,
  threadLifetimeChoice,
  messageAsks,
  mentionAsksByMessage,
  threadFileMarkdown,
  type GuestAgent,
  type GuestInvitation,
  type GuestPost,
  type GuestQuestion,
  type GuestView,
  type Thread,
  type ThreadActivity,
  type ThreadLocation,
  type ThreadMessage,
} from "@worktable/types"
import type { TokenIdentity } from "./token-store.ts"
import {
  authorizeShareAction,
  currentSharingPolicy,
  effectiveExpiresAt,
  expiryAllowed,
  sharerOf,
} from "./share-policy.ts"
import { isHosted } from "./hosted.ts"
import { labEnabled } from "./labs.ts"
import { getOwnerSubject } from "./oauth-jwt.ts"
import {
  runWithTeamIdentity,
  requireTeamAgentAdministrator,
  teamAgentForParticipantKey,
} from "./team-policy.ts"
import {
  participantKey,
  participantsByKey,
  resolveParticipant,
} from "./participant-store.ts"
import { canAccessSpace, canAccessWorktableThreads } from "./team-policy.ts"
import {
  listThreadParticipantsForDisplay,
  postThreadMessageWithStored,
} from "./thread-service.ts"
import { getThreadActivities } from "./thread-delivery-store.ts"
import {
  threadFilesIn,
  openThreadFile,
  openThreadUpload,
  keepThreadUpload,
  threadUploadAdmission,
  removeThreadUpload,
} from "./thread-files.ts"
import { stageUploadBody } from "./file-uploads.ts"
import { pinnedFileStream } from "./file-revision.ts"
import { filesEnabled } from "./files-enabled.ts"
import { readThread, threadsDir, threadTitleChosen } from "./thread-store.ts"
import {
  verifyShareLinkPassword,
  hashSharePassword,
} from "./share-link-credentials.ts"
import {
  visitorCommentNamespace,
  visitorNamespaceStillCurrent,
} from "./visitor-comment-access.ts"
import {
  check,
  GuestError,
  serialized,
  reviewRows,
  reviewTargets,
  digest,
  guestBytes,
  invites,
  saveInvite,
  type Invite,
  type Namespace,
} from "./thread-guest-store.ts"

const day = 86400000
const fileLimit = 4 * 1024 * 1024
export const settings = z.object({
  access: z.enum(["view", "participate", "ask"]),
  review: z.enum(["both", "questions", "off"]),
  agents: z.array(z.string().max(100)).max(10),
  approveJoin: z.boolean(),
  expiresAt: z.number().int().positive(),
})
export const passwordInput = z.string().min(8).max(128)
export const guestInput = z.object({
  op: z.enum(["read", "join", "post", "file", "wait"]),
  device: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  name: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[^\p{C}\r\n]+$/u)
    .optional(),
  password: z.string().max(128).optional(),
  agent: z.string().max(100).optional(),
  inReplyTo: z.string().min(1).max(100).optional(),
  id: z.string().max(100).optional(),
  body: z.string().max(12000).default(""),
  files: z
    .array(z.object({ name: ThreadFileName, data: z.string().max(5600000) }))
    .max(5)
    .default([]),
  cursor: z.string().max(100).optional(),
})
export function canInvite(
  identity: TokenIdentity,
  location: ThreadLocation,
  access: Invite["access"] = "view"
) {
  const policy = currentSharingPolicy()
  const level = access === "view" ? "view" : "comment"
  if (
    !labEnabled("sharedThreads") ||
    policy.paused ||
    !policy.levels.includes(level) ||
    (level === "comment" && !policy.allowComments)
  )
    return false
  return location.kind === "space"
    ? canAccessSpace(location.spaceId, "edit", identity) &&
        authorizeShareAction(identity, "create", location.spaceId, {
          policy,
          level,
        }).allowed
    : policy.spaces.mode === "all" &&
        canAccessWorktableThreads("edit", identity) &&
        authorizeShareAction(identity, "oversee", null, { policy }).allowed
}
export function ended(inv: Invite) {
  return (
    !!inv.closed ||
    (effectiveExpiresAt(inv, currentSharingPolicy()) ?? 0) <= Date.now()
  )
}
export function validateAccess(
  inv: Invite,
  identity: TokenIdentity,
  thread: Thread
) {
  check(!inv.paused)
  validateInvitation(inv, identity, thread)
}
function validateInvitation(
  inv: Invite,
  identity: TokenIdentity,
  thread: Thread
) {
  check(
    !ended(inv) &&
      inv.personKey === participantKey(identity) &&
      canInvite(identity, thread.location, inv.access)
  )
  check(!currentSharingPolicy().requirePassword || inv.passwordHash)
  check(
    threadLifetimeChoice(thread)?.state !== "archived" &&
      thread.messages.some((m) => m.id === inv.anchor)
  )
}
// Rebuild the reviewer from current membership. The link carries no owner
// credential, member grants or user-controlled identity fields.
export function reviewer(inv: Invite): TokenIdentity {
  if (teamsEnabled()) {
    const member = findTeamMemberById(inv.owner.id)
    check(member)
    return identityForTeamMember(member)
  }
  const identity = ownerIdentity()
  if (isHosted()) {
    const subject = getOwnerSubject()
    check(subject && inv.owner.id === "workos:" + subject)
    identity.principal = {
      ...identity.principal,
      id: inv.owner.id,
      displayName: inv.owner.name,
    }
  }
  return identity
}
export async function eligibleAgents(identity: TokenIdentity, thread: Thread) {
  const { participants: available } = await listThreadParticipantsForDisplay(
    identity,
    thread.location,
    true
  )
  const members = teamsEnabled()
    ? new Map([...(await participantsByKey())].map(([key, p]) => [p.id, key]))
    : null
  const agents: GuestAgent[] = []
  for (const candidate of thread.identities) {
    if (
      candidate.status !== "active" ||
      !available.some(
        (a) =>
          a.kind === "agent" &&
          a.id === candidate.memberId &&
          (!a.alwaysOn || a.platform === "openclaw" || a.platform === "hermes")
      )
    )
      continue
    if (members) {
      const key = members.get(candidate.memberId)
      const agent = key ? teamAgentForParticipantKey(key) : null
      if (!agent) continue
      try {
        requireTeamAgentAdministrator(agent.id, identity)
      } catch {
        continue
      }
    } else if (isHosted()) continue
    agents.push({ id: candidate.id, name: candidate.name })
  }
  return agents
}
export async function configure(
  inv: Invite,
  input: z.infer<typeof settings>,
  agents: GuestAgent[],
  identity: TokenIdentity,
  password?: string | null
) {
  const policy = currentSharingPolicy()
  check(
    canInvite(identity, inv.location, input.access),
    "Sharing with this access is unavailable."
  )
  check(
    input.expiresAt > Date.now() &&
      expiryAllowed(input.expiresAt, policy, inv.createdAt),
    "Choose an earlier expiration date."
  )
  if (input.access !== "ask") {
    input.agents = []
    input.review = "both"
  } else
    check(
      input.agents.length &&
        input.agents.every((id) => agents.some((a) => a.id === id)),
      "Choose an available agent."
    )
  if (password !== undefined) {
    inv.passwordHash = password ? await hashSharePassword(password) : undefined
    inv.passwordRevision++
    if (inv.device) inv.device = undefined
  }
  check(!policy.requirePassword || inv.passwordHash, "A password is required.")
  for (const post of inv.posts) {
    if (!post.request) continue
    if (!input.agents.includes(post.request) || input.review === "both")
      post.review = "both"
    if (!input.agents.includes(post.request) && !post.decision)
      post.decision = "declined"
  }
  Object.assign(inv, input)
}
export function newInvite(
  thread: Thread,
  identity: TokenIdentity,
  input: z.infer<typeof settings>,
  history: boolean,
  note: string
): Invite {
  check(
    threadLifetimeChoice(thread)?.state !== "archived",
    "Reopen this thread first."
  )
  return {
    ...input,
    id: randomUUID(),
    version: 0,
    thread: thread.id,
    location: thread.location,
    owner: sharerOf(identity),
    personKey: participantKey(identity),
    title:
      history || threadTitleChosen(thread) ? thread.title : "Shared thread",
    anchor: thread.messages.at(-1)!.id,
    createdAt: Date.now(),
    note,
    history: history
      ? Object.fromEntries(
          eligibleHistory(thread).map((m) => [m.id, version(m)])
        )
      : {},
    passwordRevision: 0,
    paused: false,
    posts: [],
    answers: {},
  }
}
function eligibleHistory(thread: Thread) {
  const previous = new Set(
    thread.messages
      .filter((m) => m.guestDelivery || thread.guestAudience?.[m.id])
      .map((m) => m.id)
  )
  const mentions = mentionAsksByMessage(thread)
  for (const m of thread.messages)
    if (m.guestDelivery || thread.guestAudience?.[m.id])
      for (const ask of messageAsks(thread, m, mentions))
        if (ask.respondedBy) previous.add(ask.respondedBy)
  return thread.messages.filter((m) => !previous.has(m.id))
}
export function candidates(inv: Invite, thread: Thread) {
  const anchor = thread.messages.findIndex((m) => m.id === inv.anchor)
  const newer = new Set(thread.messages.slice(anchor + 1).map((m) => m.id))
  return eligibleHistory(thread)
    .filter((m) => newer.has(m.id) && !inv.history[m.id])
    .reverse()
    .map((m) => ({ ...ordinaryPost(thread, m), version: version(m) }))
}
function version(m: ThreadMessage) {
  return digest([m.id, m.authorIdentityId, m.body, m.createdAt])
}
function ordinaryPost(thread: Thread, m: ThreadMessage): GuestPost {
  return {
    id: m.id,
    name:
      thread.identities.find((i) => i.id === m.authorIdentityId)?.name ??
      "Member",
    kind:
      thread.members.find((a) => a.id === m.authorMemberId)?.kind === "agent"
        ? "agent"
        : "person",
    at: Date.parse(m.createdAt),
    body: m.body,
    files: filesEnabled() ? threadFilesIn(m.body) : [],
  }
}
function postView(p: GuestQuestion): GuestPost {
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    at: p.at,
    body: p.body,
    files: filesEnabled() ? p.files : [],
    inReplyTo: p.inReplyTo,
    activity: p.activity,
    agent: p.agent,
    agentId: p.request,
    status: p.status,
  }
}

/** Both the preview and the live visitor are built from the same allowlist. */
export function project(
  inv: Invite,
  thread: Thread,
  agents: GuestAgent[],
  activity: ThreadActivity[] = [],
  recording?: string
) {
  const allowed = agents.filter(
    (a) => inv.access === "ask" && inv.agents.includes(a.id)
  )
  const messages = new Map(thread.messages.map((m) => [m.id, m]))
  const origins = new Map<string, string[]>()
  const mentions = mentionAsksByMessage(thread)
  for (const message of thread.messages)
    for (const ask of messageAsks(thread, message, mentions)) {
      if (ask.respondedBy)
        origins.set(ask.respondedBy, [
          ...(origins.get(ask.respondedBy) ?? []),
          message.id,
        ])
    }
  const published = new Map<string, GuestPost>()
  for (const m of thread.messages) {
    if (!thread.guestAudience?.[m.id] && inv.history[m.id] === version(m))
      published.set(m.id, ordinaryPost(thread, m))
  }
  if (inv.note)
    published.set(inv.id, {
      id: inv.id,
      name: inv.owner.name,
      kind: "person",
      body: inv.note,
      at: inv.createdAt,
      files: [],
    })
  const posts: GuestQuestion[] = inv.posts.map((item) => {
    const p = { ...item }
    const source = p.forwarded ? messages.get(p.forwarded) : undefined
    if (p.kind === "person" && p.forwarded) {
      if (
        !source ||
        thread.guestAudience?.[source.id] !== inv.id ||
        inv.deliveries?.[source.id] !== version(source)
      )
        return p
      p.body = source.body
      p.files = filesEnabled() ? threadFilesIn(source.body) : []
    }
    if (p.request) {
      p.status =
        p.decision === "declined"
          ? "Kept between you and " + inv.owner.name
          : !source
            ? "Awaiting review"
            : undefined
      if (source) {
        const ask = messageAsks(thread, source, mentions).find(
          (a) => a.identityId === p.request
        )
        const answer = ask?.respondedBy
          ? messages.get(ask.respondedBy)
          : undefined
        const state = activity.find(
          (a) => a.messageId === source.id && a.identityId === p.request
        )?.state
        if (!ask || ask.status === "withdrawn" || state === "failed")
          p.status = "Couldn’t get a reply"
        else
          p.activity =
            state === "working" || state === "receiving" ? "working" : "queued"
        if (answer && thread.guestAudience?.[answer.id] === "private") {
          delete p.activity
        } else if (answer && answer.authorIdentityId === p.request) {
          const hash = version(answer)
          const decision = inv.answers[answer.id]
          const auto =
            recording === answer.id &&
            !decision &&
            p.review !== "both" &&
            inv.review !== "both" &&
            allowed.some((a) => a.id === p.request) &&
            thread.messages[thread.messages.indexOf(answer) - 1]?.id ===
              source.id &&
            origins.get(answer.id)?.length === 1 &&
            (source.guestDelivery?.guestId === inv.id ||
              thread.guestAudience?.[source.id] === inv.id) &&
            (!answer.inReplyTo || answer.inReplyTo === source.id)
          const choice =
            decision?.version === hash
              ? decision.decision
              : auto
                ? "released"
                : undefined
          p.reply = { id: answer.id, version: hash, decision: choice }
          // Finish the guest's progress indicator without announcing an unpublished answer.
          delete p.status
          delete p.activity
          if (choice === "released") {
            const shared = ordinaryPost(thread, answer)
            // A late share is new to the guest. Put it after intervening messages
            // and after their last-read timestamp, even when the answer is older.
            if (decision) shared.at = decision.at
            published.set(answer.id, shared)
          }
        }
      }
    }
    published.set(p.id, postView(p))
    return p
  })
  // Resolve quotes only within this invitation's current visible history.
  for (const post of published.values()) {
    if (post.inReplyTo && !published.has(post.inReplyTo)) delete post.inReplyTo
    if (post.agentId && !allowed.some((a) => a.id === post.agentId))
      delete post.agentId
    if (post.kind === "agent") {
      const author = messages.get(post.id)?.authorIdentityId
      post.agentId = allowed.find((a) => a.id === author)?.id
    }
  }
  // A single allowed agent in a group is still a group conversation.
  // Only suggest an implicit recipient for a one-to-one chat. An omitted
  // agent on a post always means a private message to the owner.
  const directAgentId =
    inv.agents.length === 1 &&
    thread.members.length === 2 &&
    thread.members.some((m) => m.kind === "human") &&
    allowed.length === 1
      ? allowed[0]?.id
      : undefined
  const view: GuestView = {
    directAgentId,
    title: inv.title,
    reviewer: inv.owner.name,
    access: inv.access,
    review: inv.review,
    expiresAt: effectiveExpiresAt(inv, currentSharingPolicy())!,
    agents: allowed,
    posts: [...published.values()].sort((a, b) => a.at - b.at),
  }
  const {
    id,
    createdAt,
    paused,
    approveJoin,
    note,
    name,
    waiting,
    access,
    review,
    expiresAt,
  } = inv
  const panel: GuestInvitation = {
    id,
    joined: !!inv.device && !inv.waiting,
    directAgentId,
    createdAt,
    paused,
    approveJoin,
    note,
    name,
    waiting,
    access,
    review,
    expiresAt,
    version: inv.version,
    agents: inv.agents,
    password: !!inv.passwordHash,
    ended: ended(inv),
    posts,
  }
  return { view, panel }
}

export async function download(
  inv: Invite,
  thread: Thread,
  view: GuestView,
  id?: string
) {
  check(id && filesEnabled())
  const file = view.posts.flatMap((p) => p.files).find((f) => f.id === id)
  check(file)
  if (inv.posts.some((p) => p.files.some((f) => f.id === id)))
    return guestBytes(inv.id, id).toString("base64")
  check(file.size <= fileLimit, "Ask the sender for a smaller file.")
  const found = await openThreadFile(threadsDir(thread.location), thread, id)
  check(found && found.file.name === file.name && found.file.size === file.size)
  return Buffer.from(
    await new Response(
      pinnedFileStream(found.pinned, 0, file.size)
    ).arrayBuffer()
  ).toString("base64")
}

function checkGuestFileQuota(inv: Invite, all: GuestQuestion[], bytes: number) {
  const usage = (posts: GuestQuestion[]) =>
    posts.reduce((sum, p) => sum + p.files.reduce((n, f) => n + f.size, 0), 0)
  check(
    usage(inv.posts) + bytes <= 32 * 1024 * 1024 &&
      usage(all) + bytes <= 128 * 1024 * 1024,
    "File storage is full. Send text instead."
  )
}

// A normal owner send is addressed to the invitation the composer showed.
// Conversation-only messages stay in the visitor store. A shared question
// enters the source thread as the owner and follows the same release rules
// as an approved guest question.
export async function sendOwnerMessage(
  ns: Namespace,
  inv: Invite,
  identity: TokenIdentity,
  thread: Thread,
  view: GuestView,
  input: {
    key: string
    body: string
    agent?: string
    attachmentIds: string[]
    inReplyTo?: string
  }
) {
  check(
    inv.device && inv.name && !inv.waiting && inv.access !== "view",
    "This person can no longer receive messages."
  )
  check(
    input.agent === view.directAgentId,
    "The audience changed. Review your message before sending."
  )
  const id = digest([inv.id, input.key])
  if (inv.posts.some((p) => p.id === id)) return thread
  const attached = threadFilesIn(input.body)
  check(
    (!attached.length || filesEnabled()) &&
      attached.length === input.attachmentIds.length &&
      attached.every((f) => input.attachmentIds.includes(f.id)),
    "Attach the files again before sharing."
  )
  check(
    attached.reduce((size, f) => size + f.size, 0) <= fileLimit,
    "Share up to 4 MB at a time."
  )
  const post: GuestQuestion = {
    id,
    kind: "person",
    name: inv.owner.name,
    body: input.body,
    at: Date.now(),
    files: [],
    inReplyTo: view.posts.find((p) => p.id === input.inReplyTo)?.id,
  }
  const agent = view.agents.find((a) => a.id === input.agent)
  if (agent) {
    const { message } = await postThreadMessageWithStored(identity, {
      location: inv.location,
      threadId: inv.thread,
      body: input.body,
      idempotencyKey: "shared-" + id,
      guestAudience: inv.id,
      responseIdentityId: agent.id,
      notifyIdentityIds: [],
      inReplyTo: thread.messages.find((m) => m.id === post.inReplyTo)?.id,
      responseTo: null,
    })
    ;(inv.deliveries ??= {})[message.id] = version(message)
    inv.posts.push({
      ...post,
      body: "",
      agent: agent.name,
      request: agent.id,
      review: inv.review,
      forwarded: message.id,
      decision: "sent",
    })
    await saveInvite(ns, inv)
    return readThread(inv.location, inv.thread)
  }
  if (attached.length)
    checkGuestFileQuota(
      inv,
      invites(ns, inv.thread).flatMap((i) => i.posts),
      attached.reduce((size, f) => size + f.size, 0)
    )
  const files: { id: string; bytes: Buffer }[] = []
  const participant = attached.length
    ? (await resolveParticipant(identity)).participant
    : undefined
  for (const file of attached) {
    const upload =
      participant && (await openThreadUpload(participant.id, file.id))
    check(
      upload &&
        upload.fileName === file.name &&
        upload.pinned.size === file.size,
      "Attach the files again before sharing."
    )
    const bytes = Buffer.from(
      await new Response(
        pinnedFileStream(upload.pinned, 0, file.size)
      ).arrayBuffer()
    )
    check(bytes.length === file.size)
    files.push({ id: file.id, bytes })
    post.files.push(file)
    post.body = post.body.replace(threadFileMarkdown(file), "").trim()
  }
  validateAccess(inv, identity, thread)
  inv.posts.push(post)
  await saveInvite(ns, inv, undefined, files)
  if (participant)
    for (const file of files) await removeThreadUpload(participant.id, file.id)
  return thread
}

export async function deliver(
  ns: Namespace,
  inv: Invite,
  identity: TokenIdentity,
  ids: string[],
  direct = false
) {
  const posts = inv.posts.filter((p) => ids.includes(p.id))
  check(ids.length === posts.length, "Review these questions again.")
  const agent = posts[0]?.request
  check(
    posts.length &&
      agent &&
      inv.agents.includes(agent) &&
      posts.every(
        (p) =>
          p.request === agent && p.review === posts[0]?.review && !p.decision
      )
  )
  const participant = (await resolveParticipant(identity)).participant
  const questionIds = posts.map((p) => p.id)
  const idempotencyKey = "guest-" + digest([inv.id, questionIds])
  const staged: string[] = []
  try {
    const latest = await readThread(inv.location, inv.thread)
    const saved = latest.messages.find(
      (m) =>
        m.idempotencyKey === idempotencyKey &&
        m.guestDelivery?.guestId === inv.id
    )
    let forwarded = saved
    if (!forwarded) {
      const lines: string[] = []
      for (const post of posts) {
        for (const file of post.files) {
          check(
            filesEnabled() && staged.length < 10,
            "Send fewer files together."
          )
          const bytes = guestBytes(inv.id, file.id)
          const upload = await stageUploadBody(
            new Response(bytes),
            fileLimit,
            threadUploadAdmission(participant.id, bytes.length)
          )
          check(upload)
          const stored = await keepThreadUpload(
            participant.id,
            file.name,
            upload
          )
          staged.push(stored.id)
          lines.push(threadFileMarkdown(stored))
        }
      }
      for (const post of posts) if (post.body) lines.push(post.body)
      const body = lines.join("\n\n")
      check(
        body.length <= 100000 &&
          threadFilesIn(body).every((f) => staged.includes(f.id)),
        "Send fewer messages together and remove private file links."
      )
      check(await visitorNamespaceStillCurrent(ns))
      const current = await readThread(inv.location, inv.thread)
      validateAccess(inv, identity, current)
      check(
        (await eligibleAgents(identity, current)).some((a) => a.id === agent),
        "This agent is no longer available."
      )
      check(
        invites(ns, inv.thread).find((i) => i.id === inv.id)?.version ===
          inv.version
      )
      const result = await postThreadMessageWithStored(identity, {
        location: inv.location,
        threadId: inv.thread,
        body,
        idempotencyKey,
        notifyIdentityIds: [],
        responseIdentityId: agent,
        responseTo: null,
        // Only quote a message already in the source conversation. A
        // private exchange is never copied into an agent's context.
        inReplyTo:
          posts.length === 1 && posts[0]?.inReplyTo
            ? current.messages.find((m) => m.id === posts[0]?.inReplyTo)?.id
            : undefined,
        guestDelivery: {
          format: "plain",
          guestId: inv.id,
          questionIds,
          name: inv.name!,
          reviewer: direct ? null : inv.owner.name,
        },
      })
      forwarded = result.message
    }
    ;(inv.deliveries ??= {})[forwarded.id] = version(forwarded)
    for (const p of posts) {
      p.forwarded = forwarded.id
      p.decision = "sent"
      p.decidedAt = Date.now()
    }
    await saveInvite(ns, inv)
  } finally {
    for (const id of staged) removeThreadUpload(participant.id, id)
  }
}

/**
 * Re-check queued requests at handoff, including requests made while offline.
 * Each stands on its own: one that closed doesn't hold back the others.
 */
export async function guestDeliveriesAllowed(
  thread: Thread,
  messages: ThreadMessage[],
  agent: string
): Promise<Set<string>> {
  return serialized(thread.id, async () => {
    const ns = await visitorCommentNamespace()
    const records = invites(ns, thread.id)
    const allowed = new Set<string>()
    for (const m of messages) {
      const guest = m.guestDelivery
      const inv = records.find((i) => i.id === guest?.guestId)
      if (
        !guest?.questionIds.length ||
        !inv ||
        inv.deliveries?.[m.id] !== version(m) ||
        inv.access !== "ask" ||
        !inv.agents.includes(agent) ||
        !guest.questionIds.every((id) =>
          inv.posts.some(
            (p) => p.id === id && p.forwarded === m.id && p.request === agent
          )
        )
      )
        continue
      try {
        const identity = reviewer(inv)
        await runWithTeamIdentity(identity, async () => {
          validateAccess(inv, identity, thread)
          check(
            (await eligibleAgents(identity, thread)).some((a) => a.id === agent)
          )
        })
        allowed.add(m.id)
      } catch (error) {
        if (!(error instanceof GuestError)) throw error
      }
    }
    return (await visitorNamespaceStillCurrent(ns)) ? allowed : new Set()
  })
}

export async function visit(
  ns: Namespace,
  inv: Invite,
  identity: TokenIdentity,
  input: z.infer<typeof guestInput>
) {
  const device = digest(input.device)
  check(
    !inv.device || inv.device === device,
    "This link has already been claimed. Ask the inviter to approve a different browser."
  )
  let thread = await readThread(inv.location, inv.thread)
  if (inv.paused) {
    // Only a browser that already claimed the link can wait for a resume.
    // Older guest pages also clear their content on a waiting response.
    check(inv.device === device && (input.op === "read" || input.op === "wait"))
    validateInvitation(inv, identity, thread)
    return { waiting: true, paused: true, cursor: digest([inv.id, "paused"]) }
  }
  validateAccess(inv, identity, thread)
  if (!inv.device) {
    if (input.op !== "join")
      return {
        join: true,
        password: !!inv.passwordHash,
        approval: inv.approveJoin || !!inv.name,
        access: inv.access,
        review: inv.review,
        expiresAt: inv.expiresAt,
      }
    check(input.name, "Enter your name.")
    if (inv.passwordHash)
      check(
        input.password &&
          (await verifyShareLinkPassword(
            inv,
            input.password,
            inv.passwordHash
          )),
        "Check the password and try again."
      )
    inv.waiting = inv.approveJoin || !!inv.name
    inv.name ??= input.name
    inv.device = device
    validateAccess(inv, identity, thread)
    await saveInvite(ns, inv)
  }
  if (inv.waiting)
    return { waiting: true, cursor: digest([inv.id, inv.version]) }
  const agents =
    inv.access === "ask" ? await eligibleAgents(identity, thread) : []
  if (input.op === "post") {
    check(
      inv.access !== "view" &&
        input.id &&
        z.string().uuid().safeParse(input.id).success
    )
    const prior = inv.posts.find((p) => p.id === input.id)
    if (!prior) {
      check(
        input.body.trim() || input.files.length,
        "Write something or attach a file."
      )
      const agent = agents.find(
        (a) => a.id === input.agent && inv.agents.includes(a.id)
      )
      check(!input.agent || agent, "Choose an available agent.")
      if (input.inReplyTo)
        check(
          project(inv, thread, agents).view.posts.some(
            (p) => p.id === input.inReplyTo
          ),
          "This message is no longer shared."
        )
      const files = input.files.map((f) => {
        check(filesEnabled() && /^[a-zA-Z0-9+/]*={0,2}$/.test(f.data))
        return {
          id: "att_" + digest(randomUUID()).slice(0, 32),
          bytes: Buffer.from(f.data, "base64"),
          name: f.name,
        }
      })
      const bytes = files.reduce((n, f) => n + f.bytes.length, 0)
      check(bytes <= fileLimit, "Attach up to 4 MB at a time.")
      const all = invites(ns, inv.thread).flatMap((i) => i.posts)
      const recent = (p: GuestQuestion) => p.at > Date.now() - day
      checkGuestFileQuota(inv, all, bytes)
      check(
        inv.posts.filter(recent).length < 150 &&
          all.filter(recent).length < 600 &&
          (!agent ||
            (inv.posts.filter((p) => p.request && recent(p)).length < 40 &&
              all.filter((p) => p.request && recent(p)).length < 120 &&
              inv.posts.filter((p) => p.request && !p.decision).length < 20)),
        "Too many requests. Try again later."
      )
      inv.posts.push({
        id: input.id,
        kind: "guest",
        name: inv.name!,
        body: input.body,
        inReplyTo: input.inReplyTo,
        at: Date.now(),
        files: files.map((f) => ({
          id: f.id,
          name: f.name,
          size: f.bytes.length,
        })),
        ...(agent
          ? { request: agent.id, agent: agent.name, review: inv.review }
          : {}),
      })
      validateAccess(inv, identity, thread)
      await saveInvite(ns, inv, undefined, files)
    }
    const post = inv.posts.find((p) => p.id === input.id)!
    if (
      post.request &&
      !post.decision &&
      post.review === "off" &&
      inv.review === "off"
    ) {
      await deliver(ns, inv, identity, [post.id], true)
      thread = await readThread(inv.location, inv.thread)
    }
  }
  const activity = inv.posts.some((p) => p.forwarded)
    ? await getThreadActivities(thread.location, thread.id)
    : []
  const { view } = project(inv, thread, agents, activity)
  const data =
    input.op === "file"
      ? await download(inv, thread, view, input.id)
      : undefined
  check(await visitorNamespaceStillCurrent(ns))
  validateAccess(inv, identity, thread)
  return { view, cursor: digest(view), data, version: inv.version }
}

export async function endThreadInvitations(thread: Thread) {
  if (!guestDatabase()) return
  const ns = await visitorCommentNamespace()
  await serialized(thread.id, async () => {
    for (const inv of invites(ns, thread.id))
      if (!inv.closed) {
        inv.closed = true
        delete inv.device
        await saveInvite(ns, inv)
      }
  })
}

export async function recordGuestAnswer(
  thread: Thread,
  message: ThreadMessage
) {
  const ns = await visitorCommentNamespace()
  const mentions = mentionAsksByMessage(thread)
  if (thread.guestAudience?.[message.id] === "private") return
  const targets = new Set<string>()
  for (const m of thread.messages) {
    const guest = m.guestDelivery?.guestId ?? thread.guestAudience?.[m.id]
    if (
      guest &&
      guest !== "private" &&
      messageAsks(thread, m, mentions).some(
        (ask) => ask.respondedBy === message.id
      )
    )
      targets.add(guest)
  }
  if (!targets.size) return
  await serialized(thread.id, async () => {
    for (const inv of invites(ns, thread.id)) {
      if (
        !targets.has(inv.id) ||
        ended(inv) ||
        inv.answers[message.id] ||
        inv.awaiting?.[message.id]
      )
        continue
      let agents: GuestAgent[] = []
      try {
        const owner = reviewer(inv)
        validateAccess(inv, owner, thread)
        agents = await eligibleAgents(owner, thread)
      } catch {
        /* Keep it for review. */
      }
      const { panel } = project(inv, thread, agents, [], message.id)
      const post = panel.posts.find((p) => p.reply?.id === message.id)
      if (!post?.reply) continue
      if (post.reply.decision === "released")
        inv.answers[message.id] = {
          version: post.reply.version,
          decision: "released",
          at: Date.now(),
        }
      else (inv.awaiting ??= {})[message.id] = post.id
      await saveInvite(ns, inv)
    }
  })
}

export async function pendingGuestReviews(
  identity: TokenIdentity,
  spaceId?: string
) {
  type Review = Extract<PendingItem, { kind: "threadRequest" }>
  const grouped = new Map<string, Review>()
  if (
    !writtenInAppByPerson(identity) ||
    identity.operatorVerification ||
    !guestDatabase()
  )
    return []
  const ns = await visitorCommentNamespace()
  for (const row of reviewRows(ns, participantKey(identity))) {
    const i: Invite = JSON.parse(row.payload)
    const space = i.location.kind === "space" ? i.location.spaceId : null
    if (
      (spaceId && spaceId !== space) ||
      i.paused ||
      ended(i) ||
      !canInvite(identity, i.location, i.access)
    )
      continue
    // Older indexes counted unpublished replies. Recheck the stored invitation
    // so those entries disappear even before the next invitation update.
    const targets = reviewTargets(i)
    if (!targets.length) continue
    const previous = grouped.get(i.thread)
    if (previous) {
      previous.guestReviews = (previous.guestReviews ?? 0) + targets.length
      continue
    }
    grouped.set(i.thread, {
      id: "guest:" + i.thread,
      kind: "threadRequest",
      threadId: i.thread,
      threadTitle: i.title,
      spaceId: space,
      guestReviews: targets.length,
      at: new Date(row.changed).toISOString(),
      messageId: "guest_" + targets[0],
      from: {
        kind: "person",
        id: "guest:" + i.id,
        name: (i.name ?? "Visitor") + " (guest)",
      },
      excerpt: "Guest review",
    })
  }
  return [...grouped.values()]
}
