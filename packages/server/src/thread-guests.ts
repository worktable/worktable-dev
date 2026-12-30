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
  THREAD_FILE_LIMIT,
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
import {
  agentsWithoutGuests,
  getThreadActivities,
  GUEST_MESSAGE_WAITS,
} from "./thread-delivery-store.ts"
import {
  threadFilesIn,
  openThreadFile,
  keepThreadUpload,
  threadUploadAdmission,
  removeThreadUpload,
} from "./thread-files.ts"
import { stageUploadBody } from "./file-uploads.ts"
import {
  forgetGuestUploads,
  guestUploads,
  keepGuestPiece,
  MESSAGE_FILE_BYTES,
  PIECE_BYTES,
} from "./thread-guest-uploads.ts"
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
/** What an older guest page sends and opens in one request. */
const INLINE_FILE_BYTES = 4 * 1024 * 1024
export const settings = z.object({
  access: z.enum(["view", "participate", "ask"]),
  review: z.enum(["both", "questions", "off"]),
  agents: z.array(z.string().max(100)).max(10),
  approveJoin: z.boolean(),
  expiresAt: z.number().int().positive(),
})
export const passwordInput = z.string().min(8).max(128)
export const guestInput = z.object({
  op: z.enum(["read", "join", "post", "file", "piece", "wait"]),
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
  /** Files already sent in pieces for this message, in order. */
  uploads: z
    .array(
      z.object({
        name: ThreadFileName,
        size: z.number().int().nonnegative().max(MESSAGE_FILE_BYTES),
      })
    )
    .max(THREAD_FILE_LIMIT)
    .default([]),
  /** A piece of a file: which of the message's files, where it starts. */
  index: z
    .number()
    .int()
    .min(0)
    .max(THREAD_FILE_LIMIT - 1)
    .optional(),
  from: z.number().int().nonnegative().optional(),
  data: z
    .string()
    .max(Math.ceil(PIECE_BYTES / 3) * 4)
    .optional(),
  cursor: z.string().max(100).optional(),
})
function decoded(data: string) {
  check(/^[a-zA-Z0-9+/]*={0,2}$/.test(data))
  return Buffer.from(data, "base64")
}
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
/** Whether this browser joined with the link, or was let in later. */
export function joinedWith(inv: Invite, device: string) {
  return inv.device === device || !!inv.browsers?.includes(device)
}
export function forgetBrowsers(inv: Invite) {
  delete inv.device
  delete inv.browsers
  delete inv.asking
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
  const guestless = await agentsWithoutGuests()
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
    agents.push({
      id: candidate.id,
      name: candidate.name,
      ...(guestless.has(candidate.memberId) ? { outdated: true } : {}),
    })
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
    forgetBrowsers(inv)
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
/** What the guest hasn't seen and the inviter may still share, newest first. */
export function candidates(inv: Invite, thread: Thread) {
  return eligibleHistory(thread)
    .filter((m) => !shows(inv, m))
    .reverse()
    .map((m) => ({ ...ordinaryPost(thread, m), version: version(m) }))
}
/** Whether this message of the thread is on the guest's page as it now reads. */
function shows(inv: Invite, m: ThreadMessage) {
  const decision = inv.answers[m.id]
  const hash = version(m)
  return (
    inv.history[m.id] === hash ||
    (decision?.decision === "released" && decision.version === hash)
  )
}
function version(m: ThreadMessage) {
  return digest([m.id, m.authorIdentityId, m.body, m.createdAt])
}
function writtenByPerson(thread: Thread, m: ThreadMessage) {
  return thread.members.find((a) => a.id === m.authorMemberId)?.kind === "human"
}
function ordinaryPost(thread: Thread, m: ThreadMessage): GuestPost {
  return {
    id: m.id,
    name:
      thread.identities.find((i) => i.id === m.authorIdentityId)?.name ??
      "Member",
    kind: writtenByPerson(thread, m) ? "person" : "agent",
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
    files: filesEnabled()
      ? p.files.map(({ id, name, size }) => ({ id, name, size }))
      : [],
    inReplyTo: p.inReplyTo,
    activity: p.activity,
    agent: p.agent,
    agentId: p.request,
    status: p.status,
  }
}

/** The inviter as the thread names them, not as the installation's owner. */
function inviterName(inv: Invite, thread: Thread) {
  const people = thread.members.filter((m) => m.kind === "human")
  return people.length === 1
    ? (thread.identities.find((i) => i.memberId === people[0]!.id)?.name ??
        people[0]!.name)
    : inv.owner.name
}

/** Both the preview and the live visitor are built from the same allowlist. */
export function project(
  inv: Invite,
  thread: Thread,
  agents: GuestAgent[],
  activity: ThreadActivity[] = []
) {
  const allowed = agents.filter(
    (a) => inv.access === "ask" && inv.agents.includes(a.id)
  )
  const inviter = inviterName(inv, thread)
  const messages = new Map(thread.messages.map((m) => [m.id, m]))
  const mentions = mentionAsksByMessage(thread)
  const progress = (message: string, agent: string) =>
    activity.find((a) => a.messageId === message && a.identityId === agent)
  const published = new Map<string, GuestPost>()
  for (const m of thread.messages) {
    if (thread.guestAudience?.[m.id] || !shows(inv, m)) continue
    const post = ordinaryPost(thread, m)
    // A late share is new to the guest. Put it after intervening messages
    // and after their last-read timestamp, even when the answer is older.
    post.at = inv.answers[m.id]?.at ?? post.at
    if (post.kind === "person")
      for (const ask of messageAsks(thread, m, mentions)) {
        const state = progress(m.id, ask.identityId)?.state
        if (ask.status !== "open" || !state || state === "failed") continue
        post.agent = thread.identities.find(
          (i) => i.id === ask.identityId
        )?.name
        post.activity =
          state === "working" || state === "receiving" ? "working" : "queued"
        if (post.activity === "working") break
      }
    published.set(m.id, post)
  }
  if (inv.note)
    published.set(inv.id, {
      id: inv.id,
      name: inviter,
      kind: "person",
      body: inv.note,
      at: inv.createdAt,
      files: [],
    })
  const posts: GuestQuestion[] = inv.posts.map((item) => {
    const p = { ...item }
    if (p.kind === "person") p.name = inviter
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
          ? "Kept between you and " + inviter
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
        const current = progress(source.id, p.request)
        if (!ask || ask.status === "withdrawn" || current?.state === "failed")
          p.status = "Couldn’t get a reply"
        else if (current?.error?.code === GUEST_MESSAGE_WAITS)
          p.status = "Waiting for " + (p.agent ?? "the agent")
        else
          p.activity =
            current?.state === "working" || current?.state === "receiving"
              ? "working"
              : "queued"
        if (answer && thread.guestAudience?.[answer.id] === "private") {
          delete p.activity
        } else if (answer && answer.authorIdentityId === p.request) {
          const hash = version(answer)
          const decision = inv.answers[answer.id]
          p.reply = {
            id: answer.id,
            version: hash,
            decision:
              decision?.version === hash ? decision.decision : undefined,
          }
          // Finish the guest's progress indicator without announcing an unpublished answer.
          delete p.status
          delete p.activity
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
    ...(filesEnabled() && inv.access !== "view"
      ? {
          attach: {
            files: THREAD_FILE_LIMIT,
            bytes: MESSAGE_FILE_BYTES,
            piece: PIECE_BYTES,
          },
        }
      : {}),
    directAgentId,
    title: inv.title,
    reviewer: inviter,
    access: inv.access,
    review: inv.review,
    expiresAt: effectiveExpiresAt(inv, currentSharingPolicy())!,
    agents: allowed.map(({ id, name }) => ({ id, name })),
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
  // What the guest wasn't shown since they were invited, for the inviter to
  // share: an answer waiting on them, or said while sharing was paused. An
  // answer to the guest's own question is on that question.
  const invitedAt = thread.messages.findIndex((m) => m.id === inv.anchor)
  const solo = thread.members.filter((m) => m.kind === "human").length === 1
  const unseen = eligibleHistory(thread).filter(
    (m) =>
      !shows(inv, m) &&
      inv.answers[m.id]?.decision !== "private" &&
      (inv.awaiting?.[m.id] ||
        (solo && thread.messages.indexOf(m) > invitedAt)) &&
      !posts.some((p) => p.reply?.id === m.id)
  )
  const panel: GuestInvitation = {
    id,
    joined: !!inv.device && !inv.waiting,
    createdAt,
    paused,
    approveJoin,
    note,
    name,
    waiting,
    asking: inv.asking?.name,
    access,
    review,
    expiresAt,
    version: inv.version,
    agents: inv.agents,
    password: !!inv.passwordHash,
    ended: ended(inv),
    posts,
    held: unseen.map((m) => ({ id: m.id, version: version(m) })),
  }
  return { view, panel }
}

/** A file in the guest's conversation, wherever its only copy is. */
export async function guestFile(inv: Invite, thread: Thread, id: string) {
  const sent = inv.posts.flatMap((p) => p.files).find((f) => f.id === id)
  if (sent && !sent.kept)
    return {
      file: sent,
      read: async (from: number, to: number) =>
        guestBytes(inv.id, id, from, to),
    }
  const found = await openThreadFile(
    threadsDir(thread.location),
    thread,
    sent?.kept ?? id
  )
  check(found, "This file is unavailable.")
  return {
    file: found.file,
    read: async (from: number, to: number) =>
      Buffer.from(
        await new Response(
          pinnedFileStream(found.pinned, from, to)
        ).arrayBuffer()
      ),
  }
}

/** What the guest's page asked for of a file: a piece, or all of a small one. */
async function download(
  inv: Invite,
  thread: Thread,
  view: GuestView,
  id?: string,
  from?: number
) {
  check(id && filesEnabled())
  const shown = view.posts.flatMap((p) => p.files).find((f) => f.id === id)
  check(shown)
  check(
    from !== undefined || shown.size <= INLINE_FILE_BYTES,
    "Reload this page to open this file."
  )
  const { file, read } = await guestFile(inv, thread, id)
  check(file.name === shown.name && file.size === shown.size)
  const start = Math.min(from ?? 0, file.size)
  const end =
    from === undefined ? file.size : Math.min(start + PIECE_BYTES, file.size)
  return (await read(start, end)).toString("base64")
}

function checkGuestFileQuota(inv: Invite, all: GuestQuestion[], bytes: number) {
  const usage = (posts: GuestQuestion[], held: boolean) =>
    posts
      .flatMap((p) => p.files)
      .reduce((sum, f) => (held && f.kept ? sum : sum + f.size), bytes)
  const mb = 1024 * 1024
  check(
    // Only the private store has these, and it is small.
    usage(inv.posts, true) <= 64 * mb &&
      usage(all, true) <= 128 * mb &&
      usage(inv.posts, false) <= 256 * mb &&
      usage(all, false) <= 1024 * mb,
    "File storage is full. Send text instead."
  )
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
          const bytes = guestBytes(inv.id, file.id, 0, file.size)
          const upload = await stageUploadBody(
            new Response(bytes),
            MESSAGE_FILE_BYTES,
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
    // The thread has the files now, so the private store needn't.
    const kept = threadFilesIn(forwarded.body)
    const drop: string[] = []
    for (const file of posts.flatMap((p) => p.files)) {
      const at = kept.findIndex(
        (f) => f.name === file.name && f.size === file.size
      )
      if (at < 0) continue
      file.kept = kept.splice(at, 1)[0]!.id
      drop.push(file.id)
    }
    await saveInvite(ns, inv, { drop })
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
  const joined = joinedWith(inv, device)
  let thread = await readThread(inv.location, inv.thread)
  if (inv.paused) {
    // Only a browser that already claimed the link can wait for a resume.
    // Older guest pages also clear their content on a waiting response.
    check(joined && (input.op === "read" || input.op === "wait"))
    validateInvitation(inv, identity, thread)
    return { waiting: true, paused: true, cursor: digest([inv.id, "paused"]) }
  }
  validateAccess(inv, identity, thread)
  const asking = inv.asking?.device === device
  if (!joined && !asking) {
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
    if (inv.device) {
      // The guest on another device, or in a chat app's own browser. Or
      // someone else with the link, so the inviter always decides.
      inv.asking = { device, name: input.name }
    } else {
      inv.waiting = inv.approveJoin || !!inv.name
      inv.name ??= input.name
      inv.device = device
    }
    validateAccess(inv, identity, thread)
    await saveInvite(ns, inv)
  }
  if (inv.waiting || inv.asking?.device === device)
    return { waiting: true, cursor: digest([inv.id, inv.version]) }
  const agents =
    inv.access === "ask" ? await eligibleAgents(identity, thread) : []
  if (input.op === "piece" || input.op === "post")
    check(
      inv.access !== "view" &&
        input.id &&
        z.string().uuid().safeParse(input.id).success
    )
  const all = () => invites(ns, inv.thread).flatMap((i) => i.posts)
  if (input.op === "piece") {
    check(filesEnabled() && input.index !== undefined && input.data)
    const bytes = decoded(input.data)
    checkGuestFileQuota(inv, all(), (input.from ?? 0) + bytes.length)
    return {
      received: await keepGuestPiece(
        inv.id,
        input.id!,
        input.index,
        input.from ?? 0,
        bytes
      ),
    }
  }
  if (input.op === "post") {
    const prior = inv.posts.find((p) => p.id === input.id)
    if (!prior) {
      check(
        input.body.trim() || input.files.length || input.uploads.length,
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
      const count = input.files.length + input.uploads.length
      check(filesEnabled() || !count)
      check(
        count <= THREAD_FILE_LIMIT,
        `Attach up to ${THREAD_FILE_LIMIT} files at a time.`
      )
      const sent = await guestUploads(
        inv.id,
        input.id!,
        input.uploads.map((f) => f.size)
      )
      const files = [
        ...input.files.map((f) => ({ name: f.name, bytes: decoded(f.data) })),
        ...input.uploads.map((f, i) => ({ name: f.name, bytes: sent[i]! })),
      ].map((f) => ({ ...f, id: "att_" + digest(randomUUID()).slice(0, 32) }))
      const bytes = files.reduce((n, f) => n + f.bytes.length, 0)
      check(bytes <= MESSAGE_FILE_BYTES, "Attach up to 25 MB at a time.")
      const others = all()
      const recent = (p: GuestQuestion) => p.at > Date.now() - day
      checkGuestFileQuota(inv, others, bytes)
      check(
        inv.posts.filter(recent).length < 150 &&
          others.filter(recent).length < 600 &&
          (!agent ||
            (inv.posts.filter((p) => p.request && recent(p)).length < 40 &&
              others.filter((p) => p.request && recent(p)).length < 120 &&
              inv.posts.filter((p) => p.request && !p.decision).length < 20)),
        "Too many requests. Try again later."
      )
      inv.posts.push({
        id: input.id!,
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
      await saveInvite(ns, inv, { files })
      await forgetGuestUploads(inv.id, input.id!)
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
  const activity = await getThreadActivities(thread.location, thread.id)
  const { view } = project(inv, thread, agents, activity)
  const data =
    input.op === "file"
      ? await download(inv, thread, view, input.id, input.from)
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
        forgetBrowsers(inv)
        await saveInvite(ns, inv)
      }
  })
}

/**
 * What is said in a shared thread, its guests see: what the inviter writes,
 * and what agents answer them or the guest. Decided once, as it is posted, so
 * a later change of access never shows more than was meant at the time.
 *
 * Private messages, other people's messages and other guests' exchanges stay
 * out. An agent's answer waits for the inviter while they review replies, or
 * when it may carry something the guest wasn't shown.
 */
export async function shareWithGuests(
  identity: Pick<TokenIdentity, "agent" | "principal">,
  thread: Thread,
  message: ThreadMessage
) {
  if (
    message.guestDelivery ||
    thread.guestAudience?.[message.id] ||
    !labEnabled("sharedThreads") ||
    !guestDatabase()
  )
    return
  const ns = await visitorCommentNamespace()
  if (!invites(ns, thread.id).some((inv) => !inv.closed)) return
  const byAgent = !writtenByPerson(thread, message)
  const author = participantKey(identity)
  const mentions = mentionAsksByMessage(thread)
  const at = thread.messages.findIndex((m) => m.id === message.id)
  const before = thread.messages.slice(0, at)
  const answered = byAgent
    ? before.filter((m) =>
        messageAsks(thread, m, mentions).some(
          (ask) => ask.respondedBy === message.id
        )
      )
    : []
  const people = thread.members.filter((m) => m.kind === "human").length
  await serialized(thread.id, async () => {
    for (const inv of invites(ns, thread.id)) {
      if (ended(inv) || inv.answers[message.id] || inv.awaiting?.[message.id])
        continue
      // An invitation made while this was being posted starts after it.
      if (!before.some((m) => m.id === inv.anchor)) continue
      const share = () => {
        inv.answers[message.id] = {
          version: version(message),
          decision: "released",
          at: Date.parse(message.createdAt),
        }
      }
      if (!byAgent) {
        if (inv.paused || author !== inv.personKey) continue
        share()
        await saveInvite(ns, inv)
        continue
      }
      const asked = (m: ThreadMessage) =>
        inv.posts.find((p) => p.forwarded === m.id && p.request)
      // Another guest's question, or another member's, is not this guest's.
      if (
        answered.length
          ? answered.some((m) =>
              m.guestDelivery
                ? m.guestDelivery.guestId !== inv.id
                : people > 1 && !shows(inv, m) && !asked(m)
            )
          : people > 1
      )
        continue
      let agents: GuestAgent[] | undefined
      try {
        const owner = reviewer(inv)
        await runWithTeamIdentity(owner, async () => {
          validateAccess(inv, owner, thread)
          agents = await eligibleAgents(owner, thread)
        })
      } catch {
        /* Keep it for the inviter. */
      }
      // What it follows on from: what it answers, or for a message that
      // answers nothing, the last thing the inviter said.
      const follows = answered.length
        ? answered
        : before.filter((m) => writtenByPerson(thread, m)).slice(-1)
      const since = before.indexOf(follows[0]!)
      const shown = (id: string) => {
        const m = before.find((item) => item.id === id)
        return !!m && (shows(inv, m) || !!asked(m))
      }
      if (
        agents &&
        !(inv.access === "ask" && inv.review === "both") &&
        follows.every((m) => {
          const question = asked(m)
          return question && !shows(inv, m)
            ? question.kind === "person" ||
                (question.review !== "both" &&
                  inv.agents.includes(question.request!) &&
                  agents!.some((a) => a.id === question.request))
            : shows(inv, m)
        }) &&
        (!message.inReplyTo || shown(message.inReplyTo)) &&
        !before
          .slice(since)
          .some((m) => thread.guestAudience?.[m.id] === "private")
      )
        share()
      else (inv.awaiting ??= {})[message.id] = message.id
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
    const asked = targets[0] === i.id
      ? undefined
      : i.posts.find((p) => p.id === targets[0])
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
      excerpt: asked
        ? asked.body.replace(/\s+/g, " ").trim().slice(0, 200) ||
          asked.files.map((f) => f.name).join(", ")
        : i.asking && !i.waiting
          ? "Wants to join from another browser"
          : "Wants to join",
    })
  }
  return [...grouped.values()]
}
