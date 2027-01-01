import { prunedDocumentHistoryV2 } from "../document-version-compatibility-v2.ts";
import { withVersionHeld } from "../version-holds.ts";
import { withAdmittedRoom } from "../storage-limit.ts";
import { buildWidgetCsp, canWidgetRecord, deniedWidgetQueryCollection, widgetRecordReadGuard, WidgetRecordAccessError } from "../widget-runtime-policy.ts";
import { requireScope, requireHumanWorkspaceOwner, restWriteActor } from "../auth.ts";
import { documentSourceDisposition } from "../content-disposition.ts";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import { DocumentLifetimeSchema, PageEditActionSchema, WIDGET_RESERVED_SEGMENTS, WidgetIdSchema, type WidgetFile } from "@worktable/types";
import { applyLifetimeOnCreate, ArchiveOnSchema, lifetimeCreateError } from "../document-lifetime.ts";
import { readSpace, slugifyDocPath } from "../store.ts";
import { readDocumentCatalogSnapshot } from "../document-query.ts";
import { getWidgetContentPath, getWidgetPath, listWidgets, readWidget, readWidgetDocument, setWidgetArchived, updateWidgetMetadata, withWidgetWriteLock, writeWidget } from "../widget-store.ts";
import { createRecord, deleteRecord, queryRecords, readRecord, readWidgetState, RecordQueryError, setRecordArchive, updateRecord, writeWidgetState } from "../record-store.ts";
import { recordRevision } from "../record-revision.ts";
import { applyWidgetTheme, getBlockingWidgetIssue, hasAuthoredScripts, injectWidgetHostStyles, injectWidgetRuntime, normalizeTheme, validateWidgetHtml, widgetRuntimeScriptHash } from "../widget-authoring.ts";
import { htmlSpaceImagesEnabled, inlineHtmlSpaceImages } from "../html-space-images.ts";
import { builtFrame, builtFrameResponse } from "../html-frame-cache.ts";
import { workspaceCacheKey } from "../workspace.ts";
import { captureWidgetContentForOverwrite, captureWidgetVersionContent, getWidgetProvenance, getWidgetVersion, listWidgetVersions, recordWidgetVersion } from "../widget-version-store.ts";
import { invalidateSearchIndex, noteRecordMutated } from "../search-index.ts";
import { wsManager } from "../ws.ts";
import { htmlContentRevisionOf, htmlSourceRevision } from "../document-content-revision.ts";
import { deleteHtmlDocument } from "../html-document-delete.ts";
import { moveHtmlDocument } from "../html-document-move.ts";
import { createHtmlDocument } from "../html-document-create.ts";
import { HtmlDocumentWriteError, updateHtmlDocumentLocked } from "../html-document-update.ts";
import { DocEditError } from "../markdown-edit.ts";
import { pathIsHidden } from "../document-format-registry.ts";
import { HIDDEN_NAME_MESSAGE } from "../document-path.ts";
import { assertWriterHolds, authorizeHtmlPermissions, HtmlPermissionError, isPersonWriter, pageAccessWarnings } from "../html-permission-authority.ts";
import { answerPageAccess, editActionsOf, noteTriedSite, PageAccessAnswerError, siteOf, withoutNetworkAsk, type PageAccessAnswer } from "../html-page-access.ts";
import { hasScope, type TokenIdentity } from "../token-store.ts";
import { isSpaceGuest } from "../team-policy.ts";
import { ManagedDocumentAdmissionError } from "../document-identity-admission.ts";
import {
  HtmlDocumentPathConflictError,
  withCanonicalHtmlDocumentPath,
} from "../html-document-path.ts";
import {
  htmlDocumentSourceExistsV2,
  isHtmlDocumentPath,
  usesHtmlDocumentStorageV2,
} from "../html-document-storage-v2.ts";

export const widgetsRouter: Hono = new Hono();

widgetsRouter.use("*", async (c, next) => {
  const rest = parseWidgetTarget(c)?.rest;
  const read = c.req.method === "GET" || c.req.method === "HEAD" ||
    (c.req.method === "POST" && rest?.length === 3 && rest[0] === "records" && rest[2] === "query");
  return requireScope(read ? "widgets:read" : "widgets:write")(c, next);
});

const WidgetPermissionsInputSchema = z.object({
  network: z.boolean().optional(),
  records: z.record(z.string(), z.object({
    read: z.boolean().optional(),
    create: z.boolean().optional(),
    update: z.boolean().optional(),
    delete: z.boolean().optional(),
  })).optional(),
  state: z.object({ read: z.boolean().optional(), write: z.boolean().optional() }).optional(),
});

function normalizeWidgetPermissions(input: z.infer<typeof WidgetPermissionsInputSchema> | undefined) {
  if (!input) return undefined;
  return {
    network: input.network ?? false,
    records: input.records ?? {},
    state: { read: input.state?.read ?? true, write: input.state?.write ?? true },
  };
}

/**
 * What this caller's write may grant. A grant beyond the caller's own
 * access answers 403; only a person can allow external network access.
 */
function grantedPermissions(
  c: Context,
  requested: WidgetFile["permissions"] | undefined,
  existing?: Pick<WidgetFile, "permissions" | "requests" | "access">,
  html?: string,
): ReturnType<typeof authorizeHtmlPermissions> | Response | null {
  const identity = c.get("identity") as TokenIdentity | undefined;
  try {
    return authorizeHtmlPermissions({ requested, existing, person: isPersonWriter(identity), identity, scopes: identity?.scopes ?? [], ...(html !== undefined ? { html } : {}) });
  } catch (error) {
    if (!(error instanceof HtmlPermissionError)) throw error;
    return c.json({ error: error.message, code: "FORBIDDEN", missingScope: error.missingScope }, 403);
  }
}

/** A 403 when the page would keep Record access its restorer doesn't hold. */
function assertRestorerHolds(c: Context, permissions: WidgetFile["permissions"]): Response | null {
  const identity = c.get("identity") as TokenIdentity | undefined;
  try {
    assertWriterHolds(permissions, identity?.scopes ?? []);
    return null;
  } catch (error) {
    if (!(error instanceof HtmlPermissionError)) throw error;
    return c.json({ error: error.message, code: "FORBIDDEN", missingScope: error.missingScope }, 403);
  }
}

const CreateWidgetSchema = z.object({
  id: z.string().optional(),
  folder: z.string().optional(),
  name: z.string().min(1),
  description: z.string().optional(),
  html: z.string().min(1),
  createdBy: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  permissions: WidgetPermissionsInputSchema.optional(),
  /** Omitted lifetimes are durable. */
  lifetime: DocumentLifetimeSchema.optional(),
  archiveOn: ArchiveOnSchema.optional(),
});

const PutWidgetSchema = z.object({
  name: z.string().min(1),
  description: z.string().optional(),
  html: z.string().min(1),
  updatedBy: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  permissions: WidgetPermissionsInputSchema.optional(),
  /** The revision the writer read: the ETag of its source (content?format=raw). */
  expectedRevision: z.string().min(1).max(256).optional(),
});

const HTML_REVISION_REQUIRED =
  "Replacing an HTML Doc needs the revision you read. Read its source, then send its ETag as expectedRevision.";
const HTML_REVISION_CHANGED =
  "This HTML Doc changed since you read it. Read it again, then replace it with its new revision.";
const HTML_RESTORE_REVISION_REQUIRED =
  "Restoring a version of an HTML Doc needs the revision you read. Read its source, then send its ETag as expectedRevision.";
const HTML_RESTORE_REVISION_CHANGED =
  "This HTML Doc changed since you read it. Read it again, then restore from its new revision.";

const RestoreWidgetVersionSchema = z.object({
  /** The revision the restorer read: the ETag of its source (content?format=raw). */
  expectedRevision: z.string().min(1).max(256).optional(),
});

const PatchWidgetSchema = z.object({
  /**
   * A person allows the older "any website" request, for the revision they
   * saw; false denies it, or switches off any website once allowed.
   */
  allowNetwork: z.boolean().optional(),
  /** A person's answer about one collection the page edits, or one site it uses. */
  access: z.union([
    z.object({ collection: z.string().min(1).max(200), allow: z.boolean(), actions: z.array(PageEditActionSchema).max(3).optional() }).strict(),
    z.object({ site: z.string().min(1).max(260), allow: z.boolean() }).strict(),
  ]).optional(),
  /** A site the page's frame was refused while someone had it open. */
  triedSite: z.string().min(1).max(260).optional(),
  revision: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  updatedBy: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const MoveWidgetSchema = z.object({
  newPath: z.string().min(1),
});

const ArchiveWidgetSchema = z.object({
  reason: z.string().optional(),
  archivedBy: z.string().optional(),
});

// Widgets render in an opaque-origin sandbox; this CSP is the real egress control.
// By default a widget may only talk same-origin (its brokered /records + /state via
// the parent). The `network` permission is the opt-in that
// widens connect-src to allow outbound HTTPS and WebSockets. Scripts/styles/assets stay locked to
// inline + data/blob regardless — external resource loading is never granted here.
//
// The `sandbox allow-scripts` directive forces an OPAQUE origin even when this
// content is loaded as a top-level document (the "Open in new tab" action serves
// /content directly, outside the iframe's sandbox attribute). Without it, authored
// widget JS would run at the real app origin there and its fetch to
// /versions/checkpoint would carry Sec-Fetch-Site: same-origin and pass the
// human-attribution gate. In-iframe use is unaffected — the iframe already sandboxes to
// an opaque origin, and the broker validates event.source, not the frame origin.

async function ensureWidgetAccess(spaceId: string, widgetId: string, collectionId: string, action: "read" | "create" | "update" | "delete") {
  const { data: widget, error } = await readWidget(spaceId, widgetId);
  if (error || !widget) return { widget: null, response: new Response(JSON.stringify({ error: error ?? "Widget not found", code: "NOT_FOUND" }), { status: 404, headers: { "Content-Type": "application/json" } }) };
  if (action !== "read" && !canWidgetRecord(widget, collectionId, action) && widget.requests?.records?.[collectionId]?.includes(action)) {
    // Asked for, and waiting on a person: the page shows the request.
    return { widget: null, response: new Response(JSON.stringify({
      error: `Editing Records in ${collectionId} waits for a person to allow it on this page.`,
      code: "NEEDS_APPROVAL",
    }), { status: 403, headers: { "Content-Type": "application/json" } }) };
  }
  if (!canWidgetRecord(widget, collectionId, action)) return { widget: null, response: new Response(JSON.stringify({
    error: `This HTML doc has no ${action} access to Records in ${collectionId}`,
    code: "FORBIDDEN",
    missingPermission: `permissions.records.${collectionId}.${action}`,
    suggestedPermissions: { records: { [collectionId]: { [action]: true } } },
  }), { status: 403, headers: { "Content-Type": "application/json" } }) };
  return { widget, response: null };
}

// ---- Path parsing ------------------------------------------------------------
//
// Widget ids are slash-joined canonical segments (`plans/q3-redesign`), so the
// framework's single-segment `:widgetId` param cannot carry them. Instead each
// method registers a `/*` catch-all and the id/action boundary is parsed here.
// The parse is unambiguous because reserved names (records, state, content,
// archive, restore) are forbidden inside NESTED widget ids: the FIRST reserved
// segment in the sub-path is the boundary between the widget id and the action.
// One carve-out: the position immediately after /widgets/ can never be an
// action, so a reserved word there is a legacy FLAT widget id (valid before
// path-style ids) and the boundary moves past it. The extracted id is
// validated against WidgetIdSchema after per-segment decoding, so
// traversal/encoding artifacts (`..`, `%2e%2e`, empty segments) can never
// reach the legacy store. V2 uses a collision-free encoded route and the
// common document-path validator instead.

const RESERVED_BOUNDARIES = new Set<string>(WIDGET_RESERVED_SEGMENTS);

type WidgetTarget = { widgetId: string; rest: string[] };

function parseWidgetTarget(c: Context): WidgetTarget | null {
  // Full request path: /api/spaces/<spaceId>/widgets/<...sub>
  const parts = c.req.path.split("/").filter((part) => part.length > 0);
  if (parts.length < 5 || parts[0] !== "api" || parts[1] !== "spaces" || parts[3] !== "widgets") return null;
  const sub = parts.slice(4);
  if (sub[0] === "__document" && sub[1]) {
    try {
      const widgetId = Buffer.from(sub[1], "base64url").toString("utf8");
      return isHtmlDocumentPath(widgetId)
        ? {
            widgetId,
            rest: sub.slice(2).map((segment) => decodeURIComponent(segment)),
          }
        : null;
    } catch {
      return null;
    }
  }
  let boundary = sub.findIndex((segment) => RESERVED_BOUNDARIES.has(segment));
  if (boundary === -1) boundary = sub.length;
  if (boundary === 0) boundary = 1;
  let widgetId: string;
  let rest: string[];
  try {
    widgetId = sub.slice(0, boundary).map((segment) => decodeURIComponent(segment)).join("/");
    rest = sub.slice(boundary).map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
  if (!WidgetIdSchema.safeParse(widgetId).success) return null;
  return { widgetId, rest };
}

// Logical move is a POST-only trailing action. Parse it separately instead of
// reserving `move` in WidgetIdSchema, which would invalidate existing nested
// ids that legitimately contain that segment.
function parseWidgetMoveTarget(c: Context): WidgetTarget | null {
  const parts = c.req.path.split("/").filter((part) => part.length > 0);
  if (
    parts.length < 6 ||
    parts[0] !== "api" ||
    parts[1] !== "spaces" ||
    parts[3] !== "widgets" ||
    parts.at(-1) !== "move"
  ) {
    return null;
  }
  try {
    const widgetId = parts
      .slice(4, -1)
      .map((segment) => decodeURIComponent(segment))
      .join("/");
    return WidgetIdSchema.safeParse(widgetId).success
      ? { widgetId, rest: ["move"] }
      : null;
  } catch {
    return null;
  }
}

function widgetNotFound(c: Context) {
  return c.json({ error: "Widget not found", code: "NOT_FOUND" }, 404);
}

async function widgetArtifactsExist(
  spaceId: string,
  widgetId: string
): Promise<boolean> {
  return (await usesHtmlDocumentStorageV2())
    ? htmlDocumentSourceExistsV2(spaceId, widgetId)
    : existsSync(dirname(getWidgetPath(spaceId, widgetId)))
}

async function atCanonicalHtmlPath(
  c: Context,
  spaceId: string,
  widgetId: string,
  transaction: () => Promise<Response>,
  redirectCanonicalContent = false,
  materialize = false,
  transactionOwnsPathLock = false
) {
  try {
    return await withCanonicalHtmlDocumentPath(
      spaceId,
      widgetId,
      transaction,
      { materialize, transactionOwnsPathLock }
    );
  } catch (error) {
    if (error instanceof HtmlDocumentPathConflictError) {
      if (redirectCanonicalContent && error.canonicalPath) {
        const canonicalUrl = new URL(c.req.url);
        const canonicalId = Buffer.from(
          error.canonicalPath,
          "utf8"
        ).toString("base64url");
        canonicalUrl.pathname = `/api/spaces/${encodeURIComponent(spaceId)}/widgets/__document/${canonicalId}/content`;
        return c.redirect(canonicalUrl.toString(), 307);
      }
      return c.json(
        {
          error: error.message,
          code: "CONFLICT",
          ...(error.canonicalPath ? { canonicalPath: error.canonicalPath } : {}),
        },
        409,
      );
    }
    throw error;
  }
}

// ---- Collection routes -------------------------------------------------------

widgetsRouter.get("/", async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const includeArchived = c.req.query("includeArchived") === "true";
  const { data: space, error } = await readSpace(spaceId);
  if (error || !space) return c.json({ error: error ?? "Space not found", code: "NOT_FOUND" }, 404);
  return c.json({
    widgets: await listWidgets(spaceId, {
      includeArchived,
      catalog: () => readDocumentCatalogSnapshot(spaceId),
    }),
  });
});

widgetsRouter.post("/", async (c) => {
  const denied = appOnlyOr403(c, "Creating an HTML doc");
  if (denied) return denied;
  const spaceId = c.req.param("spaceId") ?? "";
  const { data: space, error } = await readSpace(spaceId);
  if (error || !space) return c.json({ error: error ?? "Space not found", code: "NOT_FOUND" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = CreateWidgetSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const lifetimeError = lifetimeCreateError(parsed.data.lifetime, parsed.data.archiveOn);
  if (lifetimeError) return c.json({ error: lifetimeError, code: "VALIDATION_ERROR" }, 400);

  const storageV2 = await usesHtmlDocumentStorageV2();
  if (
    parsed.data.folder !== undefined &&
    (storageV2
      ? !isHtmlDocumentPath(parsed.data.folder)
      : !WidgetIdSchema.safeParse(parsed.data.folder).success)
  ) {
    return c.json({ error: "Invalid HTML document folder path.", code: "VALIDATION_ERROR" }, 400);
  }
  if (
    parsed.data.id !== undefined &&
    (storageV2
      ? !isHtmlDocumentPath(parsed.data.id)
      : !WidgetIdSchema.safeParse(parsed.data.id).success)
  ) {
    return c.json({
      error: storageV2
        ? `Invalid HTML document path "${parsed.data.id}".`
        : `Invalid widget id "${parsed.data.id}". Ids are slash-separated segments of lowercase letters, digits, and hyphens; nested ids may not use reserved segment names (records, state, content, archive, restore, versions, review).`,
      code: "VALIDATION_ERROR",
    }, 400);
  }
  const granted = grantedPermissions(c, normalizeWidgetPermissions(parsed.data.permissions), undefined, parsed.data.html);
  if (granted instanceof Response) return granted;
  const permissions = granted ? granted.permissions : normalizeWidgetPermissions(parsed.data.permissions);
  const warnings = validateWidgetHtml(parsed.data.html, permissions, granted ? granted.requests : undefined);
  const blockingIssue = getBlockingWidgetIssue(warnings);
  if (blockingIssue) return c.json({ error: blockingIssue.message, code: blockingIssue.code, warnings }, 400);
  if (granted) warnings.push(...pageAccessWarnings(granted));
  let outcome: { data?: WidgetFile; error?: string };
  try {
    outcome = await createHtmlDocument({
      spaceId,
      explicitId: parsed.data.id,
      folder: parsed.data.folder,
      name: parsed.data.name,
      description: parsed.data.description,
      html: parsed.data.html,
      createdBy: restWriteActor(c, parsed.data.createdBy),
      metadata: parsed.data.metadata,
      permissions,
      requests: granted?.requests,
      spaceImages: granted?.spaceImages,
      versionSource: "rest-api",
      versionUpdatedBy: restWriteActor(c, parsed.data.createdBy),
    });
  } catch (error) {
    if (error instanceof ManagedDocumentAdmissionError) {
      return c.json({ error: error.message, code: "CONFLICT" }, 409);
    }
    throw error;
  }
  if (!outcome.data) return c.json({ error: outcome.error ?? "Write failed", code: "VALIDATION_ERROR" }, 400);
  const id = outcome.data.id;
  invalidateSearchIndex({ spaceId, path: id });
  const lifetime = await applyLifetimeOnCreate({
    spaceId,
    path: id,
    lifetime: parsed.data.lifetime,
    archiveOn: parsed.data.archiveOn,
  });
  wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId: id, data: outcome.data });
  return c.json({ widget: outcome.data, widgetId: id, warnings, ...lifetime }, 201);
});

// ---- Handlers ----------------------------------------------------------------

/**
 * Whether a frame may carry the Space images its page names: only with the
 * feature on, for a caller that may read the Space's files. A person's
 * session may; a token needs documents:read, not only widgets:read.
 */
function mayShowSpaceImages(c: Context): boolean {
  if (!htmlSpaceImagesEnabled()) return false;
  const identity = c.get("identity") as TokenIdentity | undefined;
  return isPersonWriter(identity) || hasScope(identity?.scopes ?? [], "documents:read");
}

/**
 * A response, or what makes it once the Space's document path lock is
 * released: reading images and compressing a frame must not hold the Space.
 */
type Deferrable = Response | (() => Promise<Response>);

async function handleGetContent(c: Context, spaceId: string, widgetId: string): Promise<Deferrable> {
  const { data: document, error } = await readWidgetDocument(spaceId, widgetId);
  if (error || !document) return c.json({ error: error ?? "Widget not found", code: "NOT_FOUND" }, 404);
  const { widget, html: data } = document;
  // format=raw returns the authored source (no theme/runtime injection) — the
  // portable form used by Copy HTML. Content-Disposition keeps a directly
  // opened URL from rendering as a live page outside the sandboxed frame.
  if (c.req.query("format") === "raw") {
    const filename = widgetId.split("/").pop() ?? widgetId;
    return new Response(data, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": buildWidgetCsp(false),
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": documentSourceDisposition(`${filename}.html`),
        // The revision a replace (PUT) of this source names.
        ETag: `"${htmlSourceRevision(document.sourceBytes)}"`,
      },
    });
  }
  const theme = normalizeTheme(c.req.query("theme"));
  // Space images go only to a caller that may read the Space's files; any
  // other gets the page as it is, and a frame its revision doesn't name.
  const images = widget.spaceImages === true && mayShowSpaceImages(c);
  // A frame asked for by its current revision never changes: the browser
  // keeps it. Any other request revalidates, so it never holds old content.
  const revision = await htmlContentRevisionOf(spaceId, widgetId, document, { lockHeld: true });
  const withheld = htmlSpaceImagesEnabled() && widget.spaceImages === true && !images;
  const current = !withheld && c.req.query("rev") === revision;
  const scripted = hasAuthoredScripts(data);
  const scriptSrc = scripted
    ? undefined
    : widgetRuntimeScriptHash(spaceId, widgetId);
  const headers: Record<string, string> = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": buildWidgetCsp(
      widget.permissions?.network ? true : (widget.permissions?.sites ?? []),
      new URL(c.req.url).origin,
      { scriptSrc }
    ),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": current
      ? "private, max-age=31536000, immutable"
      : "private, no-cache",
    ...(current ? { Vary: "Cookie, Authorization" } : {}),
  };
  const themedHtml = () =>
    injectWidgetRuntime(applyWidgetTheme(data, theme), spaceId, widgetId, {
      scripted,
    });
  if (!images) return new Response(themedHtml(), { headers });
  // A frame with Space images is kept built and compressed by its revision.
  const key = `${workspaceCacheKey()}\0${spaceId}\0${widgetId}\0${revision}\0${theme}`;
  return async () => {
    const frame = await builtFrame(key, async () => {
      const page = await inlineHtmlSpaceImages(spaceId, widgetId, themedHtml());
      // Kept once built when it names Space images, shown or not.
      return { html: page.html, keep: page.named };
    });
    return builtFrameResponse(c.req.raw, frame, headers);
  };
}

async function handleGetState(c: Context, spaceId: string, widgetId: string) {
  const { data: widget, error } = await readWidget(spaceId, widgetId);
  if (error || !widget) return c.json({ error: error ?? "Widget not found", code: "NOT_FOUND" }, 404);
  if (widget.permissions.state?.read === false) return c.json({ error: "Widget state read is not allowed", code: "FORBIDDEN", missingPermission: "permissions.state.read", suggestedPermissions: { state: { read: true } } }, 403);
  return c.json({ state: await readWidgetState(spaceId, widgetId) });
}

async function handlePutState(c: Context, spaceId: string, widgetId: string) {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ state: z.record(z.string(), z.unknown()) }).safeParse(body);
  // Keep authorization and the state write on one widget generation so bundle
  // deletion can serialize before moving the directory.
  return withWidgetWriteLock(spaceId, widgetId, async () => {
    const { data: widget, error } = await readWidget(spaceId, widgetId);
    if (error || !widget) return c.json({ error: error ?? "Widget not found", code: "NOT_FOUND" }, 404);
    if (widget.permissions.state?.write === false) return c.json({ error: "Widget state write is not allowed", code: "FORBIDDEN", missingPermission: "permissions.state.write", suggestedPermissions: { state: { write: true } } }, 403);
    if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
    const state = await writeWidgetState(spaceId, widgetId, parsed.data.state);
    return c.json({ state });
  });
}

async function handleRecordsQuery(c: Context, spaceId: string, widgetId: string, collectionId: string) {
  const denied = await requireScope("records:read")(c, async () => {});
  if (denied) return denied;
  const access = await ensureWidgetAccess(spaceId, widgetId, collectionId, "read");
  if (access.response) return access.response;
  const body = await c.req.json().catch(() => ({}));
  try {
    // Cross-collection reach (expand, backlinks, relation-path predicates) is
    // a read of the target collection — the widget needs read permission on
    // every collection the query touches, not just the one it names.
    const target = await deniedWidgetQueryCollection(spaceId, access.widget!.permissions, collectionId, body ?? {});
    if (target) {
        return c.json({
          error: `This HTML doc has no read access to Records in ${target}, which this query reaches`,
          code: "FORBIDDEN",
          missingPermission: `permissions.records.${target}.read`,
          suggestedPermissions: { records: { [target]: { read: true } } },
        }, 403);
    }
    // Each Record carries its revision, which the page's runtime sends back
    // with an update so it never writes over a change it hasn't seen.
    return c.json(await queryRecords(spaceId, collectionId, body ?? {}, { authorizeCollection: widgetRecordReadGuard(access.widget!.permissions), revisions: true }));
  } catch (err) {
    if (err instanceof WidgetRecordAccessError) return c.json({
      error: err.message, code: "FORBIDDEN",
      missingPermission: `permissions.records.${err.collectionId}.read`,
      suggestedPermissions: { records: { [err.collectionId]: { read: true } } },
    }, 403);
    if (err instanceof RecordQueryError) return c.json({ error: err.message, code: "VALIDATION_ERROR" }, 400);
    throw err;
  }
}

async function handleRecordCreate(c: Context, spaceId: string, widgetId: string, collectionId: string) {
  const denied = await requireScope("records:write")(c, async () => {});
  if (denied) return denied;
  const access = await ensureWidgetAccess(spaceId, widgetId, collectionId, "create");
  if (access.response) return access.response;
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ id: z.string().optional(), data: z.record(z.string(), z.unknown()), metadata: z.record(z.string(), z.unknown()).optional() }).safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const result = await createRecord(spaceId, collectionId, { ...parsed.data, createdBy: `widget:${widgetId}` });
  if (result.error || !result.data) return c.json({ error: result.error ?? "Write failed", code: "VALIDATION_ERROR" }, 400);
  if (!result.created) return c.json({ error: result.matchedBy ? `Record ${result.data.id} already has this ${result.matchedBy}` : `Record ${result.data.id} already exists; update it instead`, code: "CONFLICT", record: result.data }, 409);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId: result.data.id, data: result.data });
  return c.json({ record: result.data, recordId: result.data.id }, 201);
}

async function handleRecordPatch(c: Context, spaceId: string, widgetId: string, collectionId: string, recordId: string) {
  const denied = await requireScope("records:write")(c, async () => {});
  if (denied) return denied;
  const access = await ensureWidgetAccess(spaceId, widgetId, collectionId, "update");
  if (access.response) return access.response;
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({
    data: z.record(z.string(), z.unknown()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    /** The revision of the Record as the page last read it. */
    ifRevision: z.string().min(1).max(256).optional(),
  }).safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const result = await updateRecord(spaceId, collectionId, recordId, { ...parsed.data, updatedBy: `widget:${widgetId}` });
  if (result.stale) {
    // Someone changed a field this write sets since the page read it. Nothing
    // was written; the page gets the Record as it is now.
    const current = (await readRecord(spaceId, collectionId, recordId)).data;
    return c.json({ error: result.error, code: "RECORD_CHANGED", ...(current ? { record: { ...current, revision: recordRevision(current) } } : {}) }, 409);
  }
  if (result.error || !result.data) return c.json({ error: result.error ?? "Update failed", code: "VALIDATION_ERROR" }, 400);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId, data: result.data });
  return c.json({ record: { ...result.data, revision: recordRevision(result.data) } });
}

async function handleRecordDelete(c: Context, spaceId: string, widgetId: string, collectionId: string, recordId: string) {
  const denied = await requireScope("records:write")(c, async () => {});
  if (denied) return denied;
  const access = await ensureWidgetAccess(spaceId, widgetId, collectionId, "delete");
  if (access.response) return access.response;
  // A guest deletes nothing for good: it goes where the owner can restore it.
  if (isSpaceGuest()) {
    const archived = await setRecordArchive(spaceId, collectionId, recordId, { archivedBy: restWriteActor(c) });
    if (!archived.data) return c.json({ error: archived.error ?? "Record not found", code: "NOT_FOUND" }, 404);
    noteRecordMutated();
    wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId, data: archived.data });
    return c.json({ ok: true });
  }
  const result = await deleteRecord(spaceId, collectionId, recordId);
  if (result.error) return c.json({ error: result.error, code: "CONFLICT" }, 409);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_deleted", spaceId, collectionId, recordId });
  return c.json({ ok: true });
}

async function handleGetWidget(c: Context, spaceId: string, widgetId: string) {
  const { data, error } = await readWidget(spaceId, widgetId);
  if (error || !data) return c.json({ error: error ?? "Widget not found", code: "NOT_FOUND" }, 404);
  // Provenance rides along so clients can cache-bust the live iframe on
  // CONTENT changes: an external edit that touches only index.html never bumps
  // widget.yaml's updatedAt, but it does mint a new provenance contentHash.
  const provenance = await getWidgetProvenance(spaceId, widgetId);
  return c.json({ widget: data, provenance });
}

async function handlePutWidget(c: Context, spaceId: string, widgetId: string) {
  const denied = appOnlyOr403(c, "Editing an HTML doc");
  if (denied) return denied;
  const body = await c.req.json().catch(() => null);
  const parsed = PutWidgetSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const identity = c.get("identity") as TokenIdentity | undefined;
  const updatedBy = restWriteActor(c, parsed.data.updatedBy);
  // The read, the revision check, the write and its version are serialized
  // per HTML Doc, so a concurrent write can't land between the check and the
  // write, or leave a mixed snapshot. An overwrite keeps the prior version.
  let updated;
  try {
    updated = await withWidgetWriteLock(spaceId, widgetId, () =>
      updateHtmlDocumentLocked({
        spaceId,
        htmlId: widgetId,
        html: parsed.data.html,
        expectedRevision: parsed.data.expectedRevision,
        requireRevisionToReplace: true,
        name: parsed.data.name,
        description: parsed.data.description,
        metadata: parsed.data.metadata,
        permissions: normalizeWidgetPermissions(parsed.data.permissions),
        writer: { person: isPersonWriter(identity), identity, scopes: identity?.scopes ?? [], updatedBy },
        versionSource: "rest-api",
      })
    );
  } catch (error) {
    if (error instanceof HtmlPermissionError) {
      return c.json({ error: error.message, code: "FORBIDDEN", missingScope: error.missingScope }, 403);
    }
    if (error instanceof DocEditError && error.code === "revision_required") {
      return c.json({ error: HTML_REVISION_REQUIRED, code: "REVISION_REQUIRED" }, 428);
    }
    if (error instanceof DocEditError && error.code === "revision_conflict") {
      return c.json({ error: HTML_REVISION_CHANGED, code: "REVISION_CHANGED", revision: error.details.currentRevision }, 409);
    }
    if (error instanceof HtmlDocumentWriteError) {
      return error.kind === "not_found"
        ? c.json({ error: error.message, code: "NOT_FOUND" }, 404)
        : c.json({ error: error.issue?.message ?? error.message, code: error.issue?.code ?? "VALIDATION_ERROR", warnings: error.warnings }, 400);
    }
    throw error;
  }
  if (updated.changed) {
    invalidateSearchIndex({ spaceId, path: widgetId });
    wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: updated.widget });
  }
  return c.json({ widget: updated.widget, warnings: updated.warnings, revision: updated.revision });
}

async function handlePatchWidget(c: Context, spaceId: string, widgetId: string) {
  const denied = appOnlyOr403(c, "Editing an HTML doc");
  if (denied) return denied;
  const { data: existing, error } = await readWidget(spaceId, widgetId);
  if (error || !existing) return c.json({ error: error ?? "Widget not found", code: "NOT_FOUND" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = PatchWidgetSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const identity = c.get("identity") as TokenIdentity | undefined;
  // An answer about what a page can use, or a site it tried, comes on its
  // own, so none of a request's other changes is silently left out.
  const { access, triedSite, allowNetwork, name, description, metadata } = parsed.data;
  const accessParts = [access, triedSite, allowNetwork].filter((part) => part !== undefined).length;
  if (accessParts > 1 || (accessParts === 1 && (name !== undefined || description !== undefined || metadata !== undefined))) {
    return c.json({ error: "Send a page's access answer on its own, without other changes", code: "VALIDATION_ERROR" }, 400);
  }
  if (access || triedSite) return handlePageAccess(c, spaceId, widgetId, parsed.data, identity);
  if (allowNetwork !== undefined && !isPersonWriter(identity)) {
    return c.json({ error: "Only a person can allow an HTML doc network access", code: "FORBIDDEN" }, 403);
  }
  if (parsed.data.allowNetwork === false) {
    // Deny the older "any website" request, or switch it off.
    const outcome = await withWidgetWriteLock(spaceId, widgetId, async () => {
      const current = (await readWidget(spaceId, widgetId)).data;
      if (!current) return { error: "Widget not found" };
      const result = await updateWidgetMetadata(spaceId, widgetId, {
        pageAccess: {
          permissions: { ...current.permissions, network: false },
          requests: withoutNetworkAsk(current.requests),
          access: current.access,
        },
        updatedBy: restWriteActor(c, parsed.data.updatedBy),
      });
      result.release?.();
      return result.data ? { data: result.data } : { error: result.error ?? "Update failed" };
    });
    if (!outcome.data) return c.json({ error: outcome.error, code: "VALIDATION_ERROR" }, 400);
    wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: outcome.data });
    return c.json({ widget: outcome.data });
  }
  if (parsed.data.allowNetwork && !parsed.data.revision) {
    return c.json({ error: "Allowing network access needs the revision that was checked", code: "VALIDATION_ERROR" }, 400);
  }
  const outcome = await withWidgetWriteLock(spaceId, widgetId, async () => {
    const beforeContent = await captureWidgetVersionContent(spaceId, widgetId);
    let current: WidgetFile | null = null;
    if (parsed.data.allowNetwork) {
      // The person allowed the code they saw, not whatever an agent wrote since.
      const document = (await readWidgetDocument(spaceId, widgetId)).data;
      if (!document || (await htmlContentRevisionOf(spaceId, widgetId, document, { lockHeld: true })) !== parsed.data.revision) return { changed: true as const };
      // Someone may have answered it already, here or in another tab.
      if (!document.widget.requests?.network) return { changed: true as const };
      current = document.widget;
    }
    const result = await updateWidgetMetadata(spaceId, widgetId, {
      name: parsed.data.name,
      description: parsed.data.description,
      metadata: parsed.data.metadata,
      ...(current
        ? {
            pageAccess: {
              permissions: { ...current.permissions, network: true },
              requests: withoutNetworkAsk(current.requests),
              access: current.access,
            },
          }
        : {}),
      updatedBy: restWriteActor(c, parsed.data.updatedBy),
    });
    if (result.error || !result.data) return { error: result.error ?? "Update failed" };
    await recordWidgetVersion(spaceId, widgetId, beforeContent, { source: "rest-api", updatedBy: restWriteActor(c, parsed.data.updatedBy) });
    result.release?.();
    return { data: result.data };
  });
  if ("changed" in outcome) return c.json({ error: "The HTML doc changed since it was checked", code: "CONFLICT" }, 409);
  if (!outcome.data) return c.json({ error: outcome.error ?? "Update failed", code: "VALIDATION_ERROR" }, 400);
  invalidateSearchIndex({ spaceId, path: widgetId });
  wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: outcome.data });
  return c.json({ widget: outcome.data });
}

/**
 * A person's answer about a collection or a site, or a site the page's
 * frame was refused while someone had it open. An answer is a person's
 * alone; a refused site only adds a request, so whoever opened the page may
 * report it.
 */
async function handlePageAccess(
  c: Context,
  spaceId: string,
  widgetId: string,
  input: { access?: PageAccessAnswer; triedSite?: string; updatedBy?: string },
  identity: TokenIdentity | undefined,
) {
  if (input.access && !isPersonWriter(identity)) {
    return c.json({ error: "Only a person can answer what an HTML doc may use", code: "FORBIDDEN" }, 403);
  }
  const outcome = await withWidgetWriteLock(spaceId, widgetId, async () => {
    const current = (await readWidget(spaceId, widgetId)).data;
    if (!current) return { status: 404 as const, error: "Widget not found" };
    let next: Pick<WidgetFile, "permissions" | "requests" | "access">;
    if (input.access) {
      try {
        next = answerPageAccess(current, input.access, { name: identity?.principal.displayName?.trim() || "Owner" });
      } catch (error) {
        if (error instanceof PageAccessAnswerError) return { status: 409 as const, error: error.message };
        throw error;
      }
    } else {
      const site = siteOf(`https://${input.triedSite}`);
      const requests = site ? noteTriedSite(current, site) : null;
      if (!requests) return { status: 200 as const, data: current, changed: false };
      next = { permissions: current.permissions, requests, access: current.access };
    }
    const result = await updateWidgetMetadata(spaceId, widgetId, {
      pageAccess: next,
      updatedBy: input.access ? restWriteActor(c, input.updatedBy) : (current.updatedBy ?? "user"),
    });
    result.release?.();
    return result.data ? { status: 200 as const, data: result.data, changed: true } : { status: 400 as const, error: result.error ?? "Update failed" };
  });
  if (!("data" in outcome) || !outcome.data) return c.json({ error: outcome.error, code: outcome.status === 404 ? "NOT_FOUND" : outcome.status === 409 ? "ACCESS_CHANGED" : "VALIDATION_ERROR" }, outcome.status);
  if (outcome.changed) wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: outcome.data });
  return c.json({ widget: outcome.data });
}

async function handleArchive(c: Context, spaceId: string, widgetId: string) {
  const body = await c.req.json().catch(() => ({}));
  const parsed = ArchiveWidgetSchema.safeParse(body ?? {});
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const result = await setWidgetArchived(spaceId, widgetId, true, restWriteActor(c, parsed.data.archivedBy), parsed.data.reason);
  if (result.error || !result.data) return c.json({ error: result.error ?? "Widget not found", code: "NOT_FOUND" }, 404);
  invalidateSearchIndex({ spaceId, path: widgetId });
  wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: result.data });
  return c.json({ ok: true, widget: result.data });
}

async function handleRestore(c: Context, spaceId: string, widgetId: string) {
  const result = await setWidgetArchived(spaceId, widgetId, false, restWriteActor(c));
  if (result.error || !result.data) return c.json({ error: result.error ?? "Widget not found", code: "NOT_FOUND" }, 404);
  invalidateSearchIndex({ spaceId, path: widgetId });
  wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: result.data });
  return c.json({ ok: true, widget: result.data });
}

async function handleDeleteWidget(c: Context, spaceId: string, widgetId: string) {
  const result = await deleteHtmlDocument(spaceId, widgetId);
  if (!result.ok) {
    const status = result.kind === "not-found" ? 404 : 409;
    const code = result.kind === "not-found" ? "NOT_FOUND" : "CONFLICT";
    return c.json({ error: result.error, code }, status);
  }
  return c.json({ ok: true });
}

async function handleMoveWidget(c: Context, spaceId: string, widgetId: string) {
  const denied = appOnlyOr403(c, "Moving an HTML doc");
  if (denied) return denied;
  const body = await c.req.json().catch(() => null);
  const parsed = MoveWidgetSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  }
  // Refused as typed: slugifying would drop the dot.
  if (pathIsHidden(parsed.data.newPath)) {
    return c.json({ error: HIDDEN_NAME_MESSAGE, code: "HIDDEN_NAME" }, 400);
  }
  const storageV2 = await usesHtmlDocumentStorageV2();
  const newPath = storageV2
    ? parsed.data.newPath
    : slugifyDocPath(parsed.data.newPath);
  if (
    !newPath ||
    (storageV2
      ? !isHtmlDocumentPath(newPath)
      : !WidgetIdSchema.safeParse(newPath).success)
  ) {
    return c.json({ error: "New HTML doc path is invalid", code: "VALIDATION_ERROR" }, 400);
  }
  const result = await moveHtmlDocument(spaceId, widgetId, newPath, {
    scopes: c.get("identity")?.scopes ?? [],
  });
  if (!result.ok) {
    const status =
      result.kind === "not-found" ? 404 : result.kind === "forbidden" ? 403 : 409;
    const code =
      result.kind === "not-found"
        ? "NOT_FOUND"
        : result.kind === "forbidden"
          ? "FORBIDDEN"
          : "CONFLICT";
    return c.json({ error: result.error, code }, status);
  }
  return c.json({
    ok: true,
    from: result.from,
    to: result.to,
    documentId: result.documentId,
  });
}

// ---- Version history -----------------------------------------------------------

async function handleListVersions(c: Context, spaceId: string, widgetId: string) {
  // Version discovery must survive a corrupt widget.yaml (the recovery entry
  // point — callers need the ids to restore): gate on the directory, not the
  // parseable metadata. A fully deleted widget (directory gone) 404s.
  const { data: widget } = await readWidget(spaceId, widgetId);
  if (!widget && !(await widgetArtifactsExist(spaceId, widgetId))) {
    return c.json({ error: "Widget not found", code: "NOT_FOUND" }, 404);
  }
  const all = c.req.query("all") === "true";
  const versions = await listWidgetVersions(spaceId, widgetId, { checkpointsOnly: !all });
  // Older versions removed at the storage limit, when any were.
  const pruned = await prunedDocumentHistoryV2(spaceId, widgetId, "html");
  return c.json({ versions, ...(pruned ? { pruned } : {}) });
}

async function handleGetVersion(c: Context, spaceId: string, widgetId: string, versionId: string) {
  // History is deliberately left on disk after deletion (doc parity), but the
  // REST surface must not keep serving a deleted widget's snapshots. A corrupt
  // widget.yaml is exactly the recovery scenario the version UI exists for — and
  // the UI reads a snapshot before offering Restore — so gate on the widget
  // DIRECTORY, not parseable metadata, matching list/restore. Directory gone
  // (fully deleted) still 404s.
  const { data: widget } = await readWidget(spaceId, widgetId);
  if (!widget && !(await widgetArtifactsExist(spaceId, widgetId))) {
    return c.json({ error: "Widget not found", code: "NOT_FOUND" }, 404);
  }
  const snapshot = await getWidgetVersion(spaceId, widgetId, versionId);
  if (!snapshot) return c.json({ error: "Version not found", code: "NOT_FOUND" }, 404);
  return c.json({ version: snapshot });
}

// Rendered snapshot for the compare pane: theme-applied like the live /content
// endpoint but WITHOUT the runtime bridge — historical code must not make live
// records/state calls, so worktable.* is simply absent and the snapshot renders
// as a static view under the no-network CSP.
async function handleGetVersionContent(c: Context, spaceId: string, widgetId: string, versionId: string): Promise<Deferrable> {
  // Same corrupt-metadata tolerance as handleGetVersion: the compare pane must
  // render historical snapshots even when the live widget.yaml no longer parses.
  const { data: widget } = await readWidget(spaceId, widgetId);
  if (!widget && !(await widgetArtifactsExist(spaceId, widgetId))) {
    return c.json({ error: "Widget not found", code: "NOT_FOUND" }, 404);
  }
  const snapshot = await getWidgetVersion(spaceId, widgetId, versionId);
  if (!snapshot) return c.json({ error: "Version not found", code: "NOT_FOUND" }, 404);
  const themedHtml = injectWidgetHostStyles(applyWidgetTheme(snapshot.after.content.html, c.req.query("theme")));
  // Snapshots are truly static: script-src 'none' (not just connect-src) —
  // historical authored JS could otherwise exfiltrate snapshot-embedded data
  // by NAVIGATING the frame to an external URL, which no connect-src blocks.
  // The client compare iframe also omits allow-scripts as defense in depth.
  const snapshotCsp = buildWidgetCsp(false, new URL(c.req.url).origin)
    .replace(/script-src [^;]+/, "script-src 'none'")
    .replace(/connect-src [^;]+/, "connect-src 'none'");
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": snapshotCsp,
    "X-Content-Type-Options": "nosniff",
  };
  if (widget?.spaceImages !== true || !mayShowSpaceImages(c)) return new Response(themedHtml, { headers });
  // An old version shows the images now at the paths it names.
  return async () =>
    new Response((await inlineHtmlSpaceImages(spaceId, widgetId, themedHtml)).html, { headers });
}

/** A restored version's reading, with the edits and sites the page has now. */
function restoredPermissions(version: WidgetFile["permissions"], now: WidgetFile["permissions"]): WidgetFile["permissions"] {
  // A collection without its own entry follows "*", so each side is read
  // the way the page uses it, and every collection either names gets an entry.
  const effective = (permissions: WidgetFile["permissions"], id: string) => permissions.records[id] ?? permissions.records["*"];
  const records: WidgetFile["permissions"]["records"] = {};
  for (const id of new Set([...Object.keys(version.records), ...Object.keys(now.records)])) {
    const grant: WidgetFile["permissions"]["records"][string] = {};
    const read = effective(version, id)?.read;
    if (read !== undefined || id === "*") grant.read = read === true;
    for (const action of editActionsOf(effective(now, id))) grant[action] = true;
    records[id] = grant;
  }
  return { ...version, records, network: now.network, ...(now.sites ? { sites: now.sites } : { sites: undefined }) };
}

async function handleRestoreVersion(c: Context, spaceId: string, widgetId: string, versionId: string) {
  const denied = appOnlyOr403(c, "Restoring a version");
  if (denied) return denied;
  const parsed = RestoreWidgetVersionSchema.safeParse((await c.req.json().catch(() => null)) ?? {});
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const { expectedRevision } = parsed.data;
  // Serialize capture→write→record per widget id (a concurrent edit during a
  // restore must not interleave). Restore is a recovery path — the current
  // widget.yaml may be corrupt — so use the overwrite-safe capture to snapshot
  // the existing index.html as `before`, honoring restore's save-current-first
  // promise.
  // Held so pruning at the storage limit leaves the version be meanwhile.
  const outcome = await withVersionHeld(versionId, () => withWidgetWriteLock(spaceId, widgetId, async () => {
    const { data: existing, error } = await readWidget(spaceId, widgetId);
    // A corrupt widget.yaml (external edit gone wrong) is exactly the state
    // restore exists to recover from: proceed when the widget DIRECTORY still
    // exists even if its metadata no longer parses. A fully deleted widget
    // (directory gone) still 404s.
    if (!existing && !(await widgetArtifactsExist(spaceId, widgetId))) {
      return { kind: "not-found" as const, error: error ?? "Widget not found" };
    }
    const snapshot = await getWidgetVersion(spaceId, widgetId, versionId);
    if (!snapshot) {
      return { kind: "not-found" as const, error: "Version not found" };
    }
    const restored = snapshot.after.content;
    const granted = grantedPermissions(c, restored.widget.permissions);
    if (granted instanceof Response) return { kind: "denied" as const, response: granted };
    // A restore replaces the page, so it names the revision it is based on,
    // as a replace does. Corrupt metadata still has a page to check, by its
    // exact bytes as the source's ETag; with no page there is nothing to replace.
    const page = existing
      ? (await readWidgetDocument(spaceId, widgetId)).data?.sourceBytes
      : await Promise.resolve()
          .then(() => Bun.file(getWidgetContentPath(spaceId, widgetId)).bytes())
          .catch(() => undefined);
    if (page) {
      const currentRevision = htmlSourceRevision(page);
      if (expectedRevision === undefined) return { kind: "revision-required" as const };
      if (expectedRevision !== currentRevision) return { kind: "revision-changed" as const, revision: currentRevision };
    }
    // Restore bypasses validateWidgetHtml's blocking gate on purpose: the
    // content was valid when persisted, and tightened rules must never lock
    // the user out of reverting. Archive state and creation provenance stay as
    // they are. Corrupt metadata falls back to the snapshot identity fields.
    const base: WidgetFile = existing ?? {
      version: 1,
      kind: "worktable.widget",
      id: widgetId,
      name: restored.widget.name,
      createdAt: snapshot.createdAt,
      updatedAt: snapshot.createdAt,
      createdBy: restWriteActor(c),
      permissions: restored.widget.permissions,
      metadata: restored.widget.metadata,
      runtime: restored.widget.runtime,
    };
    const existingWithoutDescription = { ...base };
    delete existingWithoutDescription.description;
    // Reading follows the version, so its code reads what it used to. What
    // the page edits and the sites it reaches stay as people answered: a
    // restore never widens them, and keeps the page's requests and answers.
    if (granted && !existing) delete existingWithoutDescription.requests;
    // The restorer's authority, as any writer's, decides Space images.
    delete existingWithoutDescription.spaceImages;
    const permissions = existing
      ? restoredPermissions(granted?.permissions ?? restored.widget.permissions, existing.permissions)
      : (granted?.permissions ?? restored.widget.permissions);
    // The edits a restore keeps come from the page as it is now, so the
    // restorer must hold them too, as any writer of the page must.
    const kept = assertRestorerHolds(c, permissions);
    if (kept) return { kind: "denied" as const, response: kept };
    const widget = {
      ...existingWithoutDescription,
      name: restored.widget.name,
      ...(restored.widget.description !== undefined ? { description: restored.widget.description } : {}),
      permissions,
      ...(!existing && granted?.requests ? { requests: granted.requests } : {}),
      ...(granted?.spaceImages ? { spaceImages: true as const } : {}),
      metadata: restored.widget.metadata,
      runtime: restored.widget.runtime,
      updatedAt: new Date().toISOString(),
      updatedBy: restWriteActor(c),
    };
    const beforeContent = await captureWidgetContentForOverwrite(spaceId, widgetId);
    // Recorded below as a checkpoint, so the version it replaces stays.
    const result = await writeWidget(spaceId, widget, restored.html, { checkpoint: true });
    if (result.error || !result.data) {
      return { kind: "invalid" as const, error: result.error ?? "Restore failed" };
    }
    // The watcher echo of this write dedups against the provenance hash recorded
    // here, so no external "filesystem" version is minted for the restore.
    const provenance = await recordWidgetVersion(spaceId, widgetId, beforeContent, {
      source: "version-restore",
      updatedBy: restWriteActor(c),
      checkpoint: true,
      checkpointLabel: "Restored Version",
    });
    result.release?.();
    return { kind: "ok" as const, data: result.data, provenance };
  }));
  if (outcome.kind === "not-found") {
    return c.json({ error: outcome.error, code: "NOT_FOUND" }, 404);
  }
  if (outcome.kind === "denied") return outcome.response;
  if (outcome.kind === "revision-required") {
    return c.json({ error: HTML_RESTORE_REVISION_REQUIRED, code: "REVISION_REQUIRED" }, 428);
  }
  if (outcome.kind === "revision-changed") {
    return c.json({ error: HTML_RESTORE_REVISION_CHANGED, code: "REVISION_CHANGED", revision: outcome.revision }, 409);
  }
  if (outcome.kind === "invalid") {
    return c.json({ error: outcome.error, code: "VALIDATION_ERROR" }, 400);
  }
  invalidateSearchIndex({ spaceId, path: widgetId });
  wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: outcome.data });
  return c.json({ ok: true, widget: outcome.data, provenance: outcome.provenance });
}

async function handleCreateCheckpoint(c: Context, spaceId: string, widgetId: string) {
  const ownerDenied = await requireHumanWorkspaceOwner()(c, async () => {});
  if (ownerDenied) return ownerDenied;
  // A manual checkpoint stamps sourceCategory "human". Without this gate, a
  // sandboxed (or new-tab served) widget could POST its own /versions/checkpoint
  // and attribute its own content to the person.
  const denied = appOnlyOr403(c, "Saving a checkpoint");
  if (denied) return denied;
  const { data: widget, error } = await readWidget(spaceId, widgetId);
  if (error || !widget) return c.json({ error: error ?? "Widget not found", code: "NOT_FOUND" }, 404);
  const body = await c.req.json().catch(() => ({}));
  const parsed = z.object({ label: z.string().optional() }).safeParse(body ?? {});
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  // Serialize capture→record under the per-widget lock: without it, a concurrent
  // agent/REST write can land between the capture and recordWidgetVersion's
  // internal after-capture and get stamped as this human checkpoint.
  // A saved version is kept for good: it needs room for its whole content.
  const result = await withAdmittedRoom((admit) => withWidgetWriteLock(spaceId, widgetId, async () => {
    const current = await captureWidgetVersionContent(spaceId, widgetId);
    if (!current) return { ok: false as const };
    // A saved version is history: it adds nothing to people's files.
    admit(current.authoredSource?.htmlBytes.byteLength ?? Buffer.byteLength(current.html), { files: 0 });
    const provenance = await recordWidgetVersion(spaceId, widgetId, current, {
      source: "rest-api",
      updatedBy: restWriteActor(c),
    }, {
      force: true,
      operation: "checkpoint",
      checkpoint: {
        meaningful: true,
        kind: "manual",
        label: parsed.data.label,
        sourceCategory: "human",
      },
    });
    return { ok: true as const, provenance };
  }));
  if (!result.ok) return c.json({ error: "Widget content not found", code: "NOT_FOUND" }, 404);
  // A manual checkpoint changes the latest version id; broadcast so other
  // clients read fresh state.
  wsManager.broadcast(spaceId, { type: "widget_update", spaceId, widgetId, data: widget });
  return c.json({ ok: true, provenance: result.provenance });
}

// Version attribution is human-defaultable on REST writes, so a widget must not
// be able to reach those routes. A widget renders in an opaque-origin sandbox,
// so ANY fetch it makes to the app origin is cross-origin: the POST carries
// `Origin: null` (and `Sec-Fetch-Site: cross-site`, a Forbidden header widget JS
// cannot forge). CORS blocks the widget from READING the response, but the side
// effect would still fire. Gate those routes to genuine same-origin calls from
// the Worktable app. Non-browser callers (tests, CLI, tooling) send neither
// header and are unaffected; this holds in local no-auth mode too, where the
// WS/CORS origin gate does not run.
export function isSameOriginAppRequest(c: Context): boolean {
  const secFetchSite = c.req.header("sec-fetch-site");
  if (secFetchSite) {
    // Forbidden header, unforgeable by page JS: it states the initiator's
    // relationship to this origin. Only the app's own page is "same-origin"
    // ("none" is a top-level user navigation). A sandboxed widget frame — or any
    // cross-origin site — is "cross-site"/"same-site" and rejected.
    return secFetchSite === "same-origin" || secFetchSite === "none";
  }
  // No Sec-Fetch-Site (older browsers / non-browser tooling): fall back to Origin.
  const origin = c.req.header("origin");
  if (origin === undefined) return true; // non-browser caller (tests, CLI, MCP)
  if (origin === "null") return false; // opaque-origin (sandboxed widget) frame
  try {
    // Compare the FULL origin (scheme + host + port), not just host: a cross-scheme
    // page (http://app ↔ https://app) is cross-origin and must not pass the gate.
    return new URL(origin).origin === new URL(c.req.url).origin;
  } catch {
    return false;
  }
}

// Every route that records a widget VERSION with human-defaultable attribution
// (source "rest-api", updatedBy defaulting to "user") must be unreachable from a
// sandboxed OR new-tab-served widget, or agent-authored HTML could attribute its
// own content to the person. Guards create, PUT, PATCH, restore, and checkpoint. Returns a 403 Response to short-circuit, or null to
// proceed. Non-browser callers (tests, CLI, MCP) send neither header and pass.
function appOnlyOr403(c: Context, action: string): Response | null {
  if (isSameOriginAppRequest(c)) return null;
  return c.json({ error: `${action} can only be done from the Worktable app, not from widget content`, code: "FORBIDDEN" }, 403);
}

// ---- Method dispatchers --------------------------------------------------------

widgetsRouter.get("/*", async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const target = parseWidgetTarget(c);
  if (!target) return widgetNotFound(c);
  const { widgetId, rest } = target;
  let finish: (() => Promise<Response>) | null = null;
  const deferred = (result: Deferrable): Response => {
    if (result instanceof Response) return result;
    finish = result;
    return new Response(null);
  };
  const response = await atCanonicalHtmlPath(c, spaceId, widgetId, async () => {
    if (rest.length === 0) return handleGetWidget(c, spaceId, widgetId);
    if (rest.length === 1 && rest[0] === "content") return deferred(await handleGetContent(c, spaceId, widgetId));
    if (rest.length === 1 && rest[0] === "state") return handleGetState(c, spaceId, widgetId);
    if (rest.length === 1 && rest[0] === "versions") return handleListVersions(c, spaceId, widgetId);
    if (rest.length === 2 && rest[0] === "versions" && rest[1]) return handleGetVersion(c, spaceId, widgetId, rest[1]);
    if (rest.length === 3 && rest[0] === "versions" && rest[1] && rest[2] === "content") return deferred(await handleGetVersionContent(c, spaceId, widgetId, rest[1]));
    return widgetNotFound(c);
  }, rest.length === 1 && rest[0] === "content");
  // Outside the Space's lock: images are read and frames compressed here.
  const finishing = finish as (() => Promise<Response>) | null;
  return finishing ? finishing() : response;
});

widgetsRouter.put("/*", async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const target = parseWidgetTarget(c);
  if (!target) return widgetNotFound(c);
  const { widgetId, rest } = target;
  return atCanonicalHtmlPath(
    c,
    spaceId,
    widgetId,
    async () => {
      if (rest.length === 0) return handlePutWidget(c, spaceId, widgetId);
      if (rest.length === 1 && rest[0] === "state") return handlePutState(c, spaceId, widgetId);
      return widgetNotFound(c);
    },
    false,
    true
  );
});

widgetsRouter.post("/*", async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const moveTarget = parseWidgetMoveTarget(c);
  if (moveTarget) return handleMoveWidget(c, spaceId, moveTarget.widgetId);
  const target = parseWidgetTarget(c);
  if (!target) return widgetNotFound(c);
  const { widgetId, rest } = target;
  if (rest.length === 1 && rest[0] === "move") {
    return handleMoveWidget(c, spaceId, widgetId);
  }
  const commonLifecycleMutation =
    rest.length === 1 &&
    (rest[0] === "archive" || rest[0] === "restore");
  return atCanonicalHtmlPath(
    c,
    spaceId,
    widgetId,
    async () => {
      if (rest.length === 1 && rest[0] === "archive") return handleArchive(c, spaceId, widgetId);
      if (rest.length === 1 && rest[0] === "restore") return handleRestore(c, spaceId, widgetId);
      if (rest.length === 2 && rest[0] === "versions" && rest[1] === "checkpoint") return handleCreateCheckpoint(c, spaceId, widgetId);
      if (rest.length === 3 && rest[0] === "versions" && rest[1] && rest[2] === "restore") return handleRestoreVersion(c, spaceId, widgetId, rest[1]);
      if (rest.length === 2 && rest[0] === "records" && rest[1]) return handleRecordCreate(c, spaceId, widgetId, rest[1]);
      if (rest.length === 3 && rest[0] === "records" && rest[1] && rest[2] === "query") return handleRecordsQuery(c, spaceId, widgetId, rest[1]);
      return widgetNotFound(c);
    },
    false,
    !commonLifecycleMutation,
    commonLifecycleMutation
  );
});

widgetsRouter.patch("/*", async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const target = parseWidgetTarget(c);
  if (!target) return widgetNotFound(c);
  const { widgetId, rest } = target;
  return atCanonicalHtmlPath(
    c,
    spaceId,
    widgetId,
    async () => {
      if (rest.length === 0) return handlePatchWidget(c, spaceId, widgetId);
      if (rest.length === 3 && rest[0] === "records" && rest[1] && rest[2]) return handleRecordPatch(c, spaceId, widgetId, rest[1], rest[2]);
      return widgetNotFound(c);
    },
    false,
    true
  );
});

widgetsRouter.delete("/*", async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const target = parseWidgetTarget(c);
  if (!target) return widgetNotFound(c);
  const { widgetId, rest } = target;
  if (rest.length === 0) return handleDeleteWidget(c, spaceId, widgetId);
  return atCanonicalHtmlPath(c, spaceId, widgetId, async () => {
    if (rest.length === 3 && rest[0] === "records" && rest[1] && rest[2]) return handleRecordDelete(c, spaceId, widgetId, rest[1], rest[2]);
    return widgetNotFound(c);
  });
});
