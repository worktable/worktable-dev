import { z } from "zod"
import { ActivityActorSchema } from "./activity"
import { DocumentSharingSummarySchema } from "./sharing"
import { IsoTimestampSchema, PageAccessDecisionSchema, PageEditActionSchema } from "./widgets"

export const DOCUMENT_ARCHIVE_REASON_MAX_LENGTH = 500

/**
 * Private, durable identity for a Worktable-owned document. Paths remain the
 * public and portable address; this id lets lifecycle data survive path moves.
 */
export const DocumentIdSchema = z
  .string()
  .regex(/^doc_[A-Za-z0-9_-]{22}$/, "invalid document id")

export type DocumentId = z.infer<typeof DocumentIdSchema>

/**
 * Open, durable format id. The registry is code-owned, but persisted ids must
 * round-trip even when the running build has no matching handler.
 */
export const DocumentFormatIdSchema = z
  .string()
  .min(1)
  .max(96)
  .regex(
    /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/,
    "format ids must be lowercase namespaced identifiers"
  )

export type DocumentFormatId = z.infer<typeof DocumentFormatIdSchema>

export const DocumentFormatClaimSchema = z.object({
  id: DocumentFormatIdSchema,
  sourceVersion: z.number().int().positive(),
})

export type DocumentFormatClaim = z.infer<typeof DocumentFormatClaimSchema>

export const DocumentHealthSchema = z.enum([
  "supported",
  "unsupported-format",
  "unsupported-version",
  "invalid",
  "ambiguous",
  "temporarily-unavailable",
])

export type DocumentHealth = z.infer<typeof DocumentHealthSchema>

export const DocumentRenderDispositionSchema = z.enum([
  "trusted-component",
  "opaque-sandbox",
  "attachment-only",
])

export type DocumentRenderDisposition = z.infer<
  typeof DocumentRenderDispositionSchema
>

/** Browser view owned by the running Worktable client for a supported format. */
export type DocumentSpecializedView = "doc" | "html"

/** Canonical same-Space destination returned to document-aware clients. */
export interface DocumentNavigationTarget {
  path: string
  /** Compatibility hint for clients that still choose a legacy route. */
  view?: DocumentSpecializedView
  resolvedFrom?: string
}

const RelativeSourcePathSchema = z.string().min(1).max(4096)

export const DocumentSourceSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("file"),
    relativePath: RelativeSourcePathSchema,
  }),
  z.object({
    kind: z.literal("bundle"),
    relativePath: RelativeSourcePathSchema,
    manifestPath: RelativeSourcePathSchema.optional(),
  }),
])

export type DocumentSource = z.infer<typeof DocumentSourceSchema>

export interface DocumentDescriptor {
  documentId: DocumentId
  path: string
  format: DocumentFormatClaim
  title: string
  health: DocumentHealth
  updatedAt?: string
}

export const DocumentFolderOperationsSchema = z.object({
  move: z.boolean(),
  /** Omission is the fail-closed value for older producers. */
  archive: z.boolean().optional(),
  /** Omission is the fail-closed value for older producers. */
  delete: z.boolean().optional(),
})

export type DocumentFolderOperations = z.infer<
  typeof DocumentFolderOperationsSchema
>

const DocumentListClaimSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("document"),
    path: z.string(),
    format: DocumentFormatClaimSchema,
    archived: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal("alias"),
    path: z.string(),
    targetPath: z.string(),
  }),
])

/**
 * How long a document stays active. Durable documents stay until someone
 * archives them; temporary documents archive automatically on their date.
 */
export const DocumentLifetimeSchema = z.enum(["durable", "temporary"])

export type DocumentLifetime = z.infer<typeof DocumentLifetimeSchema>

/**
 * A temporary document stays active at least this long after it is made
 * temporary or last changed, renamed, or commented on.
 */
export const TEMPORARY_DOCUMENT_GRACE_DAYS = 7

const ISO_DATE_OR_DATE_TIME =
  /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?)?$/

/** Archive dates are ISO dates or date-times; other date formats are rejected. */
export function isArchiveOnValue(value: string): boolean {
  return ISO_DATE_OR_DATE_TIME.test(value) && !Number.isNaN(Date.parse(value))
}

/** How agents should choose a lifetime; shown wherever they create documents. */
export const DOCUMENT_LIFETIME_GUIDANCE = [
  "Required when creating a document.",
  "- durable: work people will browse, rely on, or return to: deliverables, decisions, maintained references, active plans, standing instructions.",
  `- temporary: supports work in progress and can leave browsing once that work moves on: handoffs, evidence and run notes, scratch research, intermediate drafts, one-off comparisons. Archives ${TEMPORARY_DOCUMENT_GRACE_DAYS} days after the last edit, rename, or comment; set archiveOn for a later date. Archived documents remain searchable with includeArchived and can be restored.`,
  "If unsure: choose temporary if it only matters for finishing the current work, and durable if someone would look for it in a month. Archive point-in-time records when the work they document is complete.",
].join("\n")

/** Returned when a create omits its lifetime, so older agents learn the rule. */
export const DOCUMENT_LIFETIME_REQUIRED_MESSAGE = `lifetime is required when creating a document. Use "durable" for work people will browse or return to (deliverables, decisions, references, active plans) or "temporary" for supporting work (handoffs, evidence, scratch research, drafts), which archives ${TEMPORARY_DOCUMENT_GRACE_DAYS} days after its last activity.`

/** Agent-facing lifetime input: the error itself explains the choice. */
export const DocumentLifetimeInputSchema = z
  .enum(["durable", "temporary"], { error: DOCUMENT_LIFETIME_REQUIRED_MESSAGE })
  .describe(DOCUMENT_LIFETIME_GUIDANCE)

/** Optional archive date for temporary documents (ISO date or date-time). */
export const DOCUMENT_ARCHIVE_ON_DESCRIPTION = `Temporary documents only: ISO date or date-time when the document archives. Defaults to ${TEMPORARY_DOCUMENT_GRACE_DAYS} days from now; later activity can push it out.`

/**
 * Public, format-neutral discovery result. Durable ids and source locations are
 * deliberately absent: paths remain the portable address until every legacy
 * source has been materialized with a stable identity.
 */
export const DocumentSummarySchema = z.object({
  kind: z.literal("document"),
  path: z.string(),
  format: DocumentFormatClaimSchema,
  title: z.string(),
  health: DocumentHealthSchema,
  updatedAt: IsoTimestampSchema.optional(),
  /** When the document was created through Worktable; absent when unknown. */
  createdAt: IsoTimestampSchema.optional(),
  /** Present on active documents whose storage records a lifetime. */
  lifetime: DocumentLifetimeSchema.optional(),
  /** Present on temporary documents: when the document archives itself. */
  archiveOn: IsoTimestampSchema.optional(),
  archived: z.literal(true).optional(),
  folderOperations: DocumentFolderOperationsSchema.optional(),
})

export const DocumentConflictItemSchema = z.object({
  kind: z.literal("conflict"),
  pathKey: z.string(),
  health: z.literal("ambiguous"),
  claims: z.array(DocumentListClaimSchema).min(2),
})

export type DocumentSummary = z.infer<typeof DocumentSummarySchema>
export type DocumentConflictItem = z.infer<typeof DocumentConflictItemSchema>

export const DocumentListItemSchema = z.discriminatedUnion("kind", [
  DocumentSummarySchema,
  DocumentConflictItemSchema,
])

export type DocumentListItem = z.infer<typeof DocumentListItemSchema>

export const DocumentProvenanceSchema = z.object({
  updatedAt: z.string(),
  updatedBy: z.string(),
  source: z.string(),
  versionId: z.string(),
  contentHash: z.string(),
})

export type DocumentProvenance = z.infer<typeof DocumentProvenanceSchema>

export const DocumentRendererSchema = z.object({
  key: z.string().min(1).max(64),
  disposition: DocumentRenderDispositionSchema,
})

export const DocumentPageCapabilitiesSchema = z.object({
  edit: z.boolean().optional(),
  /** Comment and reply. Set with Teams, where a viewer may comment. */
  comment: z.boolean().optional(),
  rawSource: z.boolean(),
  versions: z.boolean(),
  annotations: z.boolean(),
  sharing: z.boolean(),
  /** Compatibility key consumed by the existing public-share service. */
  legacyShareKind: z.enum(["doc", "html"]).optional(),
})

/**
 * Names exactly the content the app renders for a document: Markdown and rich
 * text from `GET …/documents/content?path=&rev=`, an HTML Doc's frame from its
 * content address with `rev=`. A response for a revision never changes, so
 * the browser keeps it. Equal sources share a revision.
 */
export const DocumentContentRevisionSchema = z.string().min(1).max(64)

/** What a rich-text editing session needs to join the document's room. */
export const DocumentCollaborationSchema = z.object({
  /** The workspace's collaboration epoch. */
  epoch: z.string(),
  /** The document's browser cache epoch, and the ones it replaced. */
  cacheEpoch: z.string(),
  cacheEpochHistory: z.array(z.string()),
})

/** A doc in the same Space that links to this one, with the sentence its first link sits in. */
export const DocumentBacklinkSchema = z.object({
  path: z.string(),
  context: z.string(),
  /** Where the link's words sit in `context`. */
  mark: z.object({ start: z.number().int(), length: z.number().int() }).optional(),
  /** How many links that doc has to this one. */
  count: z.number().int().positive().optional(),
})

/** A record or HTML Doc in the same Space that points at this doc. */
export const DocumentReferrerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("record"),
    collectionId: z.string(),
    recordId: z.string(),
    /** The record's name. */
    title: z.string(),
    /** The collection's name. */
    collection: z.string(),
    /** The name of the document field that points here. */
    field: z.string(),
  }),
  z.object({
    kind: z.literal("html"),
    /** The HTML Doc's path; it opens this doc from its script. */
    path: z.string(),
    /** The words on the button or link that opens this doc, when found. */
    label: z.string().optional(),
  }),
])

/** Who has worked on a doc, from the Space's recorded activity. */
export const DocumentContributorsSchema = z.object({
  /** Who last created or edited the doc. */
  lastEditor: ActivityActorSchema.optional(),
  /** People and agents who created or edited it, most recent first. */
  recent: z.array(ActivityActorSchema),
})

/**
 * Why Worktable keeps no versions of a file as it is now. A file larger than
 * one version holds still lists, opens and downloads; its history resumes
 * once it is back within the limit.
 */
export const FileNoHistorySchema = z.object({
  reason: z.literal("too-large"),
  /** The largest file a version holds. */
  maxBytes: z.number().int().positive(),
})

export const DocumentPageSchema = z.object({
  kind: z.literal("document"),
  document: DocumentSummarySchema,
  resolvedFrom: z.string().optional(),
  renderer: DocumentRendererSchema.nullable(),
  capabilities: DocumentPageCapabilitiesSchema,
  provenance: DocumentProvenanceSchema.optional(),
  /** Present when the renderer reads its content by revision. */
  revision: DocumentContentRevisionSchema.optional(),
  /**
   * For an HTML Doc, the revision of its source that a replace or a restore
   * names: the ETag of `content?format=raw`.
   */
  sourceRevision: z.string().optional(),
  /** Present for documents the Doc renderer opens. */
  collaboration: DocumentCollaborationSchema.optional(),
  /**
   * Docs in the same Space that link here, as of the Space's last link-graph
   * build. Absent until that graph has been built once.
   */
  backlinks: z.array(DocumentBacklinkSchema).optional(),
  /**
   * Records and HTML Docs in the same Space that point here. Absent until the
   * Space's records and HTML Docs have been read once.
   */
  referrers: z.array(DocumentReferrerSchema).optional(),
  /** Absent until the Space's activity has been summarized once. */
  contributors: DocumentContributorsSchema.optional(),
  /**
   * The version of each file the Doc links to or embeds, by path, so the
   * files load from addresses a browser keeps. Absent with files off, or
   * until the Space's link graph has been built once.
   */
  embeds: z.record(z.string(), z.string()).optional(),
  /**
   * For a file, what its bytes are now; an address naming it may be kept
   * for good, and a new one comes with new bytes.
   */
  version: z.string().optional(),
  /** For a file, its size in bytes, as Worktable last saw it on disk. */
  byteLength: z.number().int().nonnegative().optional(),
  /** For a file Worktable keeps no versions of now, why. */
  noHistory: FileNoHistorySchema.optional(),
  /** For a Doc that doesn't open, the check it failed, in a sentence. */
  unreadable: z.object({ reason: z.string() }).optional(),
  /**
   * The document's share links, for people who may share it, while links v2
   * is on. Absent otherwise; the page then shares through today's single link.
   */
  sharing: DocumentSharingSummarySchema.optional(),
  /**
   * The library skills this Doc is, for a person while skill libraries show:
   * each one's live version, and whether an agent's proposal waits on it.
   * Absent for a Doc in no library.
   */
  skills: z
    .array(
      z.object({
        id: z.string(),
        live: z
          .object({
            generationId: z.string(),
            contentHash: z.string().optional(),
          })
          .nullable(),
        proposed: z.boolean(),
        /** Taken out of its library; listed so it can still be restored. */
        removed: z.literal(true).optional(),
      })
    )
    .optional(),
  /** An HTML Doc whose network access an agent asked for and a person has not allowed. */
  networkRequested: z.literal(true).optional(),
  /** The name of the agent that asked, when known. */
  networkRequestedBy: z.string().optional(),
  /** An HTML Doc's edits to Records and the sites it uses: what waits, and what people answered. */
  pageAccess: z.lazy(() => PageAccessSummarySchema).optional(),
})

/** One collection an HTML Doc edits, or one site it uses, and whether it may. */
export const PageUseSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("records"),
    collection: z.string(),
    /** The collection's name, or its id when it has none. */
    name: z.string(),
    actions: z.array(PageEditActionSchema).min(1),
    on: z.boolean(),
    decision: PageAccessDecisionSchema.optional(),
  }),
  z.object({
    kind: z.literal("site"),
    site: z.string(),
    on: z.boolean(),
    decision: PageAccessDecisionSchema.optional(),
  }),
  /** Any website: an older answer, kept for the code a person saw. */
  z.object({ kind: z.literal("network"), on: z.literal(true) }),
])
export type PageUse = z.infer<typeof PageUseSchema>

export const PageAccessSummarySchema = z.object({
  /** What waits on a person, and who asked. */
  asks: z
    .object({
      by: z.string().optional(),
      /** When the oldest ask still waiting opened. */
      at: z.string().optional(),
      records: z.array(z.object({ collection: z.string(), name: z.string(), actions: z.array(PageEditActionSchema).min(1) })),
      sites: z.array(z.string()),
    })
    .optional(),
  /** What the page edits or reaches, on or off, for Edit Details. */
  uses: z.array(PageUseSchema),
})
export type PageAccessSummary = z.infer<typeof PageAccessSummarySchema>

export const DocumentPageResultSchema = z.discriminatedUnion("kind", [
  DocumentPageSchema,
  z.object({
    kind: z.literal("conflict"),
    conflict: DocumentConflictItemSchema,
    resolvedFrom: z.string().optional(),
  }),
])

export type DocumentRenderer = z.infer<typeof DocumentRendererSchema>
export type DocumentPageCapabilities = z.infer<
  typeof DocumentPageCapabilitiesSchema
>
export type DocumentPage = z.infer<typeof DocumentPageSchema>
export type FileNoHistory = z.infer<typeof FileNoHistorySchema>
export type DocumentPageResult = z.infer<typeof DocumentPageResultSchema>
export type DocumentCollaboration = z.infer<typeof DocumentCollaborationSchema>
export type DocumentBacklink = z.infer<typeof DocumentBacklinkSchema>
export type DocumentReferrer = z.infer<typeof DocumentReferrerSchema>
export type DocumentContributors = z.infer<typeof DocumentContributorsSchema>

/**
 * A row the app opens documents from (Space documents, Recent, search and
 * pins), with the revision of the content it would open when known. Only the
 * app's REST responses carry it; agent tools return the plain rows.
 */
export type WithContentRevision<T> = T & { revision?: string }

/**
 * A pin the app shows, with the version its picture is of when it has one.
 * Only the app's REST responses carry it; agent tools return the plain pin.
 */
export type WithPicture<T> = T & { picture?: string }

/** `GET …/documents/content?path=&rev=`: the content of one revision. */
export interface DocumentContent {
  revision: string
  format: "markdown" | "blocknote"
  /** Markdown source, or the rich-text document's BlockNote blocks. */
  content: string | unknown[]
}

/** The 409 answer when `rev` is no longer the document's revision. */
export interface DocumentContentRevisionChanged {
  error: string
  code: "REVISION_CHANGED"
  revision: string
}

export const DocumentVersionSummarySchema = z.object({
  store: z.enum(["v2", "legacy-v1"]).optional(),
  id: z.string(),
  createdAt: z.string(),
  createdBy: z.string(),
  source: z.string(),
  reason: z.string().optional(),
  operation: z.enum(["create", "update", "checkpoint"]),
  checkpoint: z
    .object({
      meaningful: z.boolean(),
      kind: z.enum([
        "manual",
        "source-transition",
        "restore",
        "system",
        "review",
      ]),
      label: z.string().optional(),
    })
    .optional(),
})

export type DocumentVersionSummary = z.infer<
  typeof DocumentVersionSummarySchema
>

export const DocumentTextProjectionSchema = z.object({
  kind: z.literal("text"),
  text: z.string(),
  headings: z.array(z.string()),
  truncated: z.boolean(),
})

export const DocumentMetadataOnlyProjectionSchema = z.object({
  kind: z.literal("metadata-only"),
  reason: z.enum([
    "unsupported-format",
    "unsupported-version",
    "invalid",
    "projection-unavailable",
    "too-large",
    "temporarily-unavailable",
  ]),
})

export const DocumentReadResultSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("document"),
    document: DocumentSummarySchema,
    resolvedFrom: z.string().optional(),
    projection: z.discriminatedUnion("kind", [
      DocumentTextProjectionSchema,
      DocumentMetadataOnlyProjectionSchema,
    ]),
  }),
  z.object({
    kind: z.literal("conflict"),
    conflict: DocumentConflictItemSchema,
    resolvedFrom: z.string().optional(),
  }),
])

export type DocumentReadResult = z.infer<typeof DocumentReadResultSchema>
export type DocumentTextProjection = z.infer<
  typeof DocumentTextProjectionSchema
>

export const DocumentArchiveOnInputSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isArchiveOnValue, {
    message: "archiveOn must be an ISO date or date-time",
  })
  .describe(DOCUMENT_ARCHIVE_ON_DESCRIPTION)

/** One pinned starting point, stored in space.json settings.startHere. */
export const StartHerePinSchema = z.object({
  path: z.string().min(1).max(4096),
  note: z.string().max(200).optional(),
})

export type StartHerePin = z.infer<typeof StartHerePinSchema>

/** A pin resolved against the current documents, following renames. */
export const ResolvedStartHerePinSchema = StartHerePinSchema.extend({
  status: z.enum(["active", "archived", "missing"]),
  title: z.string().optional(),
  format: DocumentFormatClaimSchema.optional(),
})

export type ResolvedStartHerePin = z.infer<typeof ResolvedStartHerePinSchema>
