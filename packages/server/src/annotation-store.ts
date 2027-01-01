import { assertSpaceAccess, commentAccess, currentRequestIdentity } from "./team-policy.ts";
import type { AnnotationWriteGuard } from "./annotation-origin.ts";
import { noteCommentActivity } from "./activity-log.ts"
import { mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { NON_ENGAGING_ACTORS, noteDocumentActivity } from "./document-activity.ts"
import { existsSync } from "node:fs";
import crypto from "node:crypto";
import { dirname, join, relative } from "node:path";
import { nanoid } from "nanoid";
import type {
  Annotation,
  AnnotationAuthor,
  AnnotationMessage,
  AnnotationRequest,
  AnnotationRecipient,
  AnnotationCategory,
  AnnotationContext,
  AnnotationFile,
  AnnotationStatus,
  AnnotationTarget,
} from "@worktable/types";
import { AnnotationFileSchema, WidgetIdSchema, annotationTextRemoved, findPassage, findPassageBlock, passageSelector } from "@worktable/types";
import { getSpacesBaseDir, readDoc } from "./store.ts";
import { readWidget, readWidgetHtml } from "./widget-store.ts";
import { noteCommentMade } from "./comment-carry-queue.ts";
import { locateHtmlElement } from "./html-element-locate.ts";
import { hasScope } from "./token-store.ts";
import { locateMarkdownPassage, markdownPassageLines, markdownReadingText } from "./markdown-passage.ts";
import { withDocPathLock } from "./doc-path-lock.ts";
import { assertWorkspaceAvailable } from "./workspace-safety.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import { atomicWriteText } from "./atomic-file.ts"
import {
  assertLegacyAnnotationStoreWritable,
  withLegacyAnnotationStoreLock,
} from "./legacy-annotation-lock.ts"
import {
  createLegacyCompatibleAnnotationV2,
  DocumentAnnotationError,
  listLegacyCompatibleAnnotationsV2,
  dismissDocumentAnnotationRequestsV2,
  readLegacyCompatibleAnnotationV2,
  reactLegacyCompatibleAnnotationV2,
  replyLegacyCompatibleAnnotationV2,
  resolveLegacyCompatibleAnnotationV2,
  retargetDocumentAnnotationsV2,
  setDocumentAnnotationsMetadataV2,
  updateLegacyCompatibleAnnotationV2,
} from "./document-annotation-service.ts"
import { readWorkspaceStorageLayoutAt } from "./workspace-storage-v2.ts"
import { BoundedFileReadError } from "./bounded-file.ts"
import { commentWithReaction, type CommentReactionInput } from "./comment-reactions.ts"
import { commentReplyAnswers, commentBelongsInIndex } from "./annotation-requests.ts"
import { addRequests, requestsAfterDone, requestsAfterReply, type CommentReplier } from "./annotation-requests.ts"
import {
  noteCommentChanged,
  noteCommentsMoved,
  type CommentPlace,
  type IndexedComment,
} from "./pending-list.ts"
import { listWaitingCommentsV2 } from "./document-annotation-service.ts"
import type { PassageAuthor } from "./passage-author.ts"
import { handleIdsEnabled, newWorktableId } from "./worktable-handle.ts";

const ANNOTATION_FILE_TYPE = "worktable.annotations" as const;
const DEFAULT_AUTHOR: AnnotationAuthor = { type: "agent", id: "worktable", name: "Worktable" }
const annotationLocks = new Map<string, Promise<void>>()

async function usesDocumentDataV2(): Promise<boolean> {
  try {
    return (await readWorkspaceStorageLayoutAt(getWorkspaceRoot())).kind === "v2"
  } catch (error) {
    if (error instanceof BoundedFileReadError && error.reason === "missing") {
      return false
    }
    throw error
  }
}

/** Serialize annotation read-modify-write work for one Space. */
export async function withAnnotationStoreLock<T>(
  spaceId: string,
  operation: () => Promise<T>,
  access: "read" | "edit" = "edit"
): Promise<T> {
  const previous = annotationLocks.get(spaceId) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => {
    release = resolve
  })
  const tail = previous.then(() => current)
  annotationLocks.set(spaceId, tail)
  await previous
  try {
    assertWorkspaceAvailable()
    assertSpaceAccess(spaceId, access);
    if (await usesDocumentDataV2()) return await operation()
    return await withLegacyAnnotationStoreLock(
      { workspaceRoot: getWorkspaceRoot(), spaceId },
      async () => {
        await assertLegacyAnnotationStoreWritable({
          workspaceRoot: getWorkspaceRoot(),
          spaceId,
        })
        return operation()
      }
    )
  } finally {
    release()
    if (annotationLocks.get(spaceId) === tail) annotationLocks.delete(spaceId)
  }
}

export interface AnnotationListFilters {
  target?: Partial<AnnotationTarget> & { docPath?: string; blockId?: string; widgetId?: string };
  status?: AnnotationStatus[];
  category?: AnnotationCategory[];
  createdBy?: string;
  labels?: string[];
  includeResolved?: boolean;
  limit?: number;
  offset?: number;
}

export interface CreateAnnotationInput {
  target: AnnotationTarget;
  category: AnnotationCategory;
  body: string;
  title?: string;
  author?: AnnotationAuthor;
  labels?: string[];
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
  /** People and agents the comment is sent to, already checked. */
  to?: AnnotationRecipient[];
  /** A person wrote it in the app, so agents may be shown its words. */
  byPerson?: boolean;
  /** Who wrote the text it is about. */
  passageAuthor?: PassageAuthor | null;
}

/** Who is replying, and who else the reply is sent to. */
export interface AnnotationReplyOptions {
  replier?: CommentReplier;
  to?: AnnotationRecipient[];
  /** A person wrote the reply in the app. */
  byPerson?: boolean;
  idempotencyKey?: string;
  /** The message on the comment the writer saw as the one they answer. */
  answering?: string;
}

export interface UpdateAnnotationPatch {
  title?: string;
  body?: string;
  status?: AnnotationStatus;
  labels?: string[];
  metadata?: Record<string, unknown>;
}

// Annotations are stored one file per annotated thing, under a per-kind root:
// annotations/docs/<doc-path>.annotations.json and
// annotations/widgets/<widget-id>.annotations.json. Separate roots on purpose —
// docs and widgets live in separate server namespaces, so a widget id may equal
// a doc path and the two must never share a storage key.
type AnnotationRoot = "docs" | "widgets";

interface AnnotationKey {
  root: AnnotationRoot;
  key: string;
}

function annotationsDir(spaceId: string, root: AnnotationRoot): string {
  return join(getSpacesBaseDir(), spaceId, "annotations", root);
}

function sanitizeDocPath(docPath: string): string {
  return docPath.replace(/\.\./g, "").replace(/^\/+/, "");
}

function storageKeyFromTarget(target: AnnotationTarget): AnnotationKey | null {
  if (target.type === "widget") {
    // Widget ids are strictly slash-joined canonical segments; anything else
    // (traversal, encoding artifacts) is rejected rather than sanitized.
    if (!WidgetIdSchema.safeParse(target.widgetId).success) return null;
    return { root: "widgets", key: target.widgetId };
  }
  if ("docPath" in target) return { root: "docs", key: sanitizeDocPath(target.docPath) };
  return null;
}

function annotationPath(spaceId: string, key: AnnotationKey): string {
  return join(annotationsDir(spaceId, key.root), `${key.key}.annotations.json`);
}

function revisionFor(file: Omit<AnnotationFile, "revision">): string {
  return crypto.createHash("sha256").update(JSON.stringify(file)).digest("hex");
}

function emptyFile(spaceId: string): AnnotationFile {
  const now = new Date().toISOString();
  const base = {
    type: ANNOTATION_FILE_TYPE,
    version: 1 as const,
    spaceId,
    updatedAt: now,
    annotations: [],
  };
  return { ...base, revision: revisionFor(base) };
}

async function readAnnotationFile(spaceId: string, key: AnnotationKey): Promise<AnnotationFile> {
  const path = annotationPath(spaceId, key);
  if (!existsSync(path)) return emptyFile(spaceId);
  const raw = await readFile(path, "utf8");
  const parsed = AnnotationFileSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    throw new Error(`Invalid annotation file for ${key.root}/${key.key}: ${parsed.error.message}`);
  }
  return parsed.data;
}

async function writeAnnotationFile(spaceId: string, key: AnnotationKey, file: AnnotationFile, beforeWrite?: AnnotationWriteGuard): Promise<AnnotationFile> {
  const now = new Date().toISOString();
  const base = {
    type: ANNOTATION_FILE_TYPE,
    version: 1 as const,
    spaceId,
    updatedAt: now,
    annotations: file.annotations,
  };
  const next: AnnotationFile = { ...base, revision: revisionFor(base) };
  const path = annotationPath(spaceId, key);
  await mkdir(dirname(path), { recursive: true });
  if (beforeWrite) await beforeWrite();
  // Replace, never rewrite in place: a crash keeps the previous version.
  await atomicWriteText(path, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

async function listAnnotationKeys(spaceId: string, roots: AnnotationRoot[] = ["docs", "widgets"]): Promise<AnnotationKey[]> {
  const out: AnnotationKey[] = [];
  for (const root of roots) {
    const dir = annotationsDir(spaceId, root);
    if (!existsSync(dir)) continue;
    async function walk(current: string): Promise<void> {
      for (const entry of await readdir(current, { withFileTypes: true })) {
        const full = join(current, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.isFile() && entry.name.endsWith(".annotations.json")) {
          const rel = relative(dir, full).replace(/\\/g, "/");
          out.push({ root, key: rel.slice(0, -".annotations.json".length) });
        }
      }
    }
    await walk(dir);
  }
  return out;
}

function matches(annotation: Annotation, filters: AnnotationListFilters): boolean {
  if (!filters.includeResolved && annotation.status === "resolved") return false;
  if (filters.status?.length && !filters.status.includes(annotation.status)) return false;
  if (filters.category?.length && !filters.category.includes(annotation.category)) return false;
  if (filters.createdBy && annotation.author.id !== filters.createdBy) return false;
  if (filters.labels?.length && !filters.labels.every((label) => annotation.labels.includes(label))) return false;
  const target = filters.target;
  if (!target) return true;
  if (target.type && annotation.target.type !== target.type) return false;
  if (target.docPath && (!("docPath" in annotation.target) || annotation.target.docPath !== target.docPath)) return false;
  if (target.widgetId && (!("widgetId" in annotation.target) || annotation.target.widgetId !== target.widgetId)) return false;
  if (target.blockId && (!("blockId" in annotation.target) || annotation.target.blockId !== target.blockId)) return false;
  return true;
}

export async function listAnnotations(spaceId: string, filters: AnnotationListFilters = {}): Promise<{ annotations: Annotation[]; total: number; nextOffset?: number }> {
  assertSpaceAccess(spaceId);
  if (await usesDocumentDataV2()) {
    const requestedPath = filters.target?.docPath ?? filters.target?.widgetId
    let compatible: Annotation[]
    try {
      compatible = await listLegacyCompatibleAnnotationsV2(
        spaceId,
        requestedPath,
        { snapshot: true }
      )
    } catch (error) {
      if (
        error instanceof DocumentAnnotationError &&
        (error.reason === "not-found" || error.reason === "conflict")
      ) {
        compatible = []
      } else {
        throw error
      }
    }
    const all = compatible
      .filter((annotation) => matches(annotation, filters))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    const offset = filters.offset ?? 0
    const limit = filters.limit ?? 100
    const page = all.slice(offset, offset + limit)
    return {
      annotations: page,
      total: all.length,
      ...(offset + limit < all.length ? { nextOffset: offset + limit } : {}),
    }
  }
  // A docPath/widgetId filter narrows the scan to that one file. The widgetId
  // comes straight from a query param / tool arg, so it gets the same
  // WidgetIdSchema gate as create/delete — a malformed value (e.g. `../`)
  // must never be joined into a storage path. Invalid id = no such widget =
  // empty result.
  if (filters.target?.widgetId && !WidgetIdSchema.safeParse(filters.target.widgetId).success) {
    return { annotations: [], total: 0 };
  }
  const keys: AnnotationKey[] = filters.target?.docPath
    ? [{ root: "docs", key: sanitizeDocPath(filters.target.docPath) }]
    : filters.target?.widgetId
      ? [{ root: "widgets", key: filters.target.widgetId }]
      : await listAnnotationKeys(spaceId);
  const all: Annotation[] = [];
  for (const key of keys) {
    const file = await readAnnotationFile(spaceId, key);
    all.push(...file.annotations.filter((annotation) => matches(annotation, filters)));
  }
  all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const offset = filters.offset ?? 0;
  const limit = filters.limit ?? 100;
  const page = all.slice(offset, offset + limit);
  return { annotations: page, total: all.length, nextOffset: offset + limit < all.length ? offset + limit : undefined };
}

/** Returns every annotation attached to one doc without the paginated list API. */
export async function listDocAnnotations(
  spaceId: string,
  docPath: string,
  options: { namespaceLockHeld?: boolean } = {}
): Promise<Annotation[]> {
  assertSpaceAccess(spaceId);
  if (await usesDocumentDataV2()) {
    return listLegacyCompatibleAnnotationsV2(spaceId, docPath, options)
  }
  const file = await readAnnotationFile(spaceId, {
    root: "docs",
    key: sanitizeDocPath(docPath),
  });
  return file.annotations;
}

async function findAnnotation(spaceId: string, annotationId: string): Promise<{ key: AnnotationKey; file: AnnotationFile; annotation: Annotation; index: number }> {
  for (const key of await listAnnotationKeys(spaceId)) {
    const file = await readAnnotationFile(spaceId, key);
    const index = file.annotations.findIndex((annotation) => annotation.id === annotationId);
    if (index >= 0) return { key, file, annotation: file.annotations[index]!, index };
  }
  throw new Error(`Annotation not found: ${annotationId}`);
}

export async function readAnnotation(spaceId: string, annotationId: string): Promise<Annotation> {
  assertSpaceAccess(spaceId);
  if (await usesDocumentDataV2()) {
    return readLegacyCompatibleAnnotationV2(spaceId, annotationId)
  }
  return (await findAnnotation(spaceId, annotationId)).annotation;
}

async function createAnnotationRecord(spaceId: string, input: CreateAnnotationInput, beforeWrite?: AnnotationWriteGuard): Promise<{ annotation: Annotation; created: boolean; documentId?: string }> {
  if (await usesDocumentDataV2()) {
    return createLegacyCompatibleAnnotationV2(spaceId, input, beforeWrite)
  }
  const key = storageKeyFromTarget(input.target);
  if (!key) throw new Error("Only doc- and HTML-doc-backed annotations are supported in this release");
  const create = async () => {
    const file = await readAnnotationFile(spaceId, key);
    if (input.idempotencyKey) {
      const existing = file.annotations.find((annotation) => annotation.idempotencyKey === input.idempotencyKey);
      if (existing) {
        if (beforeWrite) await beforeWrite();
        return { annotation: existing, created: false };
      }
    }
    const now = new Date().toISOString();
    const annotation: Annotation = {
      id: newWorktableId("ann", nanoid(12)),
      spaceId,
      target: input.target,
      category: input.category,
      status: "open",
      title: input.title,
      body: input.body,
      author: input.author ?? DEFAULT_AUTHOR,
      labels: input.labels ?? [],
      thread: [],
      createdAt: now,
      updatedAt: now,
      idempotencyKey: input.idempotencyKey,
      metadata: input.metadata ?? {},
      ...(input.to?.length
        ? { requests: addRequests([], input.to, now, { personText: input.byPerson ? input.body : undefined }) }
        : {}),
      ...(input.passageAuthor ? { passageAuthor: input.passageAuthor } : {}),
    };
    file.annotations.push(annotation);
    await writeAnnotationFile(spaceId, key, file, beforeWrite);
    // Edits after it carry it from the text it was made on.
    if ("docPath" in annotation.target) noteCommentMade(spaceId, annotation.target.docPath, annotation.id);
    noteLegacyComment(spaceId, annotation);
    return { annotation, created: true };
  };
  return key.root === "docs" ? withDocPathLock(spaceId, () => withAnnotationStoreLock(spaceId, create, commentAccess()))
    : withAnnotationStoreLock(spaceId, create, commentAccess());
}

async function replyAnnotationRecord(spaceId: string, annotationId: string, body: string, author: AnnotationAuthor, options: AnnotationReplyOptions = {}): Promise<{ annotation: Annotation; replyId: string; created: boolean }> {
  if (await usesDocumentDataV2()) {
    return replyLegacyCompatibleAnnotationV2(
      spaceId,
      annotationId,
      body,
      author,
      options
    )
  }
  return withAnnotationStoreLock(spaceId, async () => {
    const found = await findAnnotation(spaceId, annotationId);
    const idempotencyKey = options.idempotencyKey?.trim() || undefined;
    if (idempotencyKey) {
      const existing = found.annotation.thread.find(
        (message) =>
          message.idempotencyKey === idempotencyKey &&
          message.author.type === author.type &&
          message.author.id === author.id
      );
      if (existing) {
        return { annotation: found.annotation, replyId: existing.id, created: false };
      }
    }
    const now = new Date().toISOString();
    const replyId = newWorktableId("msg", nanoid(handleIdsEnabled() ? 16 : 12));
    const requests = requestsAfterReply(found.annotation.requests ?? [], options.replier, replyId, now, options.to, options.byPerson ? body : undefined);
    const told = await replyBookkeeping(found.annotation, replyId, requests, options);
    const annotation: Annotation = {
      ...found.annotation,
      thread: [
        ...found.annotation.thread,
        {
          id: replyId,
          author,
          body,
          createdAt: now,
          ...(idempotencyKey ? { idempotencyKey } : {}),
          ...told,
        },
      ],
      updatedAt: now,
      updatedBy: author.id,
      ...(requests.length ? { requests } : {}),
    };
    found.file.annotations[found.index] = annotation;
    await writeAnnotationFile(spaceId, found.key, found.file);
    noteLegacyComment(spaceId, annotation);
    return { annotation, replyId, created: true };
  }, commentAccess())
}

/**
 * What a new reply keeps about who wrote it and whom it answers, so the
 * author of the answered message is told of it.
 */
export async function replyBookkeeping(
  annotation: Pick<Annotation, "id" | "spaceId" | "author" | "thread">,
  replyId: string,
  requests: readonly AnnotationRequest[],
  options: AnnotationReplyOptions
): Promise<{ by?: string; answers?: AnnotationMessage["answers"] }> {
  const replier = options.replier;
  if (!replier || replier.kind === "system") return {};
  const { commentWriterParticipant } = await import("./thread-service.ts");
  const answers = await commentReplyAnswers(
    annotation,
    replier.participantId,
    // Only what this reply asks: an older ask still open says nothing of it.
    requests.filter((request) => request.requestedIn === replyId),
    (message) => commentWriterParticipant(message, annotation.spaceId),
    options.answering
  );
  return { by: replier.participantId, ...(answers ? { answers } : {}) };
}

export async function updateAnnotation(spaceId: string, annotationId: string, patch: UpdateAnnotationPatch, updatedBy = "worktable"): Promise<Annotation> {
  assertSpaceAccess(spaceId, "edit");
  if (patch.body !== undefined) {
    throw new DocumentAnnotationError(
      "invalid",
      "Comment text cannot be changed after posting. Reply to add a correction."
    )
  }
  if (await usesDocumentDataV2()) {
    return updateLegacyCompatibleAnnotationV2(
      spaceId,
      annotationId,
      patch,
      updatedBy
    )
  }
  return withAnnotationStoreLock(spaceId, async () => {
    const found = await findAnnotation(spaceId, annotationId);
  const now = new Date().toISOString();
  const annotation: Annotation = {
    ...found.annotation,
    ...patch,
    metadata: patch.metadata ? { ...found.annotation.metadata, ...patch.metadata } : found.annotation.metadata,
    updatedAt: now,
    updatedBy,
  };
  found.file.annotations[found.index] = annotation;
  await writeAnnotationFile(spaceId, found.key, found.file);
  noteLegacyComment(spaceId, annotation);
  return annotation;
})
}

/**
 * Merge the same metadata into several comments on one Doc or HTML Doc,
 * reading and writing its comments once.
 */
/**
 * Moves comments on one Doc to where an edit put their text; see
 * comment-carry.ts. Returns the comments it moved.
 */
export async function retargetDocComments(
  spaceId: string,
  docPath: string,
  targets: ReadonlyMap<string, AnnotationTarget>
): Promise<Annotation[]> {
  assertSpaceAccess(spaceId, commentAccess());
  if (await usesDocumentDataV2()) {
    return retargetDocumentAnnotationsV2({ spaceId, path: docPath, targets });
  }
  return withAnnotationStoreLock(spaceId, async () => {
    const key: AnnotationKey = { root: "docs", key: sanitizeDocPath(docPath) };
    const file = await readAnnotationFile(spaceId, key);
    const changed: Annotation[] = [];
    file.annotations = file.annotations.map((annotation) => {
      const target = targets.get(annotation.id);
      if (!target) return annotation;
      const next: Annotation = { ...annotation, target };
      changed.push(next);
      return next;
    });
    if (changed.length === 0) return [];
    await writeAnnotationFile(spaceId, key, file);
    for (const annotation of changed) noteLegacyComment(spaceId, annotation);
    return changed;
  });
}

export async function setDocumentCommentsMetadata(
  spaceId: string,
  target: AnnotationTarget,
  annotationIds: readonly string[],
  metadata: Record<string, unknown>,
  updatedBy: string
): Promise<Annotation[]> {
  assertSpaceAccess(spaceId, "edit");
  const path = target.type === "widget" ? target.widgetId : "docPath" in target ? target.docPath : undefined;
  if (!path) throw new Error("Comments must belong to a Doc or HTML Doc");
  if (await usesDocumentDataV2()) {
    return setDocumentAnnotationsMetadataV2({ spaceId, path, annotationIds, metadata, updatedBy });
  }
  const key = storageKeyFromTarget(target);
  if (!key) throw new Error("Comments must belong to a Doc or HTML Doc");
  return withAnnotationStoreLock(spaceId, async () => {
    const file = await readAnnotationFile(spaceId, key);
    const wanted = new Set(annotationIds);
    const now = new Date().toISOString();
    const changed: Annotation[] = [];
    file.annotations = file.annotations.map((annotation) => {
      if (!wanted.has(annotation.id)) return annotation;
      const next: Annotation = { ...annotation, metadata: { ...annotation.metadata, ...metadata }, updatedAt: now, updatedBy };
      changed.push(next);
      return next;
    });
    if (changed.length !== wanted.size) throw new Error("A comment is no longer on this document");
    await writeAnnotationFile(spaceId, key, file);
    for (const annotation of changed) noteLegacyComment(spaceId, annotation);
    return changed;
  });
}

async function resolveAnnotationRecord(spaceId: string, annotationId: string, reason: string | undefined, resolvedBy: string): Promise<Annotation> {
  if (await usesDocumentDataV2()) {
    return resolveLegacyCompatibleAnnotationV2(
      spaceId,
      annotationId,
      reason,
      resolvedBy
    )
  }
  return withAnnotationStoreLock(spaceId, async () => {
    const found = await findAnnotation(spaceId, annotationId)
    const now = new Date().toISOString()
    const annotation: Annotation = {
      ...found.annotation,
      status: "resolved",
      updatedAt: now,
      updatedBy: resolvedBy,
    resolution: { resolvedAt: now, resolvedBy, reason, status: "resolved",
      },
  }
    found.file.annotations[found.index] = annotation;
    await writeAnnotationFile(spaceId, found.key, found.file);
    noteLegacyComment(spaceId, annotation);
    return annotation;
  });
}

/** Where a comment in the original layout is, for the pending list. */
function legacyPlace(annotation: Annotation): CommentPlace | null {
  const path = annotatedDocumentPath(annotation)
  if (!path) return null
  const quote = "quote" in annotation.target ? annotation.target.quote : undefined
  return { path, ...(quote ? { quote } : {}) }
}

function noteLegacyComment(spaceId: string, annotation: Annotation): void {
  const place = legacyPlace(annotation)
  if (place) noteCommentChanged(spaceId, annotation, place)
}

/** Open comments in a Space that wait on someone, for the pending list. */
export async function openCommentsWithRequests(
  spaceId: string
): Promise<Array<{ annotation: IndexedComment; place: CommentPlace }>> {
  if (await usesDocumentDataV2()) return listWaitingCommentsV2(spaceId)
  const waiting: Array<{ annotation: IndexedComment; place: CommentPlace }> = []
  let offset: number | undefined = 0
  while (offset !== undefined) {
    // Resolved comments too: a reply on one still tells whoever it answers.
    const page = await listAnnotations(spaceId, { includeResolved: true, limit: 500, offset })
    for (const annotation of page.annotations) {
      const place = legacyPlace(annotation)
      if (place && commentBelongsInIndex(annotation)) {
        waiting.push({ annotation, place })
      }
    }
    offset = page.nextOffset
  }
  return waiting
}

// Commenting on a temporary document keeps it active, like editing it. In
// Storage V2, replies and resolutions run through the document annotation
// service, which records that activity itself.

function annotatedDocumentPath(annotation: Annotation): string | null {
  const target = annotation.target
  if (target.type === "widget") return target.widgetId
  return "docPath" in target ? target.docPath : null
}

async function noteAnnotationActivity(spaceId: string, annotation: Annotation, access: "read" | "edit" = "edit"): Promise<void> {
  const path = annotatedDocumentPath(annotation)
  if (path) await noteDocumentActivity(spaceId, [path], { access })
}

/**
 * A passage named by its words alone, as an agent names one, gets the text
 * either side of where those words are now: once the Doc changes, the same
 * words elsewhere are then never taken for it. A block's passage is looked
 * for in its block.
 */
async function withPassageContext(spaceId: string, target: AnnotationTarget): Promise<AnnotationTarget> {
  if (target.type !== "doc" && target.type !== "block" && target.type !== "text") return target;
  if (!target.quote || target.prefix || target.suffix) return target;
  // The comment shows its context to whoever wrote it: only to one who may
  // read the Doc, as for readAnnotationContext.
  const identity = currentRequestIdentity();
  if (identity && !hasScope(identity.scopes, "docs:read") && !hasScope(identity.scopes, "documents:read")) return target;
  const doc = await readDoc(spaceId, target.docPath);
  if (doc.error || doc.data === null) return target;
  let text: string;
  let within: { start: number; end: number } | undefined;
  if (typeof doc.data === "string") {
    text = markdownReadingText(doc.data).text;
  } else {
    const blocks = flattenBlocks(Array.isArray(doc.data) ? doc.data : []);
    text = blocks.map((entry) => entry.text).join("\n");
    const index = "blockId" in target ? blocks.findIndex((entry) => entry.block.id === target.blockId) : -1;
    if (index >= 0) {
      const start = blocks.slice(0, index).reduce((length, entry) => length + entry.text.length + 1, 0);
      within = { start, end: start + blocks[index]!.text.length };
    }
  }
  const found = findPassage(text, { quote: target.quote }, within);
  if (!found) return target;
  const { prefix, suffix } = passageSelector(text, found.start, found.end);
  return { ...target, prefix, suffix };
}

export async function createAnnotation(spaceId: string, input: CreateAnnotationInput, beforeWrite?: AnnotationWriteGuard): Promise<{ annotation: Annotation; created: boolean }> {
  assertSpaceAccess(spaceId, commentAccess());
  const result = await createAnnotationRecord(
    spaceId,
    { ...input, target: await withPassageContext(spaceId, input.target) },
    beforeWrite
  )
  if (result.created && (input.author ?? DEFAULT_AUTHOR).type !== "system") {
    await noteAnnotationActivity(spaceId, result.annotation, commentAccess())
    const path = annotatedDocumentPath(result.annotation)
    if (path) {
      noteCommentActivity({
        spaceId,
        action: "comment.created",
        path,
        ...(result.documentId ? { documentId: result.documentId } : {}),
        author: result.annotation.author,
        body: result.annotation.body,
        category: result.annotation.category,
      })
    }
  }
  return result
}

export async function replyAnnotation(spaceId: string, annotationId: string, body: string, author: AnnotationAuthor = DEFAULT_AUTHOR, options: AnnotationReplyOptions = {}): Promise<{ annotation: Annotation; replyId: string; created: boolean }> {
  assertSpaceAccess(spaceId, commentAccess());
  const result = await replyAnnotationRecord(spaceId, annotationId, body, author, options)
  if (result.created && author.type !== "system" && !(await usesDocumentDataV2())) {
    await noteAnnotationActivity(spaceId, result.annotation, commentAccess())
    const path = annotatedDocumentPath(result.annotation)
    if (path) {
      noteCommentActivity({
        spaceId,
        action: "comment.replied",
        path,
        author,
        body,
        category: result.annotation.category,
      })
    }
  }
  return result
}

/**
 * Add or remove one emoji on a comment or one of its replies. Nobody is asked
 * anything and the comment's requests stay as they were.
 */
export async function reactAnnotation(spaceId: string, annotationId: string, reaction: CommentReactionInput): Promise<Annotation> {
  assertSpaceAccess(spaceId, commentAccess());
  if (await usesDocumentDataV2()) {
    return reactLegacyCompatibleAnnotationV2(spaceId, annotationId, reaction)
  }
  return withAnnotationStoreLock(spaceId, async () => {
    const found = await findAnnotation(spaceId, annotationId);
    const annotation = commentWithReaction(found.annotation, reaction, new Date().toISOString());
    if (annotation === found.annotation) return annotation;
    found.file.annotations[found.index] = annotation;
    await writeAnnotationFile(spaceId, found.key, found.file);
    noteLegacyComment(spaceId, annotation);
    return annotation;
  }, commentAccess())
}

/**
 * A recipient lets go of what a comment asked them, without replying. The
 * comment itself is unchanged, so it says nothing new to anyone else. `path`
 * is its Doc or HTML Doc, which is where it is looked for.
 */
export async function dismissAnnotationRequests(spaceId: string, path: string, annotationId: string, participantId: string): Promise<Annotation | null> {
  assertSpaceAccess(spaceId, commentAccess());
  if (await usesDocumentDataV2()) {
    return dismissDocumentAnnotationRequestsV2({ spaceId, path, annotationId, participantId })
  }
  return withAnnotationStoreLock(spaceId, async () => {
    const found = await findAnnotation(spaceId, annotationId);
    const annotation: Annotation = {
      ...found.annotation,
      requests: requestsAfterDone(found.annotation.requests ?? [], participantId, new Date().toISOString()),
    };
    found.file.annotations[found.index] = annotation;
    await writeAnnotationFile(spaceId, found.key, found.file);
    noteLegacyComment(spaceId, annotation);
    return annotation;
  }, commentAccess())
}

export async function resolveAnnotation(spaceId: string, annotationId: string, reason?: string, resolvedBy = "worktable"): Promise<Annotation> {
  assertSpaceAccess(spaceId, "edit");
  const annotation = await resolveAnnotationRecord(spaceId, annotationId, reason, resolvedBy)
  if (!NON_ENGAGING_ACTORS.has(resolvedBy) && !(await usesDocumentDataV2())) {
    await noteAnnotationActivity(spaceId, annotation)
    const path = annotatedDocumentPath(annotation)
    if (path && resolvedBy !== "worktable") {
      noteCommentActivity({
        spaceId,
        action: "comment.resolved",
        path,
        author: {
          type: resolvedBy === "user" || resolvedBy === "local:owner" ? "user" : "agent",
          id: resolvedBy,
        },
        body: annotation.body,
        category: annotation.category,
      })
    }
  }
  return annotation
}

function textFromInline(content: unknown): string {
  if (typeof content === "string") return content;
  if (content && typeof content === "object" && !Array.isArray(content)) return textFromTable(content);
  if (!Array.isArray(content)) return "";
  return content.map((item) => {
    if (!item || typeof item !== "object") return "";
    const record = item as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    return textFromInline(record.content);
  }).join("");
}

/**
 * A table's text: each cell with words on a line of its own, as a reader
 * on the page sees them, so passages beside a table are found by the same
 * text there and here. Keep in step with the editor's blockToPlainText.
 */
function textFromTable(content: object): string {
  const rows = (content as { rows?: unknown }).rows;
  if (!Array.isArray(rows)) return "";
  return rows
    .flatMap((row) => {
      const cells = (row as { cells?: unknown } | null)?.cells;
      return Array.isArray(cells) ? cells : [];
    })
    .map((cell) => textFromInline(Array.isArray(cell) ? cell : (cell as { content?: unknown } | null)?.content))
    .filter(Boolean)
    .join("\n");
}

export function flattenBlocks(blocks: unknown[], out: Array<{ block: Record<string, unknown>; text: string }> = []): Array<{ block: Record<string, unknown>; text: string }> {
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const record = block as Record<string, unknown>;
    out.push({ block: record, text: textFromInline(record.content) });
    if (Array.isArray(record.children)) flattenBlocks(record.children, out);
  }
  return out;
}

function blockContext(
  flattened: Array<{ block: Record<string, unknown>; text: string }>,
  idx: number,
  docPath: string,
  selectorMatch: AnnotationContext["selectorMatch"]
): AnnotationContext {
  return {
    targetExists: true,
    selectorMatch,
    docPath,
    block: flattened[idx]!.block,
    beforeBlocks: flattened.slice(Math.max(0, idx - 2), idx).map((entry) => entry.block),
    afterBlocks: flattened.slice(idx + 1, idx + 3).map((entry) => entry.block),
    excerpt: flattened[idx]!.text,
  };
}

export async function getAnnotationContext(spaceId: string, annotationOrTarget: string | AnnotationTarget): Promise<AnnotationContext> {
  assertSpaceAccess(spaceId);
  const target = typeof annotationOrTarget === "string" ? (await readAnnotation(spaceId, annotationOrTarget)).target : annotationOrTarget;
  if (target.type === "widget") {
    // Doc-level context only (no block anchoring inside the sandboxed iframe):
    // name + description + a truncated slice of the authored HTML. Agents that
    // need the full source, read it through worktable_html_read with includeHtml.
    const { data: widget } = await readWidget(spaceId, target.widgetId);
    if (!widget) return { targetExists: false, selectorMatch: "missing" };
    const { data: html } = await readWidgetHtml(spaceId, target.widgetId);
    if (target.element) {
      // The element's own lines in the page as written, numbered as
      // worktable_html_read returns them.
      const place = locateHtmlElement(html ?? "", { element: target.element, quote: target.quote });
      if (!place) return { targetExists: false, selectorMatch: "stale" };
      const { kind, ...lines } = place;
      return kind === "element"
        ? { targetExists: true, selectorMatch: place.match, startLine: lines.startLine, endLine: lines.endLine, excerpt: lines.excerpt }
        : { targetExists: false, selectorMatch: "stale", ...lines };
    }
    const excerpt = [widget.name, widget.description, (html ?? "").slice(0, 4000)]
      .filter(Boolean)
      .join("\n");
    return { targetExists: true, selectorMatch: "exact", excerpt };
  }
  if (!("docPath" in target)) return { targetExists: true, selectorMatch: "exact" };
  // An edit removed its words: the same words elsewhere aren't it.
  if (annotationTextRemoved(target)) return { targetExists: false, selectorMatch: "stale", docPath: target.docPath };
  const doc = await readDoc(spaceId, target.docPath);
  if (doc.error || doc.data === null) return { targetExists: false, selectorMatch: "missing", docPath: target.docPath };
  const quote = "quote" in target ? target.quote : undefined;
  if (typeof doc.data === "string") {
    if (!quote) {
      return { targetExists: true, selectorMatch: "exact", docPath: target.docPath, excerpt: doc.data.slice(0, 2000) };
    }
    const passage = locateMarkdownPassage(doc.data, {
      quote,
      prefix: "prefix" in target ? target.prefix : undefined,
      suffix: "suffix" in target ? target.suffix : undefined,
    });
    if (!passage) return { targetExists: false, selectorMatch: "stale", docPath: target.docPath };
    return {
      targetExists: true,
      selectorMatch: passage.match,
      docPath: target.docPath,
      excerpt: markdownPassageLines(doc.data, passage),
      startLine: passage.startLine,
      endLine: passage.endLine,
    };
  }
  const flattened = flattenBlocks(Array.isArray(doc.data) ? doc.data : []);
  if (target.type === "doc") {
    if (!quote) {
      return { targetExists: true, selectorMatch: "exact", docPath: target.docPath, excerpt: flattened.map((b) => b.text).filter(Boolean).join("\n").slice(0, 2000) };
    }
    const passage = findPassageBlock(
      flattened.map((entry) => entry.text),
      { quote, prefix: target.prefix, suffix: target.suffix }
    );
    if (!passage) return { targetExists: false, selectorMatch: "stale", docPath: target.docPath };
    return blockContext(flattened, passage.index, target.docPath, passage.match);
  }
  const idx = flattened.findIndex((entry) => entry.block.id === target.blockId);
  if (idx >= 0) {
    return blockContext(flattened, idx, target.docPath, "exact");
  }
  // The block is gone, as when a Doc is rewritten as Markdown and its
  // blocks get new ids: the block that holds its passage now, found as the
  // editor finds it.
  if (quote) {
    const passage = findPassageBlock(
      flattened.map((entry) => entry.text),
      { quote, prefix: target.prefix, suffix: target.suffix }
    );
    if (passage) return blockContext(flattened, passage.index, target.docPath, "fuzzy");
    return { targetExists: false, selectorMatch: "stale", docPath: target.docPath };
  }
  return { targetExists: false, selectorMatch: "missing", docPath: target.docPath };
}

/**
 * A comment as a reader may see it. What describes an element of an HTML
 * Doc's page is taken from the page: its opening tag, its attributes and its
 * place. It goes only to a reader who may read HTML Docs. Likewise the text
 * around a passage, and the words edits carried it to, are the Doc's own
 * text: a reader who may not read Docs sees only the words it was made on.
 */
export function annotationForReader<T extends { target: AnnotationTarget }>(
  annotation: T,
  scopes: readonly string[]
): T {
  const target = passageTargetForReader(annotation.target, readsDocs(scopes));
  if (target.type !== "widget" || !target.element || hasScope([...scopes], "widgets:read")) {
    return target === annotation.target ? annotation : { ...annotation, target };
  }
  const shown = { ...target };
  delete shown.element;
  return { ...annotation, target: shown };
}

export function readsDocs(scopes: readonly string[]): boolean {
  return hasScope([...scopes], "docs:read") || hasScope([...scopes], "documents:read");
}

/** A passage's target for a reader who may not read Docs: see annotationForReader. */
export function passageTargetForReader<T extends object>(target: T, docs: boolean): T {
  if (docs || !("docPath" in target)) return target;
  const shown = { ...target } as Record<string, unknown>;
  if (!("prefix" in shown) && !("suffix" in shown) && !("original" in shown)) return target;
  const original = shown["original"] as { quote?: unknown } | undefined;
  if (typeof original?.quote === "string") shown["quote"] = original.quote;
  delete shown["prefix"];
  delete shown["suffix"];
  delete shown["original"];
  return shown as T;
}

/**
 * What a comment is about, for a reader who may read it. The context quotes
 * the Doc or the HTML Doc's page, so it takes the scope that reads those;
 * reading comments alone does not show what they are about.
 */
export async function readAnnotationContext(
  spaceId: string,
  annotationId: string,
  scopes: readonly string[]
): Promise<{ context: AnnotationContext } | { missingScope: string }> {
  const { target } = await readAnnotation(spaceId, annotationId);
  const granted = [...scopes];
  if (target.type === "widget") {
    if (!hasScope(granted, "widgets:read")) return { missingScope: "widgets:read" };
  } else if ("docPath" in target && !hasScope(granted, "docs:read") && !hasScope(granted, "documents:read")) {
    return { missingScope: "docs:read" };
  }
  return { context: await getAnnotationContext(spaceId, target) };
}

export class AnnotationPathMoveConflictError extends Error {}

async function renameAnnotationDocPathLocked(
  spaceId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  const oldKey: AnnotationKey = {
    root: "docs",
    key: sanitizeDocPath(oldPath),
  };
  const newKey: AnnotationKey = {
    root: "docs",
    key: sanitizeDocPath(newPath),
  };
  const oldFilePath = annotationPath(spaceId, oldKey);
  if (!existsSync(oldFilePath)) return;
  const newFilePath = annotationPath(spaceId, newKey);
  if (existsSync(newFilePath)) {
    throw new Error(`Target annotation state already exists: ${newPath}`);
  }
  await mkdir(dirname(newFilePath), { recursive: true });
  await rename(oldFilePath, newFilePath);
  const file = await readAnnotationFile(spaceId, newKey);
  file.annotations = file.annotations.map((annotation) => {
    if (!("docPath" in annotation.target)) return annotation;
    return {
      ...annotation,
      target: { ...annotation.target, docPath: newPath },
      updatedAt: new Date().toISOString(),
    };
  });
  await writeAnnotationFile(spaceId, newKey, file);
}

/** Reject a legacy move that would overwrite independently-owned annotations. */
export async function validateAnnotationDocPathMoves(
  spaceId: string,
  moves: Array<{ from: string; to: string }>
): Promise<void> {
  assertSpaceAccess(spaceId);
  await withAnnotationStoreLock(spaceId, async () => {
    const prepared = moves.map(({ from, to }) => ({
      from,
      to,
      fromKey: {
        root: "docs" as const,
        key: sanitizeDocPath(from),
      },
      fromFile: annotationPath(spaceId, {
        root: "docs",
        key: sanitizeDocPath(from),
      }),
      toFile: annotationPath(spaceId, {
        root: "docs",
        key: sanitizeDocPath(to),
      }),
    }));
    for (const move of prepared) {
      if (move.fromFile !== move.toFile && existsSync(move.fromFile)) {
        await readAnnotationFile(spaceId, move.fromKey);
      }
    }
    for (const move of prepared) {
      if (move.fromFile !== move.toFile && existsSync(move.toFile)) {
        throw new AnnotationPathMoveConflictError(
          `Target annotation state already exists: ${move.to}`
        );
      }
    }
  });
}

export async function renameAnnotationDocPath(
  spaceId: string,
  oldPath: string,
  newPath: string
): Promise<void> {
  assertSpaceAccess(spaceId, "edit");
  await withAnnotationStoreLock(spaceId, () =>
    renameAnnotationDocPathLocked(spaceId, oldPath, newPath)
  );
  noteCommentsMoved(spaceId);
}

export async function deleteAnnotationDocPath(
  spaceId: string,
  docPath: string
): Promise<void> {
  assertSpaceAccess(spaceId, "edit");
  await withAnnotationStoreLock(spaceId, async () => {
    const path = annotationPath(spaceId, {
      root: "docs",
      key: sanitizeDocPath(docPath),
    });
    if (existsSync(path)) await rm(path, { force: true });
  });
  noteCommentsMoved(spaceId);
}

// Widget ids are immutable (rename only changes display metadata), so unlike
// docs there is no rename cascade — only the delete cascade.
export async function deleteAnnotationWidgetId(
  spaceId: string,
  widgetId: string
): Promise<void> {
  assertSpaceAccess(spaceId, "edit");
  if (!WidgetIdSchema.safeParse(widgetId).success) return;
  await withAnnotationStoreLock(spaceId, async () => {
    const path = annotationPath(spaceId, {
      root: "widgets",
      key: widgetId,
    });
    if (existsSync(path)) await rm(path, { force: true });
  });
  noteCommentsMoved(spaceId);
}
