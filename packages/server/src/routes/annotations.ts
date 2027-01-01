import { requireScope, restWriteActor } from "../auth.ts";
import { MEDIA_MOMENT_KEY, MediaMomentInputSchema } from "@worktable/types";
import { currentFileRevision, FileRevisionError } from "../file-revision.ts";
import { resolveCurrentFile } from "../document-page-service.ts";
import { filesEnabled } from "../files-enabled.ts";
import { mediaMomentsEnabled } from "../viewer-frames.ts";
import { currentMediaVersion } from "../media-versions.ts";
import { hasScope } from "../token-store.ts";
import { isPersonWriter } from "../html-permission-authority.ts";
import { type AnnotationWriteGuard, reservedAnnotationInput } from "../annotation-origin.ts";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { ANNOTATION_SENT_TO_KEY, AnnotationTargetSchema, ReactionEmojiSchema, ReactionLimitError, WidgetIdSchema, annotationSentTo, type Annotation, type AnnotationAuthor, type AnnotationTarget } from "@worktable/types";
import {
  createAnnotation,
  annotationForReader,
  readAnnotationContext,
  listAnnotations,
  readAnnotation,
  reactAnnotation,
  replyAnnotation,
  resolveAnnotation,
  updateAnnotation,
} from "../annotation-store.ts";
import { wsManager } from "../ws.ts";
import { listThreadParticipantsForDisplay } from "../thread-service.ts";
import { pendingMarks } from "../pending-list.ts";
import { settleRepliesAnswered } from "../pending.ts";
import { readThreadActivities, type ThreadActivityLookup } from "../thread-delivery-store.ts";
import { passageAuthorForTarget } from "../passage-author.ts";
import {
  CommentRecipientError,
  CommentReplyRefusedError,
  MAX_COMMENT_RECIPIENTS,
  assertMayReply,
  commentReactor,
  commentRecipients,
  personAnswered,
  commentReplier,
} from "../comment-recipients.ts";
import { CommentMessageNotFoundError } from "../comment-reactions.ts";
import { completeHelpEvidence, setupKeyForIdentity } from "../personal-setup.ts";
import { assertSpaceAccess, commentAccess, isSpaceGuest } from "../team-policy.ts";
import { personInApp, writtenInAppByPerson } from "../written-in-app.ts";
import {
  isHtmlDocumentPath,
  usesHtmlDocumentStorageV2,
} from "../html-document-storage-v2.ts";

const AnnotationCategorySchema = z.enum(["comment", "instruction"]);
const AnnotationStatusSchema = z.enum(["open", "resolved"]);
const AnnotationAuthorSchema = z.object({
  type: z.enum(["user", "agent", "system"]),
  id: z.string(),
  name: z.string().optional(),
});
// The target union is imported from @worktable/types — the single source of
// truth shared with the store and MCP — so a variant added there (e.g. the
// widget target) can never drift out of this surface.

// The shared union still carries legacy space/view/list variants, but the
// store only persists doc/block/text/widget-backed annotations — reject the
// rest at the boundary with a 400 instead of letting the store throw a 500.
const StorableAnnotationTargetSchema = AnnotationTargetSchema.refine(
  (target) => ["doc", "block", "text", "widget"].includes(target.type),
  { message: "Annotation target must be doc, block, text, or widget" }
);

const CreateAnnotationSchema = z.object({
  target: StorableAnnotationTargetSchema,
  moment: MediaMomentInputSchema.optional(),
  category: AnnotationCategorySchema,
  body: z.string().min(1),
  title: z.string().optional(),
  author: AnnotationAuthorSchema.optional(),
  labels: z.array(z.string()).optional(),
  idempotencyKey: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  /** Participant IDs or names of the people and agents it is sent to. */
  to: z.array(z.string().min(1)).max(MAX_COMMENT_RECIPIENTS).optional(),
});

const UpdateAnnotationSchema = z.object({
  title: z.string().optional(),
  body: z.string().optional(),
  status: AnnotationStatusSchema.optional(),
  labels: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  updatedBy: z.string().optional(),
});

const ReplySchema = z.object({
  body: z.string().min(1),
  author: AnnotationAuthorSchema.optional(),
  to: z.array(z.string().min(1)).max(MAX_COMMENT_RECIPIENTS).optional(),
  idempotencyKey: z.string().optional(),
  /** The newest message from someone else the person saw when they sent. */
  answering: z.string().min(1).optional(),
});

const ReactSchema = z.object({
  emoji: ReactionEmojiSchema,
  /** A reply's id; the comment itself when omitted. */
  messageId: z.string().min(1).optional(),
  remove: z.boolean().optional(),
});

const ResolveSchema = z.object({
  reason: z.string().optional(),
  resolvedBy: z.string().optional(),
});

export const annotationsRouter = new Hono();

function annotationAuthor(c: Context, requested?: AnnotationAuthor): AnnotationAuthor {
  const principal = c.get("identity").principal;
  if (c.get("identity").team) return { type: principal.type === "human" ? "user" : principal.type, id: principal.id, name: principal.displayName };
  // A guest of a shared Space is named; the owner's own comments never were.
  if (isSpaceGuest(c.get("identity"))) return { type: principal.type === "human" ? "user" : principal.type, id: principal.id, name: principal.displayName };
  if (principal.type === "human") return requested ?? { type: "user", id: "user", name: "User" };
  return { type: principal.type, id: principal.id };
}

/** The comment's recipients, or the response saying why one can't be sent to. */
async function recipientsFor(c: Context, spaceId: string, names: string[] | undefined) {
  try {
    return await commentRecipients(c.get("identity"), spaceId, names);
  } catch (error) {
    if (error instanceof CommentRecipientError) return c.json({ error: error.message, code: error.code }, 400);
    throw error;
  }
}

/** Open requests with when their recipient was shown and opened them. */
/** A comment as the caller may see it. */
function shown<T extends Annotation>(c: Context, annotation: T): T {
  return annotationForReader(annotation, c.get("identity").scopes);
}

function withMarks<T extends Annotation>(annotation: T): T {
  if (!annotation.requests?.some((request) => request.status === "open")) return annotation;
  return {
    ...annotation,
    requests: annotation.requests.map((request) =>
      request.status === "open"
        ? { ...request, ...pendingMarks(`cmt:${annotation.id}:${request.id}`) }
        : request
    ),
  };
}

/**
 * A comment sent in a batch, with how far its recipient has got: the state of
 * the thread message that asked them, from one cached read of deliveries.
 */
function withSentState<T extends Annotation>(annotation: T, activities: ThreadActivityLookup): T {
  const sent = annotationSentTo(annotation);
  if (!sent) return annotation;
  const activity = activities({ kind: "space", spaceId: annotation.spaceId }, sent.threadId)
    .filter((candidate) => candidate.messageId === sent.messageId)
    .at(-1);
  if (!activity) return annotation;
  return { ...annotation, metadata: { ...annotation.metadata, [ANNOTATION_SENT_TO_KEY]: { ...sent, state: activity.state } } };
}

function parseCsv(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function broadcast(spaceId: string, annotationId: string, data: unknown) {
  wsManager.broadcast(spaceId, { type: "annotation_update", spaceId, data: { annotationId, ...(data as Record<string, unknown>) } });
}

// Who a comment in this Space can be sent to: everyone who may read it.
annotationsRouter.get("/recipients", requireScope("annotations:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  assertSpaceAccess(spaceId, "read", c.get("identity"));
  // Only this Space's people and agents, never the workspace's directory.
  const { participants } = await listThreadParticipantsForDisplay(
    c.get("identity"),
    { kind: "space", spaceId },
    false
  );
  return c.json({ participants });
});

/** A person wrote this in the app, not an agent or a connected app. */
function byPerson(c: Context): boolean {
  return writtenInAppByPerson(c.get("identity"));
}

annotationsRouter.get("/", requireScope("annotations:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  if (!spaceId) return c.json({ error: "Missing spaceId", code: "BAD_REQUEST" }, 400);
  const docPath = c.req.query("docPath");
  const widgetId = c.req.query("widgetId");
  const blockId = c.req.query("blockId");
  const status = parseCsv(c.req.query("status"));
  const category = parseCsv(c.req.query("category"));
  const includeResolved = c.req.query("includeResolved") === "true";
  const limit = Number(c.req.query("limit") ?? 100);
  const offset = Number(c.req.query("offset") ?? 0);
  const result = await listAnnotations(spaceId, {
    target: docPath
      ? { docPath, ...(blockId ? { blockId } : {}) }
      : widgetId
        ? { widgetId }
        : undefined,
    status: status as never,
    category: category as never,
    createdBy: c.req.query("createdBy"),
    labels: parseCsv(c.req.query("labels")),
    includeResolved,
    limit: Number.isFinite(limit) ? limit : 100,
    offset: Number.isFinite(offset) ? offset : 0,
  });
  const activities = result.annotations.some((annotation) => annotationSentTo(annotation)) ? await readThreadActivities() : null;
  // Delivery states from one cached read, only when a comment still asks someone.
  return c.json({ ...result, annotations: result.annotations.map((annotation) => shown(c, withMarks(activities ? withSentState(annotation, activities) : annotation))) });
});

// People comment and reply on what they can read; changing or resolving a
// comment needs edit access. An agent that may only reply answers comments
// sent to it.
annotationsRouter.post("/", requireScope("annotations:write", commentAccess), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const body = await c.req.json().catch(() => null);
  const parsed = CreateAnnotationSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  if (reservedAnnotationInput(parsed.data)) return c.json({ error: "Source metadata is set by Worktable", code: "RESERVED_METADATA" }, 400);
  if (parsed.data.target.type === "widget") {
    const valid = (await usesHtmlDocumentStorageV2())
      ? isHtmlDocumentPath(parsed.data.target.widgetId)
      : WidgetIdSchema.safeParse(parsed.data.target.widgetId).success;
    if (!valid) {
      return c.json({ error: `Invalid widget id "${parsed.data.target.widgetId}" in annotation target`, code: "VALIDATION_ERROR" }, 400);
    }
  }
  const to = await recipientsFor(c, spaceId, parsed.data.to);
  if (to instanceof Response) return to;
  const target = parsed.data.target as AnnotationTarget;
  const { moment, ...input } = parsed.data;
  let guard: AnnotationWriteGuard | undefined;
  const changed = () => c.json({ error: "This recording changed.", code: "REVISION_CHANGED" }, 409);
  if (moment) {
    if (!isPersonWriter(c.get("identity")) || !hasScope(c.get("identity").scopes, "documents:read") ||
        !filesEnabled() || !mediaMomentsEnabled() || !(await usesHtmlDocumentStorageV2()))
      return c.json({ error: "Timed comments unavailable." }, 403);
    if (target.type !== "doc" || input.category !== "comment")
      return c.json({ error: "Choose a recording." }, 400);
    const found = await resolveCurrentFile({ spaceId, path: target.docPath, revision: moment.pin });
    if (found.kind !== "file") return changed();
    const { pinned, documentId } = found.current;
    const version = await currentMediaVersion(spaceId, found.current).catch(error => {
      if (error instanceof FileRevisionError) return undefined;
      throw error;
    });
    if (version === undefined) return changed();
    if (!version)
      return c.json({ error: "No saved version is available. Remove the time to comment on the file.", code: "VERSION_UNAVAILABLE" }, 409);
    input.metadata = { ...input.metadata, [MEDIA_MOMENT_KEY]: { v: 1, atMs: moment.atMs, ...version } };
    // Hash outside the Space lock. Check both owner and revision inside it.
    guard = async owner => {
      if (owner !== documentId || (await currentFileRevision(pinned.path)).revision !== moment.pin)
        throw new FileRevisionError("changed", "This recording changed.");
    };
  }
  const result = await createAnnotation(spaceId, {
    ...input,
    target,
    author: annotationAuthor(c, parsed.data.author),
    to,
    byPerson: byPerson(c),
    passageAuthor: to.length
      ? await passageAuthorForTarget(spaceId, target, c.get("identity").scopes)
      : null,
  }, guard).catch(error => {
    if (moment && error instanceof FileRevisionError) return null;
    throw error;
  });
  if (!result) return changed();
  broadcast(spaceId, result.annotation.id, { annotation: result.annotation, event: "created" });
  // A person's first note to an agent finishes Try Next's Leave a Note.
  if (result.created && byPerson(c) && to.some((recipient) => recipient.kind === "agent")) {
    void completeHelpEvidence(setupKeyForIdentity(c.get("identity")), "note-to-agent", {
      spaceId,
      ...("docPath" in target ? { path: target.docPath } : target.type === "widget" ? { path: target.widgetId } : {}),
    });
  }
  return c.json({ ok: true, annotationId: result.annotation.id, annotation: shown(c, result.annotation), created: result.created });
});

annotationsRouter.get("/:annotationId", requireScope("annotations:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const annotationId = c.req.param("annotationId") ?? "";
  const annotation = await readAnnotation(spaceId, annotationId);
  const includeTargetContext = c.req.query("includeTargetContext") === "true";
  // Left out for a reader who may read comments but not what they are about.
  const read = includeTargetContext ? await readAnnotationContext(spaceId, annotationId, c.get("identity").scopes) : undefined;
  return c.json({ annotation: shown(c, withMarks(annotation)), context: read && "context" in read ? read.context : undefined });
});

annotationsRouter.patch("/:annotationId", requireScope("annotations:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const annotationId = c.req.param("annotationId") ?? "";
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateAnnotationSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  if (reservedAnnotationInput(parsed.data)) return c.json({ error: "Source metadata is set by Worktable", code: "RESERVED_METADATA" }, 400);
  const { updatedBy, ...patch } = parsed.data;
  const annotation = await updateAnnotation(spaceId, annotationId, patch as never, restWriteActor(c, updatedBy));
  broadcast(spaceId, annotation.id, { annotation, event: "updated" });
  return c.json({ ok: true, annotation: shown(c, annotation) });
});

annotationsRouter.post("/:annotationId/replies", requireScope("annotations:reply", commentAccess), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const annotationId = c.req.param("annotationId") ?? "";
  const body = await c.req.json().catch(() => null);
  const parsed = ReplySchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const replier = await commentReplier(c.get("identity"));
  try {
    await assertMayReply(c.get("identity"), spaceId, annotationId, replier);
  } catch (error) {
    if (error instanceof CommentReplyRefusedError) return c.json({ error: error.message, code: error.code }, 403);
    throw error;
  }
  const named = await recipientsFor(c, spaceId, parsed.data.to);
  if (named instanceof Response) return named;
  const to = named.length ? named : await personAnswered(spaceId, annotationId, replier, parsed.data.answering);
  const result = await replyAnnotation(spaceId, annotationId, parsed.data.body, annotationAuthor(c, parsed.data.author), {
    replier,
    to,
    byPerson: byPerson(c),
    idempotencyKey: parsed.data.idempotencyKey,
    ...(parsed.data.answering ? { answering: parsed.data.answering } : {}),
  });
  if (result.created) {
    broadcast(spaceId, result.annotation.id, { annotation: result.annotation, event: "replied" });
    if (personInApp(c.get("identity"))) await settleRepliesAnswered(c.get("identity"), { annotationId }, result.annotation.updatedAt);
  }
  return c.json({ ok: true, replyId: result.replyId, annotation: shown(c, result.annotation) });
});

// Reacting takes what replying takes.
annotationsRouter.post("/:annotationId/reactions", requireScope("annotations:reply", commentAccess), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const annotationId = c.req.param("annotationId") ?? "";
  const parsed = ReactSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const reactor = await commentReactor(c.get("identity"));
  try {
    await assertMayReply(c.get("identity"), spaceId, annotationId, { participantId: reactor.id, kind: reactor.kind });
    const annotation = await reactAnnotation(spaceId, annotationId, {
      messageId: parsed.data.messageId,
      reactor,
      emoji: parsed.data.emoji,
      remove: parsed.data.remove ?? false,
    });
    broadcast(spaceId, annotation.id, { annotation, event: "reacted" });
    return c.json({ ok: true, annotation: shown(c, annotation) });
  } catch (error) {
    if (error instanceof CommentReplyRefusedError) return c.json({ error: error.message, code: error.code }, 403);
    if (error instanceof CommentMessageNotFoundError) return c.json({ error: error.message, code: error.code }, 404);
    if (error instanceof ReactionLimitError) return c.json({ error: error.message, code: error.code }, 400);
    throw error;
  }
});

annotationsRouter.post("/:annotationId/resolve", requireScope("annotations:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const annotationId = c.req.param("annotationId") ?? "";
  const body = await c.req.json().catch(() => ({}));
  const parsed = ResolveSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const annotation = await resolveAnnotation(spaceId, annotationId, parsed.data.reason, restWriteActor(c, parsed.data.resolvedBy));
  broadcast(spaceId, annotation.id, { annotation, event: "resolved" });
  return c.json({ ok: true, annotation: shown(c, annotation) });
});

annotationsRouter.get("/:annotationId/context", requireScope("annotations:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const annotationId = c.req.param("annotationId") ?? "";
  const read = await readAnnotationContext(spaceId, annotationId, c.get("identity").scopes);
  if ("missingScope" in read) {
    return c.json({ error: `Reading what a comment is about needs ${read.missingScope}.`, code: "FORBIDDEN", missingScope: read.missingScope }, 403);
  }
  return c.json({ context: read.context });
});
