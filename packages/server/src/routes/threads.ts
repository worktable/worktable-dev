import { openShare } from "../space-share-store.ts"
import { manageGuests, openGuestFile, hasInvitations } from "./thread-guests.ts"
import { Hono } from "hono"
import { z } from "zod"
import {
  ThreadFileName,
  ThreadFileId,
  THREAD_FILE_LIMIT,
  ThreadDeliveryStateSchema,
  ConversationIdentityIdSchema,
  markdownPlainText,
  ThreadLifetimeStateSchema,
  type ThreadListItem,
  type ThreadLocation,
  ReactionEmojiSchema,
  ReactionLimitError,
  ThreadMessageIdSchema,
  ThreadTitleSchema,
  ThreadAnswerSchema,
  MAX_QUESTIONS,
  type ThreadSummary,
} from "@worktable/types"
import { hasScope } from "../token-store.ts"
import {
  assertWorktableThreadAccess,
  assertSpaceAccess,
  canAccessSpace,
  canAccessWorktableThreads,
} from "../team-policy.ts"
import {
  changeThreadAgentReplies,
  assignResponseRequest,
  withdrawAsk,
  listThreadParticipantsForDisplay,
  markThreadPlace,
  listThreads,
  type ListedThread,
  postThreadMessageWithStored,
  reactToMessage,
  readThreadMessage,
  readThreadMessages,
  renameThreadTitle,
  retryThreadAsk,
  setThreadLifetimeChoice,
  waitForThreadReply,
} from "../thread-service.ts"
import { filesEnabled } from "../files-enabled.ts"
import { StagingLimitError } from "../staged-file.ts"
import { documentWriteAttribution } from "../auth.ts"
import {
  stageUploadBody,
  withStagedUpload,
  namesAFile,
  writeUploadedFile,
  fileWriteFailure,
  FILE_UPLOAD_MAX_BYTES,
  FILE_UPLOAD_TOO_LARGE,
} from "../file-uploads.ts"
import {
  keepThreadUpload,
  sharedThreadItems,
  threadFilesIn,
  threadUploadAdmission,
  openThreadFile,
  openThreadUpload,
  removeThreadUpload,
} from "../thread-files.ts"
import { serveFile } from "../file-response.ts"
import { denyPlayback, servePlayback } from "../media-playback.ts"
import { contentHashOf, pinnedFileStream } from "../file-revision.ts"
import { ThreadError, readThread, threadForClient, threadsDir } from "../thread-store.ts"
import { settleRepliesSeen } from "../pending-read.ts"
import { settleRepliesAnswered } from "../pending.ts"
import {
  participantKey,
  resolveParticipant,
  ThreadParticipantError,
} from "../participant-store.ts"
import { ThreadDeliveryError } from "../thread-delivery-store.ts"
import { alertsPhoneOf, noteThreadRead } from "../thread-alerts.ts"
import { personInApp } from "../written-in-app.ts"
import { answerThreadQuestions } from "../thread-questions.ts"

const PostThreadSchema = z.object({
  /** In a thread shared with guests: hidden from them, or written for them too. */
  privateToAgent: z.boolean().optional(),
  attachmentIds: z.array(ThreadFileId).max(THREAD_FILE_LIMIT).optional(),
  title: ThreadTitleSchema.optional(),
  to: z.string().trim().min(1).optional(),
  body: z.string().min(1).max(100_000),
  idempotencyKey: z.string().trim().min(1).max(200),
  authorIdentityId: ConversationIdentityIdSchema.optional(),
  deliveryLeaseId: z
    .string()
    .regex(/^lease_[A-Za-z0-9_-]{12,}$/)
    .optional(),
  notifyIdentityIds: z.array(ConversationIdentityIdSchema).max(100).optional(),
  responseIdentityId: ConversationIdentityIdSchema.nullable().optional(),
  inReplyTo: ThreadMessageIdSchema.optional(),
  responseTo: ThreadMessageIdSchema.nullable().optional(),
  expectsReply: z.boolean().optional(),
  /** The newest message from someone else the person saw when they sent. */
  answering: ThreadMessageIdSchema.optional(),
  waitSeconds: z.number().min(0).max(25).optional(),
}).refine(({ body, attachmentIds }) => {
  if (!attachmentIds?.length) return true
  const linked = new Set(threadFilesIn(body).map((file) => file.id))
  return attachmentIds.every((id) => linked.has(id))
}, "Close any open code block before sending attachments.")

const AnswerSchema = z.object({
  answers: z.array(ThreadAnswerSchema).min(1).max(MAX_QUESTIONS),
  idempotencyKey: PostThreadSchema.shape.idempotencyKey,
})

const ReactSchema = z.object({
  emoji: ReactionEmojiSchema,
  remove: z.boolean().optional(),
})

const AssignMessageSchema = z.object({
  identityId: ConversationIdentityIdSchema.nullable(),
})

const AskOfSchema = z.object({
  identityId: ConversationIdentityIdSchema,
})

const PlaceSchema = z.object({
  sequence: z.number().int().positive(),
})

function errorResponse(
  c: Parameters<Parameters<Hono["onError"]>[0]>[1],
  error: unknown
) {
  if (
    error instanceof ThreadError ||
    error instanceof ThreadParticipantError ||
    error instanceof ThreadDeliveryError
  ) {
    const status =
      error.code === "FORBIDDEN"
        ? 403
        : error.code === "THREAD_NOT_FOUND" ||
            error.code === "PARTICIPANT_NOT_FOUND"
          ? 404
          : error.code === "TITLE_CONFLICT" ||
              error.code === "ALREADY_ANSWERED"
            ? 409
            : error.code === "THREAD_STORE_INCOMPLETE"
              ? 503
              : error.code === "AMBIGUOUS_THREAD_LOCATION"
                ? 409
                : error.code === "LEASE_LOST"
                  ? 409
                  : 400
    const unavailableAttachmentIds =
      error instanceof ThreadError && error.code === "ATTACHMENT_UNAVAILABLE"
        ? error.details?.unavailableAttachmentIds
        : undefined
    return c.json({ error: error.message, code: error.code, unavailableAttachmentIds }, status)
  }
  throw error
}

function requireThreadScope(
  c: Parameters<Parameters<Hono["onError"]>[0]>[1],
  scope: "threads:read" | "threads:write"
) {
  if (!hasScope(c.get("identity").scopes, scope)) {
    return c.json(
      { error: "Forbidden", code: "FORBIDDEN", required: scope },
      403
    )
  }
  return null
}

export const threadsRouter = new Hono()
threadsRouter.post("/:threadId/guests", async (c) => {
  const denied = requireUploadAccess(c)
  return denied ?? manageGuests(c, routeLocation(c), c.req.param("threadId"))
})
threadsRouter.get("/:threadId/guests/:invite/files/:id", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  try {
    return await openGuestFile(
      c,
      routeLocation(c),
      c.req.param("threadId"),
      c.req.param("invite"),
      c.req.param("id")
    )
  } catch (error) {
    return errorResponse(c, error)
  }
})

function routeLocation(
  c: Parameters<Parameters<Hono["onError"]>[0]>[1]
): ThreadLocation {
  const spaceId = c.req.param("spaceId")
  return spaceId ? { kind: "space", spaceId } : { kind: "worktable" }
}

function listLocation(
  c: Parameters<Parameters<Hono["onError"]>[0]>[1]
): { ok: true; location?: ThreadLocation } | { ok: false; error: string } {
  const routeSpaceId = c.req.param("spaceId")
  if (routeSpaceId) {
    return { ok: true, location: { kind: "space", spaceId: routeSpaceId } }
  }
  const location = c.req.query("location") ?? "all"
  const spaceId = c.req.query("spaceId")
  if (location === "all" && !spaceId) return { ok: true }
  if (location === "worktable" && !spaceId) {
    return { ok: true, location: { kind: "worktable" } }
  }
  if (location === "space" && spaceId) {
    return { ok: true, location: { kind: "space", spaceId } }
  }
  return {
    ok: false,
    error: "location must be all, worktable, or space; space requires spaceId",
  }
}

/** Whether the caller may rename, keep or archive threads at the route's location. */
function canManageThreads(
  c: Parameters<Parameters<Hono["onError"]>[0]>[1]
): boolean {
  const identity = c.get("identity")
  const spaceId = c.req.param("spaceId")
  return (
    hasScope(identity.scopes, "threads:write") &&
    (spaceId
      ? canAccessSpace(spaceId, "edit", identity)
      : canAccessWorktableThreads("edit", identity))
  )
}

function managementResult(thread: { id: string; revision: number }) {
  return { threadId: thread.id, revision: thread.revision }
}

const LIST_EXCERPT_LENGTH = 280

// Summaries of unchanged threads carry the same message object from one list
// to the next, so each excerpt is computed once.
const excerpts = new WeakMap<ThreadSummary["lastMessage"], string>()

function listExcerpt(message: ThreadSummary["lastMessage"]): string {
  const known = excerpts.get(message)
  if (known !== undefined) return known
  // Convert the whole message: cutting Markdown first could split a long link
  // or image and leave its raw source in the excerpt.
  const plain = markdownPlainText(message.body).replace(/\s+/g, " ").trim()
  let excerpt = plain
  if (plain.length > LIST_EXCERPT_LENGTH) {
    let end = LIST_EXCERPT_LENGTH - 1
    // Keep a surrogate pair, such as an emoji, whole.
    const last = plain.charCodeAt(end - 1)
    if (last >= 0xd800 && last <= 0xdbff) end -= 1
    excerpt = `${plain.slice(0, end).trimEnd()}…`
  }
  excerpts.set(message, excerpt)
  return excerpt
}

/**
 * The app's list shows one line per thread, so rows carry a plain-text
 * excerpt of the last message rather than the message itself. MCP keeps the
 * full summary.
 */
function threadListItem({
  summary: { lastMessage, ...summary },
  repliedMemberId,
}: ListedThread): ThreadListItem {
  const to = new Set(
    [
      lastMessage.responseRequest?.identityId,
      ...lastMessage.notifyIdentityIds,
    ].flatMap(
      (id) =>
        summary.identities.find((identity) => identity.id === id)?.memberId ??
        []
    )
  )
  if (repliedMemberId) to.add(repliedMemberId)
  to.delete(lastMessage.authorMemberId)
  return {
    ...summary,
    lastMessage: {
      id: lastMessage.id,
      excerpt: listExcerpt(lastMessage),
      ...(lastMessage.guestDelivery
        ? {}
        : { authorMemberId: lastMessage.authorMemberId }),
      toMemberIds: [...to],
    },
  }
}

threadsRouter.get("/participants", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  const location = routeLocation(c)
  if (location.kind === "space") assertSpaceAccess(location.spaceId, "read", c.get("identity"))
  return c.json(await listThreadParticipantsForDisplay(c.get("identity"), location))
})

/**
 * Who this credential posts as. A connected agent asks with each credential
 * it holds, so its tools can be checked to act under its own name.
 */
threadsRouter.get("/participants/self", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  const { participant } = await resolveParticipant(c.get("identity"))
  return c.json({ id: participant.id, kind: participant.kind, name: participant.name })
})

threadsRouter.get("/", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  const parsedLocation = listLocation(c)
  if (!parsedLocation.ok) {
    return c.json(
      { error: parsedLocation.error, code: "VALIDATION_ERROR" },
      400
    )
  }
  const participantId = c.req.query("participantId")
  const parsedDeliveryState = ThreadDeliveryStateSchema.optional().safeParse(
    c.req.query("deliveryState")
  )
  if (!parsedDeliveryState.success) {
    return c.json(
      {
        error: parsedDeliveryState.error.message,
        code: "VALIDATION_ERROR",
      },
      400
    )
  }
  const parsedArchived = z
    .enum(["exclude", "only"])
    .optional()
    .safeParse(c.req.query("archived"))
  if (!parsedArchived.success) {
    return c.json(
      { error: "archived must be exclude or only", code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    const reviews = await import("../thread-guests.ts")
      .then((m) => m.pendingGuestReviews(c.get("identity")))
      .catch(() => [])
    const counts = new Map(
      reviews.map((item) => [item.threadId, item.guestReviews])
    )
    const threads = await listThreads(
      c.get("identity"),
      parsedLocation.location,
      participantId,
      parsedDeliveryState.data,
      parsedArchived.data,
      "all",
      new Set(counts.keys())
    )
    return c.json({
      threads: threads.map((thread) => ({
        ...threadListItem(thread),
        guestReviews: counts.get(thread.summary.id),
      })),
    })
  } catch (error) {
    return errorResponse(c, error)
  }
})

function requireUploadAccess(
  c: Parameters<Parameters<Hono["onError"]>[0]>[1]
) {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const identity = c.get("identity")
  const location = routeLocation(c)
  if (location.kind === "space")
    assertSpaceAccess(location.spaceId, "edit", identity)
  else assertWorktableThreadAccess("edit", identity)
  return null
}

threadsRouter.put("/uploads", async (c) => {
  const denied = requireUploadAccess(c)
  if (denied) return denied
  const name = ThreadFileName.safeParse(c.req.query("name"))
  if (!name.success)
    return c.json({ error: "Choose a file with a valid name." }, 400)
  const { participant } = await resolveParticipant(c.get("identity"))
  const size = Number(c.req.header("content-length") ?? 0)
  if (size > FILE_UPLOAD_MAX_BYTES)
    return c.json({ error: FILE_UPLOAD_TOO_LARGE }, 413)
  try {
    const staged = await stageUploadBody(
      c.req.raw,
      FILE_UPLOAD_MAX_BYTES,
      threadUploadAdmission(participant.id, size)
    )
    if (!staged) return c.json({ error: FILE_UPLOAD_TOO_LARGE }, 413)
    return c.json(
      await keepThreadUpload(participant.id, name.data, staged),
      201
    )
  } catch (error) {
    if (error instanceof StagingLimitError)
      return c.json({ error: error.message, code: "STORAGE_LIMIT" }, 413)
    throw error
  }
})

threadsRouter.on("GET", ["/uploads/:id", "/uploads/:id/playback"], async (c) => {
  const playback = c.req.routePath.endsWith("/playback")
  const denied = requireUploadAccess(c) ?? (playback ? denyPlayback(c) : null)
  if (denied) return denied
  const { participant } = await resolveParticipant(c.get("identity"))
  const found = await openThreadUpload(participant.id, c.req.param("id") ?? "")
  if (!found) return c.json({ error: "Attachment unavailable." }, 404)
  if (playback) return servePlayback(c, { ...found, validator: found.contentHash })
  return serveFile(c, found, { cacheForGood: false })
})

threadsRouter.delete("/uploads/:id", async (c) => {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const { participant } = await resolveParticipant(c.get("identity"))
  await removeThreadUpload(participant.id, c.req.param("id"))
  return c.body(null, 204)
})

threadsRouter.get("/:threadId/shared", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  try {
    const thread = await readThread(routeLocation(c), c.req.param("threadId"))
    return c.json(sharedThreadItems(thread))
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.on("GET", ["/:threadId/files/:id", "/:threadId/files/:id/playback"], async (c) => {
  const playback = c.req.routePath.endsWith("/playback")
  const denied = requireThreadScope(c, "threads:read") ?? (playback ? denyPlayback(c) : null)
  if (denied) return denied
  const location = routeLocation(c)
  try {
    const thread = await readThread(location, c.req.param("threadId") ?? "")
    const id = ThreadFileId.safeParse(c.req.param("id"))
    const found =
      id.success &&
      (await openThreadFile(threadsDir(location), thread, id.data))
    if (!found) return c.json({ error: "Attachment unavailable." }, 404)
    if (playback) return await servePlayback(c, {
      fileName: found.file.name, pinned: found.pinned, validator: found.file.id,
    })
    // Posting consumes a unique upload ID. Its URL always names those
    // bytes, even if another message attaches a file with the same name.
    const response = await serveFile(
      c,
      {
        fileName: found.file.name,
        pinned: found.pinned,
        contentHash: await contentHashOf(found.pinned),
      },
      { cacheForGood: true }
    )
    response.headers.set("Vary", "Cookie, Authorization, X-Worktable-Member")
    return response
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.post("/:threadId/files/:id/save", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  const identity = c.get("identity")
  if (!filesEnabled() || !hasScope(identity.scopes, "documents:write"))
    return c.json({ error: "Forbidden" }, 403)
  const input = z
    .object({ spaceId: z.string().min(1) })
    .safeParse(await c.req.json().catch(() => null))
  if (!input.success) return c.json({ error: "Choose a Space." }, 400)
  const { spaceId } = input.data
  assertSpaceAccess(spaceId, "edit", identity)
  const location = routeLocation(c)
  try {
    const thread = await readThread(location, c.req.param("threadId"))
    const found = await openThreadFile(
      threadsDir(location),
      thread,
      c.req.param("id")
    )
    if (!found) return c.json({ error: "Attachment unavailable." }, 404)
    const name = found.file.name.replace(/^\.+/, "")
    const path = namesAFile(name) ? name : name + ".txt"
    const response = new Response(
      pinnedFileStream(found.pinned, 0, found.file.size)
    )
    const written = await withStagedUpload(response, (file) =>
      writeUploadedFile({
        spaceId,
        path,
        file,
        mode: { kind: "create", keepBoth: true },
        ...documentWriteAttribution(identity.principal),
      })
    )
    if (!written) return c.json({ error: FILE_UPLOAD_TOO_LARGE }, 413)
    return c.json(written.result, 201)
  } catch (error) {
    const failure = fileWriteFailure(error)
    if (failure) return c.json(failure.body, failure.status)
    return errorResponse(c, error)
  }
})

threadsRouter.post("/", async (c) => {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const parsed = PostThreadSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    const posted = await postThreadMessageWithStored(c.get("identity"), {
      ...parsed.data,
      location: routeLocation(c),
      guestAudience: parsed.data.privateToAgent ? "private" : undefined,
    })
    return c.json({ ...posted.result, message: posted.message }, 201)
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.put("/:threadId/messages/:messageId/assignment", async (c) => {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const parsed = AssignMessageSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    return c.json(
      managementResult(
        await assignResponseRequest(c.get("identity"), {
          location: routeLocation(c),
          threadId: c.req.param("threadId"),
          messageId: c.req.param("messageId"),
          identityId: parsed.data.identityId,
        })
      )
    )
  } catch (error) {
    return errorResponse(c, error)
  }
})

// A person retries or withdraws a failed ask: what managing a thread takes.
for (const [action, run] of [
  ["retry", retryThreadAsk],
  ["withdraw", withdrawAsk],
] as const) {
  threadsRouter.post(`/:threadId/messages/:messageId/${action}`, async (c) => {
    const denied = requireThreadScope(c, "threads:write")
    if (denied) return denied
    // A person in the app: not an agent, and not a connected app's token.
    if (!personInApp(c.get("identity")) || !canManageThreads(c)) {
      return c.json({ error: "Forbidden", code: "FORBIDDEN" }, 403)
    }
    const parsed = AskOfSchema.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    try {
      await run({
        location: routeLocation(c),
        threadId: c.req.param("threadId"),
        messageId: c.req.param("messageId"),
        identityId: parsed.data.identityId,
      })
      return c.json({ ok: true })
    } catch (error) {
      return errorResponse(c, error)
    }
  })
}

// How far a person has read an open thread, as messages arrive in it.
threadsRouter.put("/:threadId/place", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  if (!personInApp(c.get("identity"))) {
    return c.json({ error: "Forbidden", code: "FORBIDDEN" }, 403)
  }
  const parsed = PlaceSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    noteThreadRead(
      participantKey(c.get("identity")),
      routeLocation(c),
      c.req.param("threadId"),
      parsed.data.sequence
    )
    await markThreadPlace(c.get("identity"), {
      location: routeLocation(c),
      threadId: c.req.param("threadId"),
      sequence: parsed.data.sequence,
    })
    return c.json({ ok: true })
  } catch (error) {
    return errorResponse(c, error)
  }
})

// Reacting takes what replying takes.
threadsRouter.post("/:threadId/messages/:messageId/reactions", async (c) => {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const parsed = ReactSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    return c.json(
      await reactToMessage(c.get("identity"), {
        ...parsed.data,
        location: routeLocation(c),
        threadId: c.req.param("threadId"),
        messageId: c.req.param("messageId"),
      })
    )
  } catch (error) {
    if (error instanceof ReactionLimitError) {
      return c.json({ error: error.message, code: error.code }, 400)
    }
    return errorResponse(c, error)
  }
})

threadsRouter.get("/:threadId", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  const afterQuery = c.req.query("after")
  const beforeQuery = c.req.query("before")
  const after = afterQuery === undefined ? undefined : Number(afterQuery)
  const before = beforeQuery === undefined ? undefined : Number(beforeQuery)
  if (
    (after !== undefined && (!Number.isInteger(after) || after < 0)) ||
    (before !== undefined && (!Number.isInteger(before) || before <= 0))
  ) {
    return c.json(
      { error: "Invalid thread cursor", code: "VALIDATION_ERROR" },
      400
    )
  }
  if (after !== undefined && before !== undefined) {
    return c.json(
      { error: "Use after or before, not both", code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    const read = await readThreadMessages(c.get("identity"), c.req.param("threadId"), {
      location: routeLocation(c),
      after,
      before,
    })
    // What a person opens in the app, they have seen: replies to them on
    // this page wait no more. Agents' reads count through their tools.
    const person = personInApp(c.get("identity"))
    if (person) {
      await settleRepliesSeen(c.get("identity"), {
        kind: "thread",
        threadId: read.thread.id,
        messageIds: read.messages.map((message) => message.id),
      })
    }
    return c.json({
      ...read,
      canRename: canManageThreads(c),
      canStopAgents: Boolean(personInApp(c.get("identity")) && canManageThreads(c) && c.req.param("spaceId") && openShare(c.req.param("spaceId")!)),
      ...((await hasInvitations(c, read.thread.id)) ? { hasGuests: true } : {}),
      ...(person && alertsPhoneOf(c.get("identity")) ? { tellRead: true } : {}),
    })
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.put("/:threadId/agents", async (c) => {
  if (!personInApp(c.get("identity")) || !canManageThreads(c))
    return c.json({ error: "Only a person can stop or let agents reply.", code: "FORBIDDEN" }, 403)
  const parsed = z.object({ stopped: z.boolean() }).safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return c.json({ error: "Choose whether agents are stopped.", code: "VALIDATION_ERROR" }, 400)
  try {
    const thread = await changeThreadAgentReplies(c.get("identity"), { location: routeLocation(c), threadId: c.req.param("threadId"), stopped: parsed.data.stopped })
    return c.json({ thread: threadForClient(thread) })
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.patch("/:threadId", async (c) => {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const parsed = z
    .object({
      title: ThreadTitleSchema,
      expectedTitle: z.string().optional(),
      onlyIfAutomatic: z.boolean().optional(),
    })
    .safeParse(await c.req.json().catch(() => null))
  if (!parsed.success)
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  try {
    return c.json(
      await renameThreadTitle({
        ...parsed.data,
        location: routeLocation(c),
        threadId: c.req.param("threadId"),
      })
    )
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.put("/:threadId/lifetime", async (c) => {
  if (!canManageThreads(c)) {
    return c.json(
      { error: "Forbidden", code: "FORBIDDEN", required: "threads:write" },
      403
    )
  }
  const parsed = z
    .object({ state: ThreadLifetimeStateSchema })
    .safeParse(await c.req.json().catch(() => null))
  if (!parsed.success)
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  try {
    return c.json(
      await setThreadLifetimeChoice({
        state: parsed.data.state,
        location: routeLocation(c),
        threadId: c.req.param("threadId"),
      })
    )
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.get("/:threadId/messages/:messageId", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  try {
    return c.json(
      await readThreadMessage(c.get("identity"), {
        location: routeLocation(c),
        threadId: c.req.param("threadId"),
        messageId: c.req.param("messageId"),
      })
    )
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.post("/:threadId/messages", async (c) => {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const parsed = PostThreadSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    const posted = await postThreadMessageWithStored(c.get("identity"), {
      ...parsed.data,
      location: routeLocation(c),
      threadId: c.req.param("threadId"),
      guestAudience: parsed.data.privateToAgent ? "private" : undefined,
      ...(parsed.data.privateToAgent === false ? { forGuests: true } : {}),
    })
    if (personInApp(c.get("identity")))
      await settleRepliesAnswered(
        c.get("identity"),
        { threadId: posted.result.threadId },
        posted.message.createdAt
      )
    return c.json({ ...posted.result, message: posted.message })
  } catch (error) {
    return errorResponse(c, error)
  }
})

// A person answers a message's questions where it was asked or in their Inbox.
threadsRouter.post("/:threadId/messages/:messageId/answer", async (c) => {
  const denied = requireThreadScope(c, "threads:write")
  if (denied) return denied
  const parsed = AnswerSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.issues[0]?.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    const posted = await answerThreadQuestions(c.get("identity"), {
      ...parsed.data,
      location: routeLocation(c),
      threadId: c.req.param("threadId"),
      messageId: c.req.param("messageId"),
    })
    return c.json({ ...posted.result, message: posted.message })
  } catch (error) {
    return errorResponse(c, error)
  }
})

threadsRouter.get("/:threadId/wait", async (c) => {
  const denied = requireThreadScope(c, "threads:read")
  if (denied) return denied
  const after = Number(c.req.query("after") ?? 0)
  const activityRevision = Number(c.req.query("activityRevision") ?? -1)
  const waitSeconds = Number(c.req.query("waitSeconds") ?? 25)
  try {
    return c.json(
      await waitForThreadReply(c.get("identity"), {
        location: routeLocation(c),
        threadId: c.req.param("threadId"),
        after: Number.isFinite(after) && after >= 0 ? after : 0,
        activityRevision:
          Number.isFinite(activityRevision) && activityRevision >= -1
            ? activityRevision
            : -1,
        waitSeconds:
          Number.isFinite(waitSeconds) && waitSeconds >= 0
            ? Math.min(25, waitSeconds)
            : 25,
      })
    )
  } catch (error) {
    return errorResponse(c, error)
  }
})
