import { skillsOfDoc } from "../skill-libraries.ts"
import { teamsEnabled } from "../team-database.ts";
import { commentReplier } from "../comment-recipients.ts"
import { passageAuthor } from "../passage-author.ts"
import { assertSpaceAccess, canAccessSpace } from "../team-policy.ts"
import { itemPicture, ItemPictureError } from "../item-pictures.ts"
import { reservedAnnotationInput } from "../annotation-origin.ts"
import { visitorCommentPageSummary, visitorCommentReader } from "../visitor-comment-access.ts"
import { documentSourceDisposition } from "../content-disposition.ts"
import { Hono, type Context } from "hono"
import { z } from "zod"
import {
  DOCUMENT_ARCHIVE_REASON_MAX_LENGTH,
  DocumentAnnotationSelectorSchema,
  DocumentIdSchema,
  MediaVersionSchema,
  filePolicy,
  DocumentContentRevisionSchema,
  DocumentFormatClaimSchema,
  DocumentLifetimeSchema,
  type DocumentListItem,
  type WithContentRevision,
} from "@worktable/types"
import { documentContentRevisions } from "../document-content-revision.ts"
import {
  documentWriteAttribution,
  canManageUserSettings,
  isHumanWorkspaceOwner,
  requireScope,
} from "../auth.ts"
import { setDocumentFolderArchived } from "../document-folder-archive.ts"
import { deleteDocumentFolder } from "../document-folder-delete.ts"
import { moveDocumentFolder } from "../document-folder-move.ts"
import {
  DocumentSourceReadError,
  resolveCurrentFile,
  readDocumentAnnotations,
  readDocumentContent,
  readDocumentPage,
  readDocumentVersions,
  readRawDocumentSource,
} from "../document-page-service.ts"
import {
  analyzeDocumentPath,
  DOC_NAME_MESSAGE,
  HIDDEN_NAME_MESSAGE,
  newPathRefusal,
  pathRefusal,
} from "../document-path.ts"
import { BUILTIN_DOCUMENT_FORMATS, pathIsHidden } from "../document-format-registry.ts"
import { DocumentSpaceNotFoundError, listDocuments, readDocumentIdentities, resolveDocumentNavigation, useResolvedDocumentHandle } from "../document-query.ts"
import { onEmbeddedFilesChanged, peekEmbeddedFiles } from "../link-graph.ts"
import {
  applyLifetimeOnCreate,
  ArchiveOnSchema,
  DocumentLifetimeError,
  lifetimeCreateError,
  setDocumentFolderLifetime,
  setDocumentLifetime,
} from "../document-lifetime.ts"
import { getDocumentSharingConfig } from "../linked-sharing.ts"
import { pageShareAccess } from "../share-policy.ts"
import { readSpace, slugifyDocPath } from "../store.ts"
import { hasScope } from "../token-store.ts"
import {
  checkpointRegisteredDocument,
  createRegisteredDocument,
  deleteRegisteredDocument,
  DocumentWriteError,
  moveRegisteredDocument,
  openFileAsHtmlDoc,
  readRegisteredDocumentSource,
  replaceRegisteredDocument,
  restoreRegisteredDocumentVersion,
  setRegisteredDocumentArchived,
} from "../document-write-service.ts"
import { moveRegisteredDocumentToSpace } from "../document-space-move.ts"
import { locateDepartedDocument, readableForwardAfterMiss } from "../doc-departures.ts"
import {
  createDocumentAnnotationForPath,
  DocumentAnnotationError,
  replyDocumentAnnotation,
  resolveDocumentAnnotation,
  updateDocumentAnnotation,
} from "../document-annotation-service.ts"
import { wsManager } from "../ws.ts"
import { filesEnabled, largeFileUploadsEnabled } from "../files-enabled.ts"
import { receiveFilePart } from "../large-file-upload.ts"
import { serveFile, servedCurrentFile } from "../file-response.ts"
import { FileRevisionError, settlePlaybackRevision } from "../file-revision.ts"
import { denyPlayback, playbackConflict, servePlayback } from "../media-playback.ts"
import { currentMediaVersion, mediaVersionAsOf, openMediaVersion } from "../media-versions.ts"
import { isSameOriginAppRequest } from "./widgets.ts"
import {
  FILE_UPLOAD_MAX_BYTES,
  FILE_UPLOAD_TOO_LARGE,
  FileReplaceRefused,
  namesAFile,
  withStagedUpload,
  writeUploadedFile,
  type FileUploadMode,
} from "../file-uploads.ts"
import { isPersonWriter } from "../html-permission-authority.ts"
import { usesAtOrBelow } from "../document-uses.ts"
import {
  keepEarlierImagesAfterRestore,
  fileAsOf,
} from "../file-history.ts"

/** Format-neutral document collection for common browser surfaces. */
export const documentsRouter = new Hono()

const ResolveDocumentSchema = z.strictObject({
  path: z.string().min(1).max(4096),
})

const AnnotationPageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).default(0),
})

const EncodedSourceSchema = z.object({
  source: z.string(),
  encoding: z.enum(["utf8", "base64"]).default("utf8"),
})

const LifetimeFieldsSchema = z.object({
  lifetime: DocumentLifetimeSchema,
  archiveOn: ArchiveOnSchema.optional(),
})

const CreateDocumentSchema = EncodedSourceSchema.extend({
  path: z.string().min(1).max(4096),
  format: DocumentFormatClaimSchema,
  reason: z.string().max(2048).optional(),
  /** Omitted lifetimes are durable; agents choose explicitly over MCP. */
  lifetime: DocumentLifetimeSchema.optional(),
  archiveOn: ArchiveOnSchema.optional(),
})

const DocumentLifetimeRequestSchema = LifetimeFieldsSchema.extend({
  path: z.string().min(1).max(4096),
})

function lifetimeErrorResponse(c: Context, error: DocumentLifetimeError) {
  const status =
    error.reason === "not-found"
      ? 404
      : error.reason === "invalid-date"
        ? 400
        : 409
  return c.json({ error: error.message, code: error.reason.toUpperCase() }, status)
}

const ReplaceDocumentSchema = EncodedSourceSchema.extend({
  path: z.string().min(1).max(4096),
  expectedRevision: z.string().min(1).max(256),
  reason: z.string().max(2048).optional(),
})

const CheckpointDocumentSchema = z.object({
  path: z.string().min(1).max(4096),
  expectedRevision: z.string().min(1).max(256),
  label: z.string().min(1).max(256).optional(),
  reason: z.string().max(2048).optional(),
})

const RestoreDocumentVersionSchema = z.object({
  path: z.string().min(1).max(4096),
  versionId: z.string().min(1).max(256),
  store: z.enum(["v2", "legacy-v1"]).optional(),
  expectedRevision: z.string().min(1).max(256),
  reason: z.string().max(2048).optional(),
})

const OpenAsHtmlDocSchema = z.object({
  path: z.string().min(1).max(4096),
})

const MoveDocumentSchema = z
  .object({
    path: z.string().min(1).max(4096),
    to: z.string().min(1).max(4096).optional(),
    /** Move it to this Space; `to` defaults to the same path there. */
    toSpaceId: z.string().min(1).max(128).optional(),
  })
  .refine((body) => body.to !== undefined || body.toSpaceId !== undefined, {
    message: "Name where to move it: to, toSpaceId or both",
  })

const ArchiveDocumentSchema = z.object({
  path: z.string().min(1).max(4096),
  reason: z.string().max(DOCUMENT_ARCHIVE_REASON_MAX_LENGTH).optional(),
})

const ExactDocumentSchema = z.object({
  path: z.string().min(1).max(4096),
})

const CreateDocumentAnnotationSchema = z.object({
  path: z.string().min(1).max(4096),
  selector: DocumentAnnotationSelectorSchema.optional(),
  category: z.enum(["comment", "instruction"]),
  body: z.string().min(1),
  title: z.string().optional(),
  labels: z.array(z.string()).optional(),
  idempotencyKey: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

const UpdateDocumentAnnotationSchema = z.object({
  title: z.string().optional(),
  body: z.string().optional(),
  status: z.enum(["open", "resolved"]).optional(),
  labels: z.array(z.string()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

const ReplyDocumentAnnotationSchema = z.object({
  body: z.string().min(1),
  idempotencyKey: z.string().optional(),
})

const ResolveDocumentAnnotationSchema = z.object({
  reason: z.string().optional(),
})

function decodeSource(source: string, encoding: "utf8" | "base64"): Uint8Array {
  if (encoding === "utf8") return new TextEncoder().encode(source)
  const normalized = source.replace(/=+$/u, "")
  const bytes = Buffer.from(source, "base64")
  if (bytes.toString("base64").replace(/=+$/u, "") !== normalized) {
    throw new DocumentWriteError(
      "invalid",
      "Document source is not valid base64"
    )
  }
  return bytes
}

function documentWriteStatus(error: DocumentWriteError): 400 | 403 | 404 | 409 {
  if (error.reason === "not-found") return 404
  if (error.reason === "forbidden") return 403
  if (error.reason === "invalid") return 400
  return 409
}

function broadcastAnnotation(
  spaceId: string,
  annotationId: string,
  event: "created" | "updated" | "replied" | "resolved",
  annotation: unknown
): void {
  wsManager.broadcast(spaceId, {
    type: "annotation_update",
    spaceId,
    data: { annotationId, annotation, event },
  })
}

function documentAnnotationStatus(error: DocumentAnnotationError): 400 | 404 | 409 {
  if (error.reason === "invalid") return 400
  return error.reason === "not-found" ? 404 : 409
}

function exactDocumentPath(value: unknown): string | null {
  const parsed = ResolveDocumentSchema.safeParse({ path: value })
  if (!parsed.success || !analyzeDocumentPath(parsed.data.path).safe) {
    return null
  }
  return parsed.data.path
}

// Selecting a Doc to link gives even a file discovered on disk a lasting
// identity. Resolve that identity only when the reader follows the link.
documentsRouter.post("/reference", requireScope("documents:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? ""
  assertSpaceAccess(spaceId, "read", c.get("identity"))
  const path = exactDocumentPath(c.req.query("path"))
  if (!path) return c.json({ error: "Invalid path." }, 400)
  const result = await useResolvedDocumentHandle(
    { spaceId, path, materializeIdentity: true, identityAccess: "read" },
    ({ documentId }) => ({ documentId })
  )
  return "documentId" in result ? c.json(result) : c.json({ error: "Doc unavailable." }, 404)
})

documentsRouter.get("/reference", requireScope("documents:read"), async (c) => {
  let spaceId = c.req.param("spaceId") ?? ""
  const reader = c.get("identity")
  assertSpaceAccess(spaceId, "read", reader)
  const id = DocumentIdSchema.safeParse(c.req.query("id"))
  const unavailable = () => c.json({ error: "Doc unavailable." }, 404)
  if (!id.success) return unavailable()
  try {
    let { identities } = await readDocumentIdentities(spaceId)
    if (identities.spaceArchived) return unavailable()
    // Follow a recorded move by identity only. A replacement at the old path
    // must never become the target, and a private destination stays private.
    if (!identities.current.has(id.data) && !identities.archived.has(id.data)) {
      const moved = await locateDepartedDocument(spaceId, id.data)
      if (!moved || !canAccessSpace(moved.spaceId, "read", reader)) return unavailable()
      spaceId = moved.spaceId
      identities = (await readDocumentIdentities(spaceId)).identities
    }
    const doc = identities.current.get(id.data)
    if (!doc || identities.spaceArchived) return unavailable()
    if (c.req.query("format") === "json") return c.json({ spaceId, path: doc.path })
    const path = doc.path.split("/").map(encodeURIComponent).join("/")
    return c.redirect(`../../../../spaces/${encodeURIComponent(spaceId)}/documents/${path}`)
  } catch (error) {
    if (error instanceof DocumentSpaceNotFoundError) return unavailable()
    throw error
  }
})

documentsRouter.get("/resolve", requireScope("documents:read"), async (c) => {
  const parsed = ResolveDocumentSchema.safeParse(c.req.query())
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  if (!analyzeDocumentPath(parsed.data.path).safe) {
    return c.json(
      { error: "Enter a valid document path.", code: "VALIDATION_ERROR" },
      400
    )
  }
  const spaceId = c.req.param("spaceId") ?? ""
  const { data: space, error } = await readSpace(spaceId)
  if (error || !space) {
    return c.json({ error: error ?? "Not found", code: "NOT_FOUND" }, 404)
  }
  const result = await resolveDocumentNavigation({
    spaceId,
    path: parsed.data.path,
    includeArchived: true,
  })
  if (result.kind === "target") {
    return c.json({ target: result.target })
  }
  if (result.kind === "not-found") {
    return c.json({ error: "Document not found.", code: "NOT_FOUND" }, 404)
  }
  if (result.kind === "conflict") {
    return c.json(
      {
        error: "This document path has a conflict and cannot be opened.",
        code: "CONFLICT",
      },
      409
    )
  }
  return c.json(
    { error: "This document path cannot be resolved.", code: "CONFLICT" },
    409
  )
})

/**
 * Whether a document page offers Share, and whether its reader may make a
 * link now. Only people share: solo the owner; in Teams, as the owner policy
 * decides.
 */
function pageSharing(
  c: Context,
  spaceId: string
): { canCreate: boolean } | null {
  if (!getDocumentSharingConfig()) return null
  const identity = c.get("identity")
  const person = teamsEnabled()
    ? identity.principal.type === "human" && !identity.through
    : isHumanWorkspaceOwner(c)
  if (!person) return null
  return pageShareAccess(identity, spaceId)
}

// Who wrote a passage, so a comment on it can go to them.
documentsRouter.get("/passage-author", requireScope("documents:read"), async (c) => {
  const path = exactDocumentPath(c.req.query("path"))
  const quote = c.req.query("quote") ?? ""
  if (!path || !quote.trim() || quote.length > 4000) {
    return c.json({ error: "Enter a document path and quote.", code: "VALIDATION_ERROR" }, 400)
  }
  const spaceId = c.req.param("spaceId") ?? ""
  assertSpaceAccess(spaceId, "read", c.get("identity"))
  const prefix = c.req.query("prefix")
  const suffix = c.req.query("suffix")
  const author = await passageAuthor(spaceId, path, {
    quote,
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  }).catch(() => null)
  return c.json({ author })
})

documentsRouter.get("/page", requireScope("documents:read"), async (c) => {
  const path = exactDocumentPath(c.req.query("path"))
  if (!path) {
    return c.json(
      { error: "Enter a valid document path.", code: "VALIDATION_ERROR" },
      400
    )
  }
  const spaceId = c.req.param("spaceId") ?? ""
  const sharing = pageSharing(c, spaceId)
  const page = await readDocumentPage({
    spaceId,
    path,
    includeArchived: true,
    rawSourceAuthorized: canManageUserSettings(c),
    annotationsAuthorized: hasScope(
      c.get("identity").scopes,
      "annotations:read"
    ),
    recordsAuthorized: hasScope(c.get("identity").scopes, "records:read"),
    sharingAuthorized: sharing !== null,
    canCreateShareLinks: sharing?.canCreate ?? false,
    ...(visitorCommentReader(c, spaceId) ? {visitorComments: (documentId: string) => visitorCommentPageSummary(c, spaceId, documentId)} : {}),
    // A Doc that is a skill says so on its own page, so opening a Doc asks
    // for nothing more.
    skillsOf: (documentId: string) => skillsOfDoc(c.get("identity"), spaceId, documentId).catch(() => []),
  })
  if (!page) {
    // A Doc that moved to another Space: where it is now, for someone who
    // can read that Space. Anyone else gets the same answer as for any
    // missing Doc.
    const movedTo = await readableForwardAfterMiss(spaceId, path)
    return c.json(
      { error: "Document not found.", code: "NOT_FOUND", ...(movedTo ? { movedTo } : {}) },
      404
    )
  }
  if (page.kind === "alias-error") {
    return c.json(
      { error: "This document alias cannot be resolved.", code: "CONFLICT" },
      409
    )
  }
  return c.json({ page })
})

const ContentQuerySchema = z.object({
  path: z.string().min(1).max(4096),
  rev: DocumentContentRevisionSchema,
})

// GET …/documents/content?path=&rev= — a Doc's content at one revision. The
// response for a revision never changes, so the browser keeps it. A
// revision that is no longer current gets 409 with the current one.
documentsRouter.get("/content", requireScope("documents:read"), async (c) => {
  const parsed = ContentQuerySchema.safeParse(c.req.query())
  const path = parsed.success ? exactDocumentPath(parsed.data.path) : null
  if (!parsed.success || !path) {
    return c.json(
      { error: "Enter a valid document path and revision.", code: "VALIDATION_ERROR" },
      400
    )
  }
  const result = await readDocumentContent({
    spaceId: c.req.param("spaceId") ?? "",
    path,
  })
  c.header("Cache-Control", "private, no-store")
  if (result.kind === "not-found") {
    return c.json({ error: "Document not found.", code: "NOT_FOUND" }, 404)
  }
  if (result.kind !== "content") {
    return c.json(
      {
        error: "This document has no content to show here.",
        code:
          result.kind === "unavailable" ? "SOURCE_UNAVAILABLE" : "CONFLICT",
      },
      409
    )
  }
  if (result.content.revision !== parsed.data.rev) {
    return c.json(
      {
        error: "This document changed.",
        code: "REVISION_CHANGED",
        revision: result.content.revision,
      },
      409
    )
  }
  c.header("Cache-Control", "private, max-age=31536000, immutable")
  // Another sign-in on this browser must not reuse the response.
  c.header("Vary", "Cookie, Authorization")
  return c.json(result.content)
})

documentsRouter.get("/versions", requireScope("documents:read"), async (c) => {
  const path = exactDocumentPath(c.req.query("path"))
  if (!path) {
    return c.json(
      { error: "Enter a valid document path.", code: "VALIDATION_ERROR" },
      400
    )
  }
  const result = await readDocumentVersions({
    spaceId: c.req.param("spaceId") ?? "",
    path,
    includeArchived: true,
    checkpointsOnly: c.req.query("all") !== "true",
  })
  if (result.kind === "versions") {
    return c.json({
      versions: result.versions,
      ...(result.pruned ? { pruned: result.pruned } : {}),
    })
  }
  if (result.kind === "not-found") {
    return c.json({ error: "Document not found.", code: "NOT_FOUND" }, 404)
  }
  if (result.kind === "unsupported") {
    return c.json(
      {
        error: "Version history is not available for this document.",
        code: "UNSUPPORTED",
      },
      409
    )
  }
  return c.json(
    { error: "This document path cannot be read.", code: "CONFLICT" },
    409
  )
})

documentsRouter.get(
  "/annotations",
  requireScope("documents:read"),
  requireScope("annotations:read"),
  async (c) => {
    const path = exactDocumentPath(c.req.query("path"))
    if (!path) {
      return c.json(
        { error: "Enter a valid document path.", code: "VALIDATION_ERROR" },
        400
      )
    }
    const page = AnnotationPageSchema.safeParse({
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
    })
    if (!page.success) {
      return c.json(
        { error: page.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const result = await readDocumentAnnotations({
      spaceId: c.req.param("spaceId") ?? "",
      path,
      includeArchived: true,
      includeResolved: c.req.query("includeResolved") === "true",
      limit: page.data.limit,
      offset: page.data.offset,
    })
    if (result.kind === "annotations") {
      return c.json({
        annotations: result.annotations,
        total: result.total,
        ...(result.nextOffset !== undefined
          ? { nextOffset: result.nextOffset }
          : {}),
      })
    }
    if (result.kind === "not-found") {
      return c.json({ error: "Document not found.", code: "NOT_FOUND" }, 404)
    }
    if (result.kind === "unsupported") {
      return c.json(
        {
          error: "Annotations are not available for this document.",
          code: "UNSUPPORTED",
        },
        409
      )
    }
    return c.json(
      { error: "This document path cannot be read.", code: "CONFLICT" },
      409
    )
  }
)

// ── Files ────────────────────────────────────────────────────────────────────
// A file's bytes, for anyone who can read its Space, and uploads for anyone
// who can edit it. Both exist only while files are on, and only for files:
// Docs keep their own routes.

// Only missing embed stamps, historical embeds and an explicit Copy Link
// need a lookup. Ordinary Play goes straight to the pinned bytes.
documentsRouter.get("/file/playback/source", requireScope("documents:read"), async (c) => {
  const denied = denyPlayback(c)
  if (denied) return denied
  const spaceId = c.req.param("spaceId") ?? ""
  const path = exactDocumentPath(c.req.query("path"))
  if (!path || filePolicy(path, "page") !== "media") return c.body(null, 400)
  const at = c.req.query("at")
  if (at !== undefined) {
    if (c.req.query("pin") !== undefined) return c.body(null, 400)
    const time = Date.parse(at)
    const version = Number.isFinite(time) && await mediaVersionAsOf(spaceId, path, time)
    return version ? c.json({ version }) : c.body(null, 404)
  }
  const revision = c.req.query("pin")
  const result = await resolveCurrentFile({ spaceId, path, revision })
  if (result.kind === "changed") return playbackConflict(c, "REVISION_CHANGED")
  if (result.kind !== "file") return c.body(null, 404)
  try {
    if (!revision) {
      await settlePlaybackRevision(result.current.pinned)
      return c.json({ pin: result.current.pinned.revision })
    }
    const version = await currentMediaVersion(spaceId, result.current)
    return version ? c.json({ version }) : c.body(null, 404)
  } catch (error) {
    if (error instanceof FileRevisionError) return playbackConflict(c, "REVISION_CHANGED")
    throw error
  }
})

documentsRouter.get("/file/playback", requireScope("documents:read"), async (c) => {
  const denied = denyPlayback(c)
  if (denied) return denied
  const spaceId = c.req.param("spaceId") ?? ""
  const path = exactDocumentPath(c.req.query("path"))
  const pin = c.req.query("pin")
  const version = MediaVersionSchema.safeParse(c.req.query())
  const historical = ["fileId", "generation", "hash"].some(key => c.req.query(key) !== undefined)
  if (!path || (historical ? !version.success || pin !== undefined : !pin) || c.req.query("at") !== undefined)
    return c.body(null, 400)
  try {
    const result = await resolveCurrentFile({ spaceId, path, revision: pin })
    if (result.kind === "changed") return playbackConflict(c, "REVISION_CHANGED")
    if (result.kind === "not-found") return c.body(null, 404)
    if (result.kind !== "file") return playbackConflict(c, "SOURCE_UNAVAILABLE")
    const file = result.current
    if (version.success) {
      const kept = await openMediaVersion(spaceId, file, version.data)
      if (!kept) return c.body(null, 404)
      return await servePlayback(c, kept)
    }
    await settlePlaybackRevision(file.pinned)
    return await servePlayback(c, file)
  } catch (error) {
    if (error instanceof FileRevisionError)
      return playbackConflict(c, historical ? "SOURCE_UNAVAILABLE" : "REVISION_CHANGED")
    throw error
  }
})

documentsRouter.get("/file", requireScope("documents:read"), async (c) => {
  if (!filesEnabled()) {
    return c.json({ error: "Not found", code: "NOT_FOUND" }, 404)
  }
  const path = exactDocumentPath(c.req.query("path"))
  if (!path) {
    return c.json(
      { error: "Enter a valid file path.", code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    // An old Doc version asks for its files as they were then.
    const atQuery = c.req.query("at")
    if (atQuery !== undefined) {
      const at = Date.parse(atQuery)
      const then = Number.isFinite(at)
        ? await fileAsOf(c.req.param("spaceId") ?? "", path, at)
        : null
      if (!then) {
        return c.json({ error: "This file wasn't kept from then.", code: "NOT_FOUND" }, 404)
      }
      return await serveFile(c, then, { cacheForGood: true })
    }
    const result = await resolveCurrentFile({
      spaceId: c.req.param("spaceId") ?? "",
      path,
    })
    if (result.kind === "not-found") {
      return c.json({ error: "File not found.", code: "NOT_FOUND" }, 404)
    }
    if (result.kind === "conflict") {
      return c.json(
        { error: "This file can't be read safely.", code: "CONFLICT" },
        409
      )
    }
    if (result.kind !== "file") {
      return c.json(
        { error: "This file can't be read safely.", code: "SOURCE_UNAVAILABLE" },
        409
      )
    }
    return await serveFile(c, await servedCurrentFile(result.current), {
      cacheForGood: false,
    })
  } catch (error) {
    if (error instanceof FileRevisionError) {
      return c.json(
        { error: "This file can't be read safely.", code: "SOURCE_UNAVAILABLE" },
        409
      )
    }
    throw error
  }
})

// A small picture of an item at one version, for a list or card that would
// otherwise show its icon. The address names the version, so the browser
// keeps it for good; a version the item is no longer at has none.
documentsRouter.get("/picture", requireScope("documents:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? ""
  const path = exactDocumentPath(c.req.query("path"))
  const version = c.req.query("v")
  const theme = c.req.query("theme") === "dark" ? "dark" : "light"
  if (!path || !version || version.length > 256) {
    return c.json(
      { error: "Enter a valid path and version.", code: "VALIDATION_ERROR" },
      400
    )
  }
  assertSpaceAccess(spaceId, "read", c.get("identity"))
  try {
    const picture = await itemPicture({ spaceId, path, version, theme })
    return new Response(Buffer.from(picture.bytes), {
      headers: {
        "Content-Type": picture.mimeType,
        "Cache-Control": "private, max-age=31536000, immutable",
        // Kept answers are for this signed-in reader only.
        Vary: "Cookie, Authorization",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cross-Origin-Resource-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (error) {
    if (!(error instanceof ItemPictureError)) throw error
    // An item with no picture at this version never gets one; the browser
    // keeps that answer a day. A busy one may have one later.
    c.header(
      "Cache-Control",
      error.kind === "none" ? "private, max-age=86400" : "no-store"
    )
    if (error.kind === "none") c.header("Vary", "Cookie, Authorization")
    return error.kind === "none"
      ? c.json({ error: "No picture.", code: "NOT_FOUND" }, 404)
      : c.json({ error: "Not yet.", code: "PREVIEW_BUSY" }, 503)
  }
})

// The body is the file's bytes. Without If-Match it creates the file; a name
// that is taken is refused, or numbered with keepBoth=1. With If-Match, the
// revision the writer read (the file's sourceRevision, or the version its
// page gave), it replaces the file and keeps the old version in its history.
// Once the file changed since, the replace is refused with the revision it is
// at now, and the newer version stays. A replace that names no revision is
// refused. Only a person who saw that refusal may choose replace=current,
// Replace Anyway, which replaces whatever is current: it stays in history.
const FILE_REVISION_REQUIRED =
  "Replacing a file needs the revision you read. Read the file, then send its sourceRevision as If-Match."

documentsRouter.on("PUT", ["/file", "/file/parts"], requireScope("documents:write"), async (c) => {
  if (!filesEnabled()) {
    return c.json({ error: "Not found", code: "NOT_FOUND" }, 404)
  }
  const spaceId = c.req.param("spaceId") ?? ""
  const requested = c.req.query("path")
  // A refused name says which rule it breaks. A new name's portability is
  // checked once the write knows whether the file is there.
  const refusal = requested ? pathRefusal(requested) : null
  if (refusal) {
    return c.json({ error: refusal.message, code: refusal.code }, 400)
  }
  const path = exactDocumentPath(requested)
  if (!path) {
    return c.json(
      { error: "Enter a valid file path.", code: "VALIDATION_ERROR" },
      400
    )
  }
  if (!namesAFile(path)) {
    return c.json({ error: DOC_NAME_MESSAGE, code: "DOC_NAME" }, 415)
  }
  if (c.req.routePath.endsWith("/file/parts")) {
    if (!largeFileUploadsEnabled() || !isPersonWriter(c.get("identity")))
      return c.json({ error: "Not found" }, 404)
    if (c.req.header("if-match") !== undefined || c.req.query("replace") !== undefined ||
        c.req.query("keepBoth") !== "1")
      return c.json({ error: "Large uploads require a new file name." }, 400)
    const invalid = newPathRefusal(path, { fileName: true })
    if (invalid) return c.json({ error: invalid.message, code: invalid.code }, 400)
    return receiveFilePart(c, spaceId, path)
  }
  const declared = Number(c.req.header("content-length") ?? "0")
  if (declared > FILE_UPLOAD_MAX_BYTES) {
    return c.json(
      { error: FILE_UPLOAD_TOO_LARGE, code: "PAYLOAD_TOO_LARGE" },
      413
    )
  }
  const identity = c.get("identity")
  const attribution = documentWriteAttribution(identity.principal)
  const named = c.req.header("if-match")?.replace(/^"|"$/g, "")
  const expectedRevision = named && named !== "*" ? named : undefined
  const replace = c.req.query("replace")
  let mode: FileUploadMode
  if (expectedRevision !== undefined) {
    mode = { kind: "replace", expectedRevision }
  } else if (replace === "current" && isPersonWriter(identity)) {
    mode = { kind: "replace-current" }
  } else if (replace !== undefined || named !== undefined) {
    return c.json(
      { error: FILE_REVISION_REQUIRED, code: "REVISION_REQUIRED" },
      428
    )
  } else {
    mode = { kind: "create", keepBoth: c.req.query("keepBoth") === "1" }
  }
  try {
    const written = await withStagedUpload(c.req.raw, (file) =>
      writeUploadedFile({
        spaceId,
        path,
        file,
        mode,
        actor: attribution.actor,
        source: attribution.source,
      })
    )
    if (!written) {
      return c.json(
        { error: FILE_UPLOAD_TOO_LARGE, code: "PAYLOAD_TOO_LARGE" },
        413
      )
    }
    return c.json(
      { ok: true, ...written.result, contentHash: written.contentHash },
      written.status
    )
  } catch (error) {
    if (error instanceof FileReplaceRefused) {
      return c.json(
        { error: error.message, code: error.code, ...error.details },
        409
      )
    }
    if (error instanceof DocumentWriteError) {
      return c.json(
        { error: error.message, code: error.code },
        documentWriteStatus(error)
      )
    }
    throw error
  }
})

documentsRouter.get("/source", requireScope("documents:read"), async (c) => {
  if (!canManageUserSettings(c)) {
    return c.json({ error: "Forbidden", code: "FORBIDDEN" }, 403)
  }
  const path = exactDocumentPath(c.req.query("path"))
  if (!path) {
    return c.json(
      { error: "Enter a valid document path.", code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    const result = await readRawDocumentSource({
      spaceId: c.req.param("spaceId") ?? "",
      path,
      includeArchived: true,
    })
    if (result.kind === "not-found") {
      return c.json({ error: "Document not found.", code: "NOT_FOUND" }, 404)
    }
    if (result.kind !== "source") {
      return c.json(
        { error: "This document path cannot be downloaded.", code: "CONFLICT" },
        409
      )
    }
    return new Response(new Uint8Array(result.source.bytes).buffer, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": documentSourceDisposition(result.source.fileName),
        "Content-Type": "application/octet-stream",
        "X-Content-Type-Options": "nosniff",
      },
    })
  } catch (error) {
    if (error instanceof DocumentSourceReadError) {
      return c.json(
        {
          error:
            error.reason === "too-large"
              ? "This source is too large to download here."
              : "This source could not be downloaded safely.",
          code:
            error.reason === "too-large"
              ? "PAYLOAD_TOO_LARGE"
              : "SOURCE_UNAVAILABLE",
        },
        error.reason === "too-large" ? 413 : 409
      )
    }
    throw error
  }
})

documentsRouter.get(
  "/editable-source",
  requireScope("documents:read"),
  async (c) => {
    const path = exactDocumentPath(c.req.query("path"))
    if (!path) {
      return c.json(
        { error: "Enter a valid document path.", code: "VALIDATION_ERROR" },
        400
      )
    }
    try {
      const result = await readRegisteredDocumentSource({
        spaceId: c.req.param("spaceId") ?? "",
        path,
      })
      return c.json({
        documentId: result.documentId,
        path: result.path,
        format: result.format,
        source: Buffer.from(result.bytes).toString("base64"),
        encoding: "base64" as const,
        byteLength: result.bytes.byteLength,
        sourceRevision: result.sourceRevision,
      })
    } catch (error) {
      if (error instanceof DocumentWriteError) {
        return c.json(
          { error: error.message, code: error.code },
          documentWriteStatus(error)
        )
      }
      throw error
    }
  }
)

documentsRouter.post("/", requireScope("documents:write"), async (c) => {
  const parsed = CreateDocumentSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  const lifetimeError = lifetimeCreateError(
    parsed.data.lifetime,
    parsed.data.archiveOn
  )
  if (lifetimeError) {
    return c.json({ error: lifetimeError, code: "VALIDATION_ERROR" }, 400)
  }
  try {
    const principal = c.get("identity").principal
    const attribution = documentWriteAttribution(principal)
    const result = await createRegisteredDocument({
      spaceId: c.req.param("spaceId") ?? "",
      path: parsed.data.path,
      format: parsed.data.format,
      bytes: decodeSource(parsed.data.source, parsed.data.encoding),
      createdBy: attribution.actor,
      source: attribution.source,
      reason: parsed.data.reason,
    })
    const lifetime = await applyLifetimeOnCreate({
      spaceId: c.req.param("spaceId") ?? "",
      path: result.path,
      lifetime: parsed.data.lifetime,
      archiveOn: parsed.data.archiveOn,
    })
    return c.json({ ok: true, ...result, ...lifetime }, 201)
  } catch (error) {
    if (error instanceof DocumentWriteError) {
      return c.json(
        { error: error.message, code: error.code },
        documentWriteStatus(error)
      )
    }
    throw error
  }
})

documentsRouter.put("/", requireScope("documents:write"), async (c) => {
  const parsed = ReplaceDocumentSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    const identity = c.get("identity")
    const attribution = documentWriteAttribution(identity.principal)
    const result = await replaceRegisteredDocument({
      spaceId: c.req.param("spaceId") ?? "",
      path: parsed.data.path,
      bytes: decodeSource(parsed.data.source, parsed.data.encoding),
      expectedRevision: parsed.data.expectedRevision,
      updatedBy: attribution.actor,
      source: attribution.source,
      reason: parsed.data.reason,
      personSave: isPersonWriter(identity),
    })
    return c.json({ ok: true, ...result })
  } catch (error) {
    if (error instanceof DocumentWriteError) {
      return c.json(
        { error: error.message, code: error.code },
        documentWriteStatus(error)
      )
    }
    throw error
  }
})

documentsRouter.post(
  "/checkpoint",
  requireScope("documents:write"),
  async (c) => {
    const parsed = CheckpointDocumentSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    try {
      const principal = c.get("identity").principal
      const attribution = documentWriteAttribution(principal)
      const result = await checkpointRegisteredDocument({
        spaceId: c.req.param("spaceId") ?? "",
        path: parsed.data.path,
        expectedRevision: parsed.data.expectedRevision,
        createdBy: attribution.actor,
        source: attribution.source,
        label: parsed.data.label,
        reason: parsed.data.reason,
      })
      return c.json({ ok: true, ...result })
    } catch (error) {
      if (error instanceof DocumentWriteError) {
        return c.json(
          { error: error.message, code: error.code },
          documentWriteStatus(error)
        )
      }
      throw error
    }
  }
)

documentsRouter.post(
  "/restore-version",
  requireScope("documents:write"),
  async (c) => {
    const parsed = RestoreDocumentVersionSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    try {
      const principal = c.get("identity").principal
      const attribution = documentWriteAttribution(principal)
      const result = await restoreRegisteredDocumentVersion({
        spaceId: c.req.param("spaceId") ?? "",
        path: parsed.data.path,
        versionId: parsed.data.versionId,
        store: parsed.data.store,
        expectedRevision: parsed.data.expectedRevision,
        restoredBy: attribution.actor,
        source: attribution.source,
        reason: parsed.data.reason,
      })
      const kept =
        result.format.id === BUILTIN_DOCUMENT_FORMATS.file
          ? []
          : await keepEarlierImagesAfterRestore(
              c.req.param("spaceId") ?? "",
              result.path,
              parsed.data.versionId,
              attribution.actor
            )
      return c.json({
        ok: true,
        ...result,
        ...(kept.length > 0
          ? {
              keptImages: kept,
              sourceRevision: (
                await readRegisteredDocumentSource({
                  spaceId: c.req.param("spaceId") ?? "",
                  path: result.path,
                })
              ).sourceRevision,
            }
          : {}),
      })
    } catch (error) {
      if (error instanceof DocumentWriteError) {
        return c.json(
          { error: error.message, code: error.code },
          documentWriteStatus(error)
        )
      }
      throw error
    }
  }
)

documentsRouter.post("/move", requireScope("documents:write"), async (c) => {
  const parsed = MoveDocumentSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  const spaceId = c.req.param("spaceId") ?? ""
  const { toSpaceId } = parsed.data
  try {
    if (toSpaceId !== undefined && toSpaceId !== spaceId) {
      return c.json({
        ok: true,
        ...(await moveRegisteredDocumentToSpace({
          spaceId,
          path: parsed.data.path,
          toSpaceId,
          ...(parsed.data.to !== undefined ? { to: parsed.data.to } : {}),
          scopes: c.get("identity")?.scopes ?? [],
        })),
      })
    }
    return c.json({
      ok: true,
      ...(await moveRegisteredDocument({
        spaceId,
        path: parsed.data.path,
        to: parsed.data.to ?? parsed.data.path,
        scopes: c.get("identity")?.scopes ?? [],
      })),
    })
  } catch (error) {
    if (error instanceof DocumentWriteError) {
      return c.json(
        { error: error.message, code: error.code },
        documentWriteStatus(error)
      )
    }
    throw error
  }
})

// Open as HTML Doc runs a file's HTML: a person's choice in the app, never
// an agent's, and never one an HTML Doc's own frame makes.
documentsRouter.post(
  "/open-as-html",
  requireScope("documents:write"),
  async (c) => {
    if (
      c.get("identity")?.principal.type !== "human" ||
      !isSameOriginAppRequest(c)
    ) {
      return c.json(
        { error: "Only a person can open a file as an HTML Doc", code: "FORBIDDEN" },
        403
      )
    }
    const parsed = OpenAsHtmlDocSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    try {
      return c.json({
        ok: true,
        ...(await openFileAsHtmlDoc({
          spaceId: c.req.param("spaceId") ?? "",
          path: parsed.data.path,
        })),
      })
    } catch (error) {
      if (error instanceof DocumentWriteError) {
        return c.json(
          { error: error.message, code: error.code },
          documentWriteStatus(error)
        )
      }
      throw error
    }
  }
)

documentsRouter.post("/lifetime", requireScope("documents:write"), async (c) => {
  const parsed = DocumentLifetimeRequestSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    return c.json({
      ok: true,
      ...(await setDocumentLifetime({
        spaceId: c.req.param("spaceId") ?? "",
        path: parsed.data.path,
        change: {
          lifetime: parsed.data.lifetime,
          ...(parsed.data.archiveOn ? { archiveOn: parsed.data.archiveOn } : {}),
        },
      })),
    })
  } catch (error) {
    if (error instanceof DocumentLifetimeError) {
      return lifetimeErrorResponse(c, error)
    }
    throw error
  }
})

documentsRouter.post(
  "/lifetime-folder",
  requireScope("documents:write"),
  async (c) => {
    const parsed = DocumentLifetimeRequestSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    try {
      const result = await setDocumentFolderLifetime({
        spaceId: c.req.param("spaceId") ?? "",
        path: parsed.data.path,
        change: {
          lifetime: parsed.data.lifetime,
          ...(parsed.data.archiveOn ? { archiveOn: parsed.data.archiveOn } : {}),
        },
      })
      return c.json({ ok: true, lifetime: parsed.data.lifetime, ...result })
    } catch (error) {
      if (error instanceof DocumentLifetimeError) {
        return lifetimeErrorResponse(c, error)
      }
      throw error
    }
  }
)

documentsRouter.post("/archive", requireScope("documents:write"), async (c) => {
  const parsed = ArchiveDocumentSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    return c.json({
      ok: true,
      ...(await setRegisteredDocumentArchived({
        spaceId: c.req.param("spaceId") ?? "",
        path: parsed.data.path,
        archived: true,
        archivedBy: c.get("identity").principal.id,
        reason: parsed.data.reason,
      })),
    })
  } catch (error) {
    if (error instanceof DocumentWriteError) {
      return c.json(
        { error: error.message, code: error.code },
        documentWriteStatus(error)
      )
    }
    throw error
  }
})

documentsRouter.post("/restore", requireScope("documents:write"), async (c) => {
  const parsed = ExactDocumentSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    return c.json({
      ok: true,
      ...(await setRegisteredDocumentArchived({
        spaceId: c.req.param("spaceId") ?? "",
        path: parsed.data.path,
        archived: false,
        archivedBy: c.get("identity").principal.id,
      })),
    })
  } catch (error) {
    if (error instanceof DocumentWriteError) {
      return c.json(
        { error: error.message, code: error.code },
        documentWriteStatus(error)
      )
    }
    throw error
  }
})

const DeleteDocumentSchema = ExactDocumentSchema.extend({
  /** With files on: what in the Doc's folder stays. Defaults to what's used elsewhere. */
  keep: z.array(z.string().min(1).max(4096)).max(1000).optional(),
})

// What deleting a document would take with it: the document and, with files
// on, everything in its folder, each with the documents outside that use it.
documentsRouter.get("/uses", requireScope("documents:read"), async (c) => {
  const path = exactDocumentPath(c.req.query("path"))
  if (!path) {
    return c.json(
      { error: "Enter a valid document path.", code: "VALIDATION_ERROR" },
      400
    )
  }
  const spaceId = c.req.param("spaceId") ?? ""
  const all = await usesAtOrBelow(spaceId, path)
  const items = filesEnabled()
    ? all
    : all.filter((entry) => entry.path === path)
  return c.json({ items })
})

documentsRouter.post("/delete", requireScope("documents:write"), async (c) => {
  const parsed = DeleteDocumentSchema.safeParse(
    await c.req.json().catch(() => null)
  )
  if (!parsed.success) {
    return c.json(
      { error: parsed.error.message, code: "VALIDATION_ERROR" },
      400
    )
  }
  try {
    return c.json({
      ok: true,
      ...(await deleteRegisteredDocument({
        spaceId: c.req.param("spaceId") ?? "",
        path: parsed.data.path,
        ...(parsed.data.keep ? { keep: parsed.data.keep } : {}),
      })),
    })
  } catch (error) {
    if (error instanceof DocumentWriteError) {
      return c.json(
        { error: error.message, code: error.code },
        documentWriteStatus(error)
      )
    }
    throw error
  }
})

documentsRouter.post(
  "/annotations",
  requireScope("annotations:write"),
  async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    if (reservedAnnotationInput(body)) return c.json({ error: "Source metadata is set by Worktable", code: "RESERVED_METADATA" }, 400)
    const parsed = CreateDocumentAnnotationSchema.safeParse(body)
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const principal = c.get("identity").principal
    const spaceId = c.req.param("spaceId") ?? ""
    const { path, ...input } = parsed.data
    try {
      const result = await createDocumentAnnotationForPath({
        spaceId,
        path,
        input: {
          ...input,
          author: {
            type: principal.type === "human" ? "user" : principal.type,
            id: principal.id,
            ...(principal.displayName ? { name: principal.displayName } : {}),
          },
        },
      })
      if (result.created) {
        broadcastAnnotation(
          spaceId,
          result.annotation.id,
          "created",
          result.annotation
        )
      }
      return c.json({
        ok: true,
        created: result.created,
        annotation: result.annotation,
      })
    } catch (error) {
      if (error instanceof DocumentAnnotationError) {
        return c.json(
          {
            error: error.message,
            code:
              error.reason === "invalid"
                ? "VALIDATION_ERROR"
                : error.reason.toUpperCase(),
          },
          documentAnnotationStatus(error)
        )
      }
      throw error
    }
  }
)

documentsRouter.patch(
  "/annotations/:annotationId",
  requireScope("annotations:write"),
  async (c) => {
    const body: unknown = await c.req.json().catch(() => null)
    if (reservedAnnotationInput(body)) return c.json({ error: "Source metadata is set by Worktable", code: "RESERVED_METADATA" }, 400)
    const parsed = UpdateDocumentAnnotationSchema.safeParse(body)
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const spaceId = c.req.param("spaceId") ?? ""
    try {
      const annotation = await updateDocumentAnnotation({
        spaceId,
        annotationId: c.req.param("annotationId") ?? "",
        patch: parsed.data,
        updatedBy: c.get("identity").principal.id,
      })
      broadcastAnnotation(spaceId, annotation.id, "updated", annotation)
      return c.json({ ok: true, annotation })
    } catch (error) {
      if (error instanceof DocumentAnnotationError) {
        return c.json(
          {
            error: error.message,
            code:
              error.reason === "invalid"
                ? "VALIDATION_ERROR"
                : error.reason.toUpperCase(),
          },
          documentAnnotationStatus(error)
        )
      }
      throw error
    }
  }
)

documentsRouter.post(
  "/annotations/:annotationId/replies",
  requireScope("annotations:write"),
  async (c) => {
    const parsed = ReplyDocumentAnnotationSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const principal = c.get("identity").principal
    const spaceId = c.req.param("spaceId") ?? ""
    try {
      const result = await replyDocumentAnnotation({
        spaceId,
        annotationId: c.req.param("annotationId") ?? "",
        body: parsed.data.body,
        author: {
          type: principal.type === "human" ? "user" : "agent",
          id: principal.id,
          ...(principal.displayName ? { name: principal.displayName } : {}),
        },
        replier: await commentReplier(c.get("identity")),
        idempotencyKey: parsed.data.idempotencyKey,
      })
      if (result.created) {
        broadcastAnnotation(
          spaceId,
          result.annotation.id,
          "replied",
          result.annotation
        )
      }
      return c.json({
        ok: true,
        replyId: result.replyId,
        annotation: result.annotation,
      })
    } catch (error) {
      if (error instanceof DocumentAnnotationError) {
        return c.json(
          {
            error: error.message,
            code:
              error.reason === "invalid"
                ? "VALIDATION_ERROR"
                : error.reason.toUpperCase(),
          },
          documentAnnotationStatus(error)
        )
      }
      throw error
    }
  }
)

documentsRouter.post(
  "/annotations/:annotationId/resolve",
  requireScope("annotations:write"),
  async (c) => {
    const parsed = ResolveDocumentAnnotationSchema.safeParse(
      await c.req.json().catch(() => ({}))
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const spaceId = c.req.param("spaceId") ?? ""
    try {
      const annotation = await resolveDocumentAnnotation({
        spaceId,
        annotationId: c.req.param("annotationId") ?? "",
        reason: parsed.data.reason,
        resolvedBy: c.get("identity").principal.id,
      })
      broadcastAnnotation(spaceId, annotation.id, "resolved", annotation)
      return c.json({ ok: true, annotation })
    } catch (error) {
      if (error instanceof DocumentAnnotationError) {
        return c.json(
          {
            error: error.message,
            code:
              error.reason === "invalid"
                ? "VALIDATION_ERROR"
                : error.reason.toUpperCase(),
          },
          documentAnnotationStatus(error)
        )
      }
      throw error
    }
  }
)

/**
 * A Space's documents with their content revisions, as GET
 * /api/spaces/:spaceId/documents sends them and the sidebar bundle carries
 * them. Null when the Space can't be read.
 */
// When what Docs show changes, open lists read the Space's documents again.
onEmbeddedFilesChanged((spaceId) => {
  wsManager.broadcast(spaceId, { type: "embedded_files_update", spaceId })
})

export async function listSpaceDocuments(
  spaceId: string,
  includeArchived: boolean
) {
  const { data: space, error } = await readSpace(spaceId)
  if (error || !space) return { error: error ?? "Not found" } as const
  const documents = await listDocuments({ spaceId, includeArchived })
  const revisions = await documentContentRevisions(spaceId)
  // Files a Doc shows belong to it; the app's lists leave them out.
  const shown = filesEnabled() ? peekEmbeddedFiles(spaceId) : null
  return {
    documents: documents.map(
      (item): WithContentRevision<DocumentListItem> & { embedded?: true } => {
        const revision =
          item.kind === "document" ? revisions.get(item.path) : undefined
        const embedded =
          shown !== null &&
          item.kind === "document" &&
          item.format.id === "worktable.file" &&
          shown.has(item.path)
        return {
          ...item,
          ...(revision ? { revision } : {}),
          ...(embedded ? { embedded: true as const } : {}),
        }
      }
    ),
  } as const
}

documentsRouter.get("/", requireScope("documents:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? ""
  const result = await listSpaceDocuments(
    spaceId,
    c.req.query("includeArchived") === "true"
  )
  if ("error" in result) {
    return c.json({ error: result.error, code: "NOT_FOUND" }, 404)
  }
  return c.json(result)
})

const MoveFolderSchema = z.strictObject({
  oldPath: z.string().min(1),
  newPath: z.string().min(1),
  /**
   * The new path names folders that exist and the folder's own name, as a
   * move into another folder does: keep them as they are. Without it, the
   * path is a name someone typed and is made into one.
   */
  keepNames: z.literal(true).optional(),
})

const ArchiveFolderSchema = z.strictObject({
  path: z.string().min(1),
  reason: z.string().max(DOCUMENT_ARCHIVE_REASON_MAX_LENGTH).optional(),
})

const RestoreFolderSchema = z.strictObject({
  path: z.string().min(1),
})

const DeleteFolderSchema = z.strictObject({
  path: z.string().min(1),
})

documentsRouter.post(
  "/delete-folder",
  requireScope("documents:write"),
  async (c) => {
    const parsed = DeleteFolderSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const result = await deleteDocumentFolder(
      c.req.param("spaceId") ?? "",
      parsed.data.path
    )
    if (!result.ok) {
      const status = result.kind === "not-found" ? 404 : 409
      return c.json(
        {
          error: result.error,
          code: result.kind === "not-found" ? "NOT_FOUND" : "CONFLICT",
        },
        status
      )
    }
    return c.json({
      ok: true,
      path: result.path,
      count: result.paths.length,
      paths: result.paths,
    })
  }
)

documentsRouter.post(
  "/move-folder",
  requireScope("documents:write"),
  async (c) => {
    const parsed = MoveFolderSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    // Refused as typed: normalizing would drop the dot.
    if (pathIsHidden(parsed.data.newPath)) {
      return c.json({ error: HIDDEN_NAME_MESSAGE, code: "HIDDEN_NAME" }, 400)
    }
    const newPath = parsed.data.keepNames
      ? parsed.data.newPath
      : slugifyDocPath(parsed.data.newPath)
    if (!newPath) {
      return c.json(
        {
          error: "New name is empty after normalization",
          code: "VALIDATION_ERROR",
        },
        400
      )
    }
    const spaceId = c.req.param("spaceId") ?? ""
    const result = await moveDocumentFolder(
      spaceId,
      parsed.data.oldPath,
      newPath
    )
    if (!result.ok) {
      const status = result.kind === "not-found" ? 404 : 409
      return c.json(
        {
          error: result.error,
          code: result.kind === "not-found" ? "NOT_FOUND" : "CONFLICT",
        },
        status
      )
    }
    return c.json({
      ok: true,
      oldPath: result.from,
      newPath: result.to,
      renamed: result.renamed,
      count: result.renamed.length,
    })
  }
)

documentsRouter.post(
  "/archive-folder",
  requireScope("documents:write"),
  async (c) => {
    const parsed = ArchiveFolderSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const result = await setDocumentFolderArchived({
      spaceId: c.req.param("spaceId") ?? "",
      path: parsed.data.path,
      archived: true,
      archivedBy: c.get("identity").principal.id,
      reason: parsed.data.reason,
    })
    if (!result.ok) {
      const status = result.kind === "not-found" ? 404 : 409
      return c.json(
        {
          error: result.error,
          code: result.kind === "not-found" ? "NOT_FOUND" : "CONFLICT",
        },
        status
      )
    }
    return c.json({
      ok: true,
      path: result.path,
      archived: true,
      count: result.paths.length,
      paths: result.paths,
    })
  }
)

documentsRouter.post(
  "/restore-folder",
  requireScope("documents:write"),
  async (c) => {
    const parsed = RestoreFolderSchema.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!parsed.success) {
      return c.json(
        { error: parsed.error.message, code: "VALIDATION_ERROR" },
        400
      )
    }
    const result = await setDocumentFolderArchived({
      spaceId: c.req.param("spaceId") ?? "",
      path: parsed.data.path,
      archived: false,
      archivedBy: c.get("identity").principal.id,
    })
    if (!result.ok) {
      const status = result.kind === "not-found" ? 404 : 409
      return c.json(
        {
          error: result.error,
          code: result.kind === "not-found" ? "NOT_FOUND" : "CONFLICT",
        },
        status
      )
    }
    return c.json({
      ok: true,
      path: result.path,
      archived: false,
      count: result.paths.length,
      paths: result.paths,
    })
  }
)
