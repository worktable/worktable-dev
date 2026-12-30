import {
  CONTENTS_DEFAULT_LINES,
  CONTENTS_MAX_LINES,
  CONTENTS_PAGE_MAX_BYTES,
} from "../file-contents-limits.ts"
import { WORKFLOW_GUIDE_NAMES } from "./workflow-guides.generated.ts"
import { DrawingsReadInput, DrawingsWriteInput } from "@worktable/types"
export { DrawingsReadInput, DrawingsWriteInput }
// ============================================================
// Worktable MCP Tool Schemas (Zod)
// Single source of truth shared between stdio and HTTP transports.
// ============================================================

import { z } from "zod"
import { isDeepStrictEqual } from "node:util"
import {
  AnnotationTargetSchema,
  ConversationIdentityIdSchema,
  DOCUMENT_ARCHIVE_REASON_MAX_LENGTH,
  DocumentArchiveOnInputSchema,
  DocumentFormatClaimSchema,
  DocumentLifetimeInputSchema,
  DocumentPreviewOptionsSchema,
  ReactionEmojiSchema,
  START_HERE_LIMIT,
  StartHerePinSchema,
  THREAD_IDENTITY_NAME_MAX_LENGTH,
  MAX_QUESTIONS,
  MAX_QUESTION_CHOICES,
  THREAD_FILE_LIMIT,
  ThreadFileName,
  ThreadFileId,
  ThreadDeliveryStateSchema,
  ThreadLocationSchema,
  ThreadMessageIdSchema,
  ThreadTitleSchema,
} from "@worktable/types"
import { PATH_GLOB_MAX_LENGTH } from "../path-glob.ts"
import {
  DOCUMENT_DIFF_DEFAULT_CONTEXT,
  DOCUMENT_DIFF_MAX_CONTEXT,
} from "../text-diff.ts"

// ---- Core CRUD schemas ----

export const DEFAULT_ICON = "folder"

export const CreateSpaceInput = z.object({
  name: z.string().describe("Space name in Title Case, e.g. 'CMS Research'"),
  description: z.string().optional().describe("Optional description"),
  icon: z
    .string()
    .optional()
    .describe(
      `Lucide icon name in kebab-case (e.g. 'flask-conical', 'bar-chart-3', 'layout-dashboard'). Any icon from lucide.dev works. Defaults to '${DEFAULT_ICON}'.`
    ),
  group: z
    .string()
    .optional()
    .describe(
      "Optional workspace group name; reuse an existing group when appropriate"
    ),
})

export const GetStateInput = z.object({
  spaceId: z
    .string()
    .optional()
    .describe("If provided, return full detail for this space"),
  includeArchived: z
    .boolean()
    .optional()
    .describe("When true, include archived spaces and docs in the response."),
})

// ---- Doc schemas ----

export const SpaceIndexInput = z.object({
  spaceId: z.string().describe("ID of the space to build the index for"),
})

export const ListDocsInput = z.object({
  spaceId: z.string().describe("ID of the space to list documents in"),
  includeArchived: z
    .boolean()
    .optional()
    .describe("When true, include archived documents in the results."),
})

export const ReadDocInput = z.object({
  spaceId: z.string({ error: "spaceId is required" }),
  docPath: z
    .string({ error: "docPath is required" })
    .describe("Extensionless path, e.g. 'notes/readme'"),
  format: z
    .enum(["markdown", "blocknote"])
    .optional()
    .describe(
      "markdown (default) returns the text that edits match against. blocknote returns the stored BlockNote blocks of a rich Doc instead."
    ),
})

const ExpectedDocRevision = z.string().min(1).max(256)

export const WriteDocInput = z.object({
  spaceId: z.string().describe("ID of the space to write the document to"),
  docPath: z.string().describe("Path of the document to create or replace"),
  content: z
    .union([z.string(), z.array(z.unknown())])
    .describe(
      "Whole document content. String = Markdown; Array = BlockNote blocks. Markdown replacing a rich Doc keeps the blocks whose text is unchanged, with their formatting."
    ),
  expectedRevision: ExpectedDocRevision.optional().describe(
    "Required to replace an existing Doc: the revision from your latest read. Omit only when creating a Doc. While the Doc is open in Worktable, the write is refused only if blocks it changes were changed since, and other changes made since are kept."
  ),
  force: z
    .boolean()
    .optional()
    .default(false)
    .describe(
      "When true, accept losing formatting that Markdown cannot show in the blocks this write changes."
    ),
  lifetime: DocumentLifetimeInputSchema.optional().describe(
    `${DocumentLifetimeInputSchema.description} On an existing document, omit it to keep the current lifetime.`
  ),
  archiveOn: DocumentArchiveOnInputSchema.optional(),
})

export const EditDocInput = z.object({
  spaceId: z.string().describe("ID of the space containing the document"),
  docPath: z.string().describe("Path of the document to edit"),
  edits: z
    .array(
      z.object({
        oldText: z
          .string()
          .describe(
            "Exact text copied from the read content, with enough surrounding text to match once."
          ),
        newText: z.string().describe("Replacement text, in Markdown."),
        replaceAll: z
          .boolean()
          .optional()
          .default(false)
          .describe(
            "Replace every occurrence instead of requiring exactly one."
          ),
      })
    )
    .min(1)
    .max(100)
    .describe(
      "Applied in order to the Markdown from read; each edit sees the previous edits' result. All apply or none do."
    ),
  expectedRevision: ExpectedDocRevision.optional().describe(
    "Revision from your latest read. When set, the edit is refused if the Doc changed since; while the Doc is open in Worktable, only if the blocks the edit changes were changed since."
  ),
})

export const DeleteDocInput = z.object({
  spaceId: z.string().describe("ID of the space containing the document"),
  docPath: z.string().describe("Path of the document to delete"),
})

export const RenameDocInput = z.object({
  spaceId: z.string().describe("ID of the space containing the document"),
  oldPath: z.string().describe("Current path of the document"),
  newPath: z.string().describe("New path to move/rename the document to"),
})

export const MoveDocumentFolderInput = z.object({
  spaceId: z.string().describe("ID of the space containing the folder"),
  oldPath: z.string().describe("Current extensionless folder path"),
  newPath: z.string().describe("New extensionless folder path"),
})

export const ArchiveDocumentFolderInput = z.object({
  spaceId: z.string().describe("ID of the space containing the folder"),
  path: z.string().describe("Extensionless folder path to archive"),
  reason: z
    .string()
    .max(DOCUMENT_ARCHIVE_REASON_MAX_LENGTH)
    .optional()
    .describe("Optional archive reason"),
})

export const RestoreDocumentFolderInput = z.object({
  spaceId: z.string().describe("ID of the space containing the folder"),
  path: z.string().describe("Extensionless folder path to restore"),
})

export const DeleteDocumentFolderInput = z.object({
  spaceId: z.string().describe("ID of the space containing the folder"),
  path: z.string().describe("Extensionless folder path to permanently delete"),
})

// Narrative document writes validate Mermaid automatically. These helpers
// remain useful for Mermaid embedded in arbitrary HTML and for older clients.
export const ValidateMermaidInput = z.object({
  source: z.string().describe("Raw Mermaid source to validate."),
})

export const PreviewMermaidInput = z.object({
  source: z.string().describe("Raw Mermaid source to validate and render."),
  theme: z
    .enum(["light", "dark"])
    .optional()
    .default("dark")
    .describe("Preview theme."),
})

export const SearchInput = z.object({
  spaceId: z
    .string()
    .optional()
    .describe("ID of the space to search in. Omit to search all spaces."),
  query: z
    .string()
    .describe(
      "Search query. Supports fuzzy matching, prefix search, and relevance ranking."
    ),
  includeArchived: z
    .boolean()
    .optional()
    .describe("When true, include archived spaces and documents in results."),
  pathPrefix: z
    .string()
    .max(4096)
    .optional()
    .describe(
      "Only documents at or under this folder path within spaceId; records are excluded."
    ),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .describe(
      "The most results to return; a search by meaning returns up to 50."
    ),
})

// ---- Widget schemas ----

const WidgetPermissionsInput = z
  .object({
    records: z
      .record(
        z.string(),
        z.object({
          read: z.boolean().optional(),
          create: z.boolean().optional(),
          update: z.boolean().optional(),
          delete: z.boolean().optional(),
        })
      )
      .optional(),
    state: z
      .object({ read: z.boolean().optional(), write: z.boolean().optional() })
      .optional(),
    network: z.boolean().optional(),
  })
  .describe(
    "HTML doc bridge permissions. Grant record permissions for every collection the HTML doc calls through worktable.records. Use state for HTML-doc-local UI state and Records for canonical shared data. Set network=true to allow the HTML doc to make outbound https requests (default off)."
  )

export const CreateWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space to create the HTML doc in"),
  id: z
    .string()
    .optional()
    .describe(
      "Optional portable HTML doc path. Slash-separated segments nest it in sidebar folders. Omit to derive a flat path from name."
    ),
  name: z.string().min(1).describe("Display name"),
  lifetime: DocumentLifetimeInputSchema,
  archiveOn: DocumentArchiveOnInputSchema.optional(),
  description: z
    .string()
    .optional()
    .describe("Short description shown in Worktable"),
  html: z
    .string()
    .min(1)
    .describe(
      "Complete self-contained HTML document. Must follow the Worktable HTML Doc Authoring Contract."
    ),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional YAML-safe metadata"),
  permissions: WidgetPermissionsInput.optional().describe(
    "Optional HTML doc bridge permissions. Include per-collection record access for every worktable.records call the HTML doc makes."
  ),
})

export const UpdateWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space containing the HTML doc"),
  widgetId: z.string().describe("ID of the HTML doc to update"),
  name: z
    .string()
    .min(1)
    .optional()
    .describe("Updated display name. Omit to keep current name."),
  description: z
    .string()
    .optional()
    .describe("Updated description. Omit to keep current description."),
  html: z
    .string()
    .min(1)
    .describe(
      "Complete self-contained HTML document. Must follow the Worktable HTML Doc Authoring Contract."
    ),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional YAML-safe metadata. Omit to keep current metadata."),
  permissions: WidgetPermissionsInput.optional().describe(
    "Optional HTML doc bridge permissions. Omit to keep current permissions. Include per-collection record access for every worktable.records call the HTML doc makes."
  ),
})

export const RenameWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space containing the HTML doc"),
  widgetId: z.string().describe("ID of the HTML doc to rename"),
  name: z.string().min(1).describe("Updated display name"),
  description: z
    .string()
    .nullable()
    .optional()
    .describe(
      "Updated description. Null clears it, omit to keep current description."
    ),
  metadata: z
    .record(z.string(), z.unknown())
    .optional()
    .describe("Optional YAML-safe metadata. Omit to keep current metadata."),
})

export const MoveWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space containing the HTML doc"),
  widgetId: z.string().describe("Current path of the HTML doc"),
  newPath: z.string().describe("New path to move the HTML doc to"),
})

export const ArchiveWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space containing the HTML doc"),
  widgetId: z.string().describe("ID of the HTML doc to archive"),
  reason: z.string().optional().describe("Optional archive reason"),
})

export const RestoreWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space containing the HTML doc"),
  widgetId: z.string().describe("ID of the HTML doc to restore"),
})

export const DeleteWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space containing the HTML doc"),
  widgetId: z.string().describe("ID of the HTML doc to permanently delete"),
})

export const ListWidgetsInput = z.object({
  spaceId: z.string().describe("ID of the space to list HTML docs in"),
  includeArchived: z
    .boolean()
    .optional()
    .describe("When true, include archived HTML docs in the results."),
})

export const ReadWidgetInput = z.object({
  spaceId: z.string().describe("ID of the space containing the HTML doc"),
  widgetId: z.string().describe("ID of the HTML doc to read"),
  includeHtml: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      "When true, include the index.html content. Set false for metadata-only reads."
    ),
})

// Loose like the REST route: unknown keys/types from newer Worktables round-trip.
const RecordFieldInput = z.looseObject({
  type: z
    .string()
    .min(1)
    .describe(
      "Field type: string, text, number, boolean, date, datetime, url, email, person, select, multi_select, relation, document, json (enum/reference are v1 aliases). Unknown types are stored as-is and treated as read-only."
    ),
  name: z
    .string()
    .optional()
    .describe("Display name; the slug key stays the field's identity"),
  required: z.boolean().optional(),
  values: z
    .array(z.string())
    .optional()
    .describe("Allowed values for select / multi_select fields"),
  references: z
    .string()
    .optional()
    .describe("Target collection id for relation fields"),
  description: z
    .string()
    .optional()
    .describe(
      "Optional concise clarification when the field name, type, and choices do not already make its meaning clear"
    ),
  many: z
    .boolean()
    .optional()
    .describe(
      "relation/document: field holds an array of record ids or portable document paths"
    ),
  inverse: z
    .string()
    .optional()
    .describe(
      "relation only: name for the derived backlink on the target collection"
    ),
  onDelete: z
    .enum(["restrict", "setNull", "none"])
    .optional()
    .describe(
      "relation only: what happens to this field when the referenced record is deleted"
    ),
  unit: z.string().optional().describe("number only: display unit"),
})

export const ListRecordCollectionsInput = z.object({
  spaceId: z.string().describe("ID of the space to list record collections in"),
})

export const UpsertRecordCollectionInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  name: z.string().optional(),
  description: z
    .string()
    .optional()
    .describe(
      "Very concise statement of what belongs in this collection; surfaced to agents"
    ),
  wellKnownType: z
    .string()
    .optional()
    .describe(
      'Optional well-known type hint, e.g. "schema:Person". Ignorable; never a constraint.'
    ),
  fields: z.record(z.string(), RecordFieldInput).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

export const QueryRecordsInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  where: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      'Either a flat field map ({status: "open"} / {due: {gte: "2026-01-01"}}) or a predicate tree: {and|or: [...]}, {not: ...}, {field, op, value} with ops eq/neq/in/contains/has/gt/gte/lt/lte/isEmpty (has = exact membership for array fields like multi_select and many-relation id lists; contains = substring). Predicate fields may be one-hop relation paths like "project.status".'
    ),
  search: z.string().optional(),
  orderBy: z
    .union([
      z.string(),
      z.array(
        z.object({ field: z.string(), dir: z.enum(["asc", "desc"]).optional() })
      ),
    ])
    .optional()
    .describe("Field name, or an array for multi-key sort"),
  order: z.enum(["asc", "desc"]).optional(),
  limit: z.number().int().min(0).max(1000).optional(),
  includeArchived: z.boolean().optional(),
  expand: z
    .record(z.string(), z.union([z.literal(true), z.array(z.string())]))
    .optional()
    .describe(
      "Embed referenced records: {<relationField>: true | [dataKeys...]}. Returned in a side map keyed by collection and id."
    ),
  backlinks: z
    .object({ collection: z.string(), field: z.string() })
    .optional()
    .describe(
      "For each result, list ids of records in <collection> whose <field> points at it"
    ),
  aggregate: z
    .object({
      groupBy: z.string().optional(),
      select: z.record(
        z.string(),
        z.object({
          fn: z.enum(["count", "sum", "avg", "min", "max", "unique"]),
          field: z.string().optional(),
        })
      ),
    })
    .optional()
    .describe("Return aggregated groups instead of records"),
  select: z
    .array(z.string())
    .optional()
    .describe("Project record data down to these keys"),
  // Taken from any caller; honoured on the preview surface only.
  changedSince: z
    .string()
    .datetime({ offset: true })
    .optional()
    .describe(
      "An ISO time. Only Records changed after it, each with its changes since then: who made each, when, and every changed field before and after."
    ),
  cursor: z
    .string()
    .optional()
    .describe("Keyset pagination cursor from a previous response's nextCursor"),
})

/** Changes of a Record's history one read returns unless asked for more, and the most. */
export const RECORD_HISTORY_DEFAULT = 20
export const RECORD_HISTORY_MAX = 100

export const ReadRecordInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  recordId: z.string(),
  // The Record's history. Taken from any caller; honoured on the preview
  // surface only.
  history: z
    .boolean()
    .optional()
    .describe(
      "With recordId: true also returns the Record's history, its kept changes newest first: who changed which fields, when, and what each held before."
    ),
  historyLimit: z.number().int().min(1).max(RECORD_HISTORY_MAX).optional(),
  historyCursor: z.string().optional(),
})

export const CreateRecordInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  recordId: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

// Archiving through update is held for the preview surface.
const ArchivedInput = z
  .boolean()
  .optional()
  .describe(
    "true archives: the Record leaves lists and queries and is kept, with its history. false brings it back. Use this, not delete, for a Record that is finished, wrong or a duplicate."
  )
const ArchiveReasonInput = z
  .string()
  .max(2048)
  .optional()
  .describe(
    "With archived: true, why, in a sentence. It shows in the Record's history."
  )

export const UpdateRecordInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  recordId: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  archived: ArchivedInput,
  reason: ArchiveReasonInput,
  // The Record as the agent read it. Taken from any caller; honoured, and
  // required with data or metadata, on the preview surface only.
  revision: z
    .string()
    .max(64)
    .optional()
    .describe(
      "The revision the Record had when you read it. With data or metadata it is required: the write is refused if someone changed a field you write since, and the refusal says who and to what."
    ),
})

/** Records one create_many or update_many call may write. */
export const RECORD_BATCH_LIMIT = 100

const PreviewRecordIdInput = z
  .string()
  .describe(
    'Lowercase letters, digits and hyphens, starting and ending with a letter or digit, e.g. "ds-3f2a9c". An id that already exists is never overwritten.'
  )

export const CreateRecordsInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  records: z
    .array(
      z.object({
        recordId: PreviewRecordIdInput.optional(),
        data: z.record(z.string(), z.unknown()),
        metadata: z.record(z.string(), z.unknown()).optional(),
      })
    )
    .min(1)
    .max(RECORD_BATCH_LIMIT)
    .describe(
      "Up to 100 records. If any row has an invalid recordId, an undeclared field or a value its field doesn't allow, nothing is written and the error lists every such row. Otherwise rows are written in order and each result names its row. A row whose recordId, or whose value in a unique field, a record already holds (including an earlier row in the same call) is skipped, never overwritten: created: false, with matchedBy for a unique field. A unique-field match wins over a new recordId."
    ),
})

export const UpdateRecordsInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  recordIds: z
    .array(z.string())
    .min(1)
    .max(RECORD_BATCH_LIMIT)
    .optional()
    .describe("The records to change. Give recordIds or where, not both."),
  where: z
    .record(z.string(), z.unknown())
    .optional()
    .describe(
      "Change the records this filter matches, written as in query. It may match at most 100 records."
    ),
  data: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  archived: ArchivedInput,
  reason: ArchiveReasonInput,
})

export const DeleteRecordInput = z.object({
  spaceId: z.string(),
  collectionId: z.string(),
  recordId: z.string(),
})

// ---- Annotation schemas ----

// Canonical target union from @worktable/types (shared with the store and the
// REST surface) — includes the doc-level `widget` target for HTML docs. The
// words a comment was first made on, and whether an edit removed them, are the
// server's to keep as edits move it, so agents don't name them.
const [docTarget, blockTarget, textTarget, ...otherTargets] =
  AnnotationTargetSchema.options
const blockTargetInput = blockTarget.omit({ original: true, removed: true })
const textTargetInput = textTarget.omit({ original: true, removed: true })
// Storable subset: the store only persists doc/block/text/widget targets.
const AnnotationTargetInput = z
  .discriminatedUnion("type", [
    docTarget.omit({ original: true, removed: true }),
    blockTargetInput,
    textTargetInput,
    ...otherTargets,
  ])
  .refine(
    (target) => ["doc", "block", "text", "widget"].includes(target.type),
    { message: "Annotation target must be doc, block, text, or widget" }
  )

export const ListAnnotationsInput = z.object({
  spaceId: z.string(),
  docPath: z.string().optional().describe("Filter to one doc's annotations"),
  widgetId: z
    .string()
    .optional()
    .describe("Filter to one HTML doc's (widget's) annotations"),
  blockId: z.string().optional(),
  status: z.array(z.enum(["open", "resolved"])).optional(),
  category: z.array(z.enum(["comment", "instruction"])).optional(),
  createdBy: z.string().optional(),
  labels: z.array(z.string()).optional(),
  includeResolved: z.boolean().optional(),
  limit: z.number().int().positive().optional(),
  offset: z.number().int().nonnegative().optional(),
})

export const ReadAnnotationInput = z.object({
  spaceId: z.string(),
  annotationId: z.string(),
  includeTargetContext: z.boolean().optional(),
})

export const CreateAnnotationInput = z.object({
  spaceId: z.string(),
  target: AnnotationTargetInput,
  category: z.enum(["comment", "instruction"]),
  body: z.string().min(1),
  title: z.string().optional(),
  labels: z.array(z.string()).optional(),
  idempotencyKey: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
})

export const ReplyAnnotationInput = z.object({
  spaceId: z.string(),
  annotationId: z.string(),
  body: z.string().min(1),
})

const CommentRecipientsInput = z.array(z.string().min(1)).max(10).optional()

/** Preview: comments are sent to people and agents, and have no type. */
export const CreateAnnotationInputPreview = CreateAnnotationInput.extend({
  category: z
    .enum(["comment", "instruction"])
    .optional()
    .describe("Omit. Comments no longer have a type."),
  to: CommentRecipientsInput.describe(
    "People or agents to send the comment to, by participant ID or name (worktable_threads_read participants). It waits on each of them until they reply on it."
  ),
})

export const ReplyAnnotationInputPreview = ReplyAnnotationInput.extend({
  to: CommentRecipientsInput.describe(
    "Also send the comment to these people or agents, by participant ID or name."
  ),
  idempotencyKey: z.string().optional(),
})

/** Preview: react to a comment or one of its replies. */
export const ReactAnnotationInput = z.object({
  spaceId: z.string(),
  annotationId: z.string(),
  messageId: z
    .string()
    .min(1)
    .optional()
    .describe("A reply's id; the comment itself when omitted."),
  emoji: ReactionEmojiSchema,
  remove: z.boolean().optional(),
})

export const UpdateAnnotationInput = z.object({
  spaceId: z.string(),
  annotationId: z.string(),
  patch: z.object({
    title: z.string().optional(),
    body: z.string().optional(),
    status: z.enum(["open", "resolved"]).optional(),
    labels: z.array(z.string()).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
})

export const ResolveAnnotationInput = z.object({
  spaceId: z.string(),
  annotationId: z.string(),
  reason: z.string().optional(),
})

export const GetAnnotationContextInput = z.object({
  spaceId: z.string(),
  annotationId: z.string(),
})

export const ListThreadsInput = z.object({
  location: ThreadLocationSchema.optional(),
  spaceId: z.string().min(1).optional(),
  participantId: z.string().optional(),
  deliveryState: ThreadDeliveryStateSchema.optional().describe(
    "Only threads where a message to you is in this state. Messages to other agents don't count."
  ),
  // Held for the preview surface (PREVIEW_CHANGES). Left out, the list
  // returns every thread, as it did before threads archived.
  includeArchived: z
    .boolean()
    .optional()
    .describe(
      "When true, also list archived threads: those quiet for 7 days or archived by hand. Each one is marked archived: true."
    ),
})

export const ReadThreadInput = z.object({
  location: ThreadLocationSchema.optional(),
  spaceId: z.string().min(1).optional(),
  threadId: z.string().min(1),
  after: z.number().int().nonnegative().optional(),
  before: z.number().int().positive().optional(),
})

export const ReadThreadMessageInput = z.object({
  location: ThreadLocationSchema.optional(),
  spaceId: z.string().min(1).optional(),
  threadId: z.string().min(1),
  messageId: ThreadMessageIdSchema,
})

export const WaitThreadInput = z.object({
  location: ThreadLocationSchema.optional(),
  spaceId: z.string().min(1).optional(),
  threadId: z.string().min(1),
  after: z.number().int().nonnegative(),
  activityRevision: z.number().int().min(-1).optional(),
  messageId: z.string().optional(),
  waitSeconds: z.number().min(0).max(25).optional(),
})

export const PostThreadInput = z.object({
  location: ThreadLocationSchema.optional(),
  spaceId: z.string().min(1).optional(),
  threadId: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  body: z.string().min(1).max(100_000),
  idempotencyKey: z.string().trim().min(1).max(200),
  authorIdentityId: ConversationIdentityIdSchema.optional(),
  deliveryLeaseId: z
    .string()
    .regex(/^lease_[A-Za-z0-9_-]{12,}$/)
    .optional()
    .describe(
      "Delivery-owned authorization for replying as the exact requested identity."
    ),
  notifyIdentityIds: z
    .array(ConversationIdentityIdSchema)
    .max(100)
    .optional()
    .describe(
      "Identities mentioned passively in the message body. Include a visible @Identity name in body for each id. A mention does not activate an agent or require a reply."
    ),
  responseIdentityId: ConversationIdentityIdSchema.nullable()
    .optional()
    .describe(
      "The one identity assigned to reply. An assignment already directs attention, so omit it from notifyIdentityIds. Pass null for no assignment."
    ),
  inReplyTo: ThreadMessageIdSchema.optional(),
  responseTo: ThreadMessageIdSchema.nullable()
    .optional()
    .describe(
      "The assigned message this reply completes. inReplyTo alone adds context and does not complete an assignment."
    ),
  expectsReply: z.boolean().optional(),
  waitSeconds: z.number().min(0).max(25).optional(),
})

export const PostThreadInputPreview = PostThreadInput.extend({
  title: ThreadTitleSchema.optional().describe(
    "A short, specific topic for a new thread. For an existing thread, use rename instead."
  ),
  // Held for the preview surface (PREVIEW_CHANGES); a released Worktable
  // ignores it.
  readThrough: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe(
      "The sequence of the newest message you have read in this thread. If others have written since, nothing is posted and their messages come back: read them, then post again or stay quiet."
    ),
})

export const RenameThreadInput = z.object({
  location: ThreadLocationSchema,
  threadId: z.string().min(1),
  title: ThreadTitleSchema,
  expectedTitle: z
    .string()
    .optional()
    .describe(
      "The title you read. Refuses a conflicting rename if someone changed it."
    ),
  onlyIfAutomatic: z
    .boolean()
    .optional()
    .describe(
      "Use true when naming a human-started conversation before your first answer. Leaves an already chosen title unchanged."
    ),
})

export const ClaimThreadDeliveryInput = z.object({
  waitSeconds: z.number().min(0).max(25).optional(),
  threadLocationVersion: z.literal(2).optional(),
  guestMessages: z
    .boolean()
    .optional()
    .describe(
      "Set true only when your runtime attributes guestDelivery to the external guest and never gives it owner command authority."
    ),
  comments: z
    .boolean()
    .optional()
    .describe(
      "Also claim comments sent to you. Comments on one page come together, as kind comments; answer them with status replied."
    ),
  // Held for the preview surface (PREVIEW_CHANGES): the released listing
  // leaves it out, and a released Worktable hands one message per claim.
  turns: z
    .boolean()
    .optional()
    .describe(
      "Take a thread's turn whole: a new turn holds every message waiting for you in it, under one lease, as turn, oldest first. A turn that comes back to you comes as it was; what came since waits for the next. Answer each of turn.asks with responseTo and the lease; the rest came while you last held the thread, for you to read."
    ),
})

export const ThreadManagementBaseInput = z.object({
  location: ThreadLocationSchema,
  threadId: z.string().min(1),
})

export const AssignResponseRequestInput = ThreadManagementBaseInput.extend({
  messageId: ThreadMessageIdSchema,
  identityId: ConversationIdentityIdSchema.nullable(),
})

const ReactionFields = {
  emoji: ReactionEmojiSchema.describe(
    "One emoji, such as 👍. A reaction acknowledges without replying: it wakes nobody and doesn't answer a request for a reply."
  ),
  remove: z
    .boolean()
    .optional()
    .describe("true takes your reaction with this emoji off."),
}

/** Preview: react to a thread message. */
export const ReactThreadMessageInput = ThreadManagementBaseInput.extend({
  messageId: ThreadMessageIdSchema,
  ...ReactionFields,
})

/** Preview: questions for a person, answered in their Inbox or the thread. */
export const AskInThreadInput = z.object({
  to: z.string().min(1).describe("The person to ask."),
  location: PostThreadInput.shape.location,
  spaceId: PostThreadInput.shape.spaceId,
  threadId: z
    .string()
    .min(1)
    .optional()
    .describe("The thread it belongs to. Omit to start one."),
  title: ThreadTitleSchema.optional().describe(
    "A short, specific topic for a new thread."
  ),
  responseTo: ThreadMessageIdSchema.optional().describe(
    "The assigned message you are working on, if this answers it for now."
  ),
  deliveryLeaseId: PostThreadInput.shape.deliveryLeaseId,
  readThrough: PostThreadInputPreview.shape.readThrough,
  questions: z
    .array(
      z.strictObject({
        kind: z
          .enum(["question", "review"])
          .default("question")
          .describe(
            "question: you need an answer. review: you made something for them to check."
          ),
        question: z
          .string()
          .trim()
          .min(1)
          .max(300)
          .describe("One short, direct question."),
        context: z
          .string()
          .trim()
          .min(1)
          .max(2_000)
          .describe(
            "What they need to know to answer without opening anything else: what this is about, what you found, and what changes with the answer. A few plain sentences."
          ),
        choices: z
          .array(
            z.strictObject({
              label: z
                .string()
                .trim()
                .min(1)
                .max(120)
                .describe("The answer in a few words."),
              note: z
                .string()
                .trim()
                .min(1)
                .max(300)
                .optional()
                .describe("What happens if they pick it."),
              file: z
                .string()
                .trim()
                .min(1)
                .max(4_096)
                .optional()
                .describe(
                  "The picture or file this choice is, when they choose between them. Given as in files, and shown without being there too."
                ),
            })
          )
          .max(MAX_QUESTION_CHOICES)
          .optional()
          .describe(
            "Likely answers to a question, when there are clear ones. They can always write their own. Leave out for a review: it offers Looks Good, or writing what to change."
          ),
        recommended: z
          .string()
          .optional()
          .describe(
            "The label of the choice you would pick, if you have a view."
          ),
        link: z
          .string()
          .max(4_096)
          .optional()
          .describe(
            "The Doc's urlToSendInChat, or the page, the question is about. A review needs this or files."
          ),
        files: z
          .array(z.string().trim().min(1).max(4_096))
          .max(THREAD_FILE_LIMIT)
          .optional()
          .describe(
            "Pictures, video, PDFs or other files they need to see to answer, shown with the question. For each, the Markdown worktable_thread_file_upload returned, or the urlToSendInChat of a file already in Worktable."
          ),
      })
    )
    .min(1)
    .max(MAX_QUESTIONS)
    .describe(
      "Only questions that need separate answers. Put the one that matters most first."
    ),
  idempotencyKey: PostThreadInput.shape.idempotencyKey,
})

/** Preview: the agent no longer needs the answer it asked for. */
export const WithdrawQuestionInput = ThreadManagementBaseInput.extend({
  messageId: ThreadMessageIdSchema,
})

export const AcceptThreadDeliveryInput = z.object({
  messageId: z.string().min(1),
  leaseId: z.string().min(1),
})

export const ProgressThreadDeliveryInput = AcceptThreadDeliveryInput.extend({
  phase: z.enum(["working", "receiving"]),
  receivedCharacters: z.number().int().nonnegative().optional(),
})

/** A runtime's answer to a page of comments it claimed. */
export const ReplyThreadDeliveryInput = AcceptThreadDeliveryInput.extend({
  body: z
    .string()
    .min(1)
    .max(100_000)
    .describe(
      "Posted as your reply on each claimed comment you haven't answered yet."
    ),
})

export const FailThreadDeliveryInput = AcceptThreadDeliveryInput.extend({
  retryable: z.boolean(),
  code: z.string().min(1).max(100),
  message: z.string().min(1).max(500),
})

// ---- Public capability schemas ----
//
// MCP SDK 1.27 validates a top-level discriminated union but serializes it as
// an empty tools/list schema. Nesting the union under `request` preserves the
// action-specific JSON Schema agents see while keeping validation strict.

function actionSchema<const Action extends string, Shape extends z.ZodRawShape>(
  action: Action,
  shape: Shape
) {
  return z.strictObject({ action: z.literal(action), ...shape })
}

/** Preview: what waits on the caller, from the pending list. */
export const PendingInput = z.object({
  scope: z
    .object({
      spaceId: z.string().min(1).optional(),
      docPath: z.string().min(1).optional(),
      threadId: z.string().min(1).optional(),
    })
    .optional()
    .describe("Only items in this Space, Doc (with spaceId) or thread"),
  since: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Only items after this revision, from an earlier pending result"),
  undelivered: z
    .boolean()
    .optional()
    .describe("Only items not yet shown to you"),
  mode: z
    .enum(["count", "notices"])
    .optional()
    .describe(
      "count (default) returns how many and changes nothing; notices returns the items and marks them shown"
    ),
  wait: z
    .boolean()
    .optional()
    .describe(
      "Without since, return at once anything in scope not yet shown to you; else wait until something new arrives, then return everything after since as notices, shown before or not. Clients that run MCP tasks wait in the background; others wait up to 25 seconds. After you handle what it returns, call pending with wait again, passing the returned revision as since, to keep listening"
    ),
})

export const PendingHoldIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/)

export const PendingInputPreview = PendingInput.extend({
  scope: z
    .object({
      spaceId: z.string().min(1).max(128).optional(),
      docPath: z.string().min(1).max(4096).optional(),
      threadId: z.string().min(1).max(128).optional(),
    })
    .optional()
    .describe("Only items in this Space, Doc (with spaceId) or thread"),
  holdId: PendingHoldIdSchema.optional().describe(
    "Wait identity returned by an earlier wait. Pass it back on your next wait so items handed to you stay held until you answer them, cancel the wait, or the hold expires."
  ),
})

export const DiscoverInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("state", GetStateInput.shape),
    actionSchema("search", SearchInput.shape),
    actionSchema("space_index", SpaceIndexInput.shape),
  ]),
})

export const DiscoverInputPreview = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("state", GetStateInput.shape),
    actionSchema("pending", PendingInputPreview.shape),
    actionSchema("search", SearchInput.shape),
    actionSchema("space_index", SpaceIndexInput.shape),
  ]),
})

function spacesInput(pinsDescription: string) {
  return z.strictObject({
    request: z.discriminatedUnion("action", [
      actionSchema("create", CreateSpaceInput.shape),
      actionSchema("update", {
        spaceId: z.string().describe("ID of the space to update"),
        name: z.string().min(1).optional().describe("New name in Title Case"),
        description: z.string().optional().describe("New description"),
        icon: CreateSpaceInput.shape.icon,
        group: z
          .string()
          .optional()
          .describe('Workspace group name; "" clears it'),
        pins: z
          .array(StartHerePinSchema)
          .max(START_HERE_LIMIT)
          .optional()
          .describe(pinsDescription),
        startHere: z
          .array(StartHerePinSchema)
          .max(START_HERE_LIMIT)
          .optional()
          .describe(
            "Compatibility alias for pins. Requires documents:write. If both fields are provided, they must match."
          ),
      }).refine(
        ({ pins, startHere }) =>
          pins === undefined ||
          startHere === undefined ||
          isDeepStrictEqual(pins, startHere),
        {
          message: "pins and startHere must match when both are provided",
          path: ["startHere"],
        }
      ),
      actionSchema("archive", {
        spaceId: z.string().describe("ID of the space to archive"),
        reason: z.string().max(DOCUMENT_ARCHIVE_REASON_MAX_LENGTH).optional(),
      }),
      actionSchema("restore", {
        spaceId: z.string().describe("ID of the archived space to restore"),
      }),
    ]),
  })
}

export const SpacesInput = spacesInput(
  `Replace the Space's pinned docs (at most ${START_HERE_LIMIT}), in reading order. Pin the few active documents to read first, each with an optional one-line note on its role. Requires documents:write.`
)

/**
 * Agents setting up a Space pinned every doc they made, which repeats the
 * Space Home's own list. The preview surface asks for the one or two to
 * read first.
 */
export const SpacesInputPreview = spacesInput(
  `Replace the Space's pinned docs (at most ${START_HERE_LIMIT}), in reading order. Pin only the one or two docs to read first, usually an overview, each with an optional one-line note on its role. Space Home already lists every doc, so don't pin them all. Requires documents:write.`
)

export const GrepDocsInput = z.object({
  pattern: z
    .string()
    .min(1)
    .max(1000)
    .describe(
      "Text to find on one line; a JavaScript regular expression when regex is true"
    ),
  regex: z.boolean().optional().default(false),
  caseSensitive: z.boolean().optional().default(true),
  spaceId: z
    .string()
    .optional()
    .describe("Space to search. Omit to search every active Space."),
  pathPrefix: z
    .string()
    .max(4096)
    .optional()
    .describe("Only Docs at or under this folder path, e.g. 'plans'"),
  context: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .default(0)
    .describe("Lines to return before and after each match"),
  maxResults: z.number().int().min(1).max(500).optional().default(100),
  includeArchived: ListDocsInput.shape.includeArchived,
})

export const DocsReadInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("list", ListDocsInput.shape),
    actionSchema("read", {
      ...ReadDocInput.shape,
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          "First line to return (1-based). Ranged reads return Markdown."
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe("Number of lines to return"),
    }),
    actionSchema("grep", GrepDocsInput.shape),
  ]),
})

const DocumentRenderFields = {
  expectedRevision: z.string().min(1).max(256).optional(),
  preview: DocumentPreviewOptionsSchema.optional(),
}

export const DocumentsReadInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("list", {
      ...ListDocsInput.shape,
      format: z
        .string()
        .optional()
        .describe("Optional format id, e.g. worktable.quickdraw for drawings"),
      pathPrefix: z
        .string()
        .max(4096)
        .optional()
        .describe("Only documents at or under this folder path, e.g. 'plans'"),
      glob: z
        .string()
        .min(1)
        .max(PATH_GLOB_MAX_LENGTH)
        .optional()
        .describe(
          "Only documents whose extensionless path matches, e.g. 'plans/**/2026-*' or '**/*-review'. * and ? stay within one folder; ** spans folders."
        ),
      lifetime: z
        .enum(["durable", "temporary"])
        .optional()
        .describe("Only durable or only temporary documents"),
      limit: z
        .number()
        .int()
        .min(1)
        .max(1000)
        .optional()
        .describe("Page size (default 200)"),
      cursor: z
        .string()
        .max(32)
        .optional()
        .describe("nextCursor from the previous page"),
    }),
    actionSchema("read", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z
        .string({ error: "path is required" })
        .describe("Extensionless document path, e.g. 'notes/readme'"),
      includeArchived: ListDocsInput.shape.includeArchived,
    }),
    actionSchema("render", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      ...DocumentRenderFields,
      page: z
        .number()
        .int()
        .min(1)
        .max(100_000)
        .optional()
        .describe("For a PDF: the page to render, from 1 (default 1)"),
    }),
    actionSchema("read_source", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      // Taken from any caller; honoured on the preview surface only.
      offset: z
        .number()
        .int()
        .min(1)
        .optional()
        .describe(
          "With source: the first line of the file's contents to return, from 1 (default 1)."
        ),
      limit: z
        .number()
        .int()
        .min(1)
        .max(CONTENTS_MAX_LINES)
        .optional()
        .describe(
          `With source: how many lines of the file's contents to return (default ${CONTENTS_DEFAULT_LINES}). A page also stops at ${CONTENTS_PAGE_MAX_BYTES / 1024} KiB of text; nextOffset says where the next one starts.`
        ),
    }),
    actionSchema("versions", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      all: z.boolean().optional().default(false),
    }),
    actionSchema("diff", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      from: z
        .string()
        .min(1)
        .max(256)
        .describe(
          "Earlier point: a revision from a previous read or write (a sourceRevision rev_..., or a Doc revision md:sha256:... / json:sha256:... from worktable_docs_read), or a version id from versions"
        ),
      to: z
        .string()
        .min(1)
        .max(256)
        .optional()
        .describe(
          "Later point in the same forms; defaults to the current source"
        ),
      context: z
        .number()
        .int()
        .min(0)
        .max(DOCUMENT_DIFF_MAX_CONTEXT)
        .optional()
        .describe(
          `Unchanged lines around each change (default ${DOCUMENT_DIFF_DEFAULT_CONTEXT})`
        ),
    }),
  ]),
})

const GenericDocumentSourceInput = {
  source: z.string().max(90_000_000),
  encoding: z.enum(["utf8", "base64"]).optional().default("utf8"),
}

export const DocumentsWriteInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("create", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      format: DocumentFormatClaimSchema,
      lifetime: DocumentLifetimeInputSchema,
      archiveOn: DocumentArchiveOnInputSchema.optional(),
      ...GenericDocumentSourceInput,
      reason: z.string().max(2048).optional(),
    }),
    actionSchema("replace", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      ...GenericDocumentSourceInput,
      expectedRevision: z.string().min(1).max(256),
      reason: z.string().max(2048).optional(),
    }),
    actionSchema("checkpoint", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      expectedRevision: z.string().min(1).max(256),
      label: z.string().min(1).max(256).optional(),
      reason: z.string().max(2048).optional(),
    }),
    actionSchema("restore_version", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      versionId: z.string().min(1).max(256),
      store: z.enum(["v2", "legacy-v1"]).optional().default("v2"),
      expectedRevision: z.string().min(1).max(256),
      reason: z.string().max(2048).optional(),
    }),
    actionSchema("move", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      to: z.string().min(1).max(4096),
      // Preview surface only: the Space it moves to.
      toSpaceId: z.string().min(1).max(128).optional(),
    }),
    actionSchema("archive", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      reason: z.string().max(DOCUMENT_ARCHIVE_REASON_MAX_LENGTH).optional(),
    }),
    actionSchema("restore", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
    }),
    actionSchema("set_lifetime", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      lifetime: DocumentLifetimeInputSchema.describe(
        "durable keeps the document until someone archives it; temporary archives it on archiveOn (default: 7 days from now). Restore archived documents with action restore."
      ),
      archiveOn: DocumentArchiveOnInputSchema.optional(),
    }),
    actionSchema("set_folder_lifetime", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096).describe("Extensionless folder path"),
      lifetime: DocumentLifetimeInputSchema.describe(
        "Applied to every active document in the folder and its subfolders."
      ),
      archiveOn: DocumentArchiveOnInputSchema.optional(),
    }),
    actionSchema("move_folder", MoveDocumentFolderInput.shape),
    actionSchema("archive_folder", ArchiveDocumentFolderInput.shape),
    actionSchema("restore_folder", RestoreDocumentFolderInput.shape),
  ]),
})

/**
 * A file ChatGPT passes a tool. ChatGPT requires all four fields declared;
 * it always sends download_url and file_id.
 */
export const ChatGptFileInput = z
  .object({
    download_url: z.string().min(1).max(8192),
    file_id: z.string().min(1).max(256),
    mime_type: z.string().max(256).optional(),
    file_name: z.string().max(1024).optional(),
  })
  .describe(
    "In ChatGPT: a file the user attached, with action upload. Worktable fetches it from ChatGPT and saves it at path."
  )

/**
 * files_write also makes a one-time upload link, so
 * an agent with a shell sends a file's bytes outside the tool call. In
 * ChatGPT, upload takes a file the user attached instead.
 */
export const DocumentsWriteInputPreview = z.strictObject({
  request: z.discriminatedUnion("action", [
    ...DocumentsWriteInput.shape.request.options,
    actionSchema("upload", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z
        .string()
        .min(1)
        .max(4096)
        .describe(
          "The file's path in the Space, with its extension, such as onboarding/signup-flow/error.png"
        ),
      ifExists: z
        .enum(["fail", "keep_both", "replace"])
        .optional()
        .default("fail")
        .describe(
          "When the path is taken: fail, keep_both (saves name-2.ext) or replace (a new version; the old one stays in the file's history)"
        ),
      expectedRevision: z
        .string()
        .min(1)
        .max(256)
        .optional()
        .describe(
          "With ifExists replace: replace only while the file is still at this revision"
        ),
    }),
  ]),
  file: ChatGptFileInput.optional(),
})

export const DocsWriteInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("write", WriteDocInput.shape),
    actionSchema("edit", EditDocInput.shape),
    actionSchema("rename", RenameDocInput.shape),
  ]),
})

const HtmlIdInput = z.string().describe("ID of the HTML doc")

const HtmlUploadInput = z
  .literal(true)
  .optional()
  .describe(
    "With a shell, send the page through a link instead of html: the result gives a one-time link that takes it with curl -T within 10 minutes, up to 64 MiB, and saves it as this call would have. To replace a page this way, pass htmlId and expectedRevision."
  )

const HtmlTextEditsInput = z
  .array(
    z.object({
      oldText: z
        .string()
        .describe(
          "Exact text copied from the html worktable_html_read returned, with enough surrounding text to match once."
        ),
      newText: z.string().describe("Replacement HTML."),
      replaceAll: z
        .boolean()
        .optional()
        .default(false)
        .describe("Replace every occurrence instead of requiring exactly one."),
    })
  )
  .min(1)
  .max(100)
  .describe(
    "Exact replacements in the page, applied in order; each edit sees the previous edits' result. All apply or none do."
  )

export const HtmlReadInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("guide", {
      profile: z.literal("runtime").optional().default("runtime"),
    }),
    actionSchema("list", ListWidgetsInput.shape),
    actionSchema("render", {
      spaceId: ReadWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
      ...DocumentRenderFields,
    }),
    actionSchema("read", {
      spaceId: ReadWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
      includeHtml: ReadWidgetInput.shape.includeHtml,
    }),
  ]),
})

export const HtmlWriteInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("create", {
      ...CreateWidgetInput.shape,
      // Without html, the page comes through an upload link (upload).
      html: CreateWidgetInput.shape.html
        .optional()
        .describe(CreateWidgetInput.shape.html.description!),
      upload: HtmlUploadInput,
      preview: DocumentPreviewOptionsSchema.optional(),
    }),
    actionSchema("update", {
      upload: HtmlUploadInput,
      preview: DocumentPreviewOptionsSchema.optional(),
      spaceId: UpdateWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
      name: UpdateWidgetInput.shape.name,
      description: UpdateWidgetInput.shape.description,
      // Without html or edits, an update changes only properties or permissions.
      html: UpdateWidgetInput.shape.html.optional(),
      edits: HtmlTextEditsInput.optional(),
      metadata: UpdateWidgetInput.shape.metadata,
      permissions: UpdateWidgetInput.shape.permissions,
      expectedRevision: z
        .string()
        .min(1)
        .max(256)
        .optional()
        .describe(
          "The revision from your latest worktable_html_read. Required to replace an HTML Doc's html; refused if the HTML Doc changed since."
        ),
    }),
    actionSchema("rename", {
      spaceId: RenameWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
      name: RenameWidgetInput.shape.name,
      description: RenameWidgetInput.shape.description,
      metadata: RenameWidgetInput.shape.metadata,
    }),
    actionSchema("move", {
      spaceId: MoveWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
      newPath: MoveWidgetInput.shape.newPath,
    }),
    actionSchema("archive", {
      spaceId: ArchiveWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
      reason: ArchiveWidgetInput.shape.reason,
    }),
    actionSchema("restore", {
      spaceId: RestoreWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
    }),
  ]),
})

const [HtmlCreateAction, HtmlUpdateAction, ...HtmlLifecycleActions] =
  HtmlWriteInput.shape.request.options

/** Preview surface: grants stay within the caller's access, and network access waits for a person. */
export const HtmlWriteInputPreview = z.strictObject({
  request: z.discriminatedUnion("action", [
    HtmlCreateAction.extend({
      permissions: WidgetPermissionsInput.optional().describe(
        "Optional HTML doc bridge permissions. Include per-collection record access for every worktable.records call the HTML doc makes, naming each collection; you can grant only Record access this connection has. Reading works at once. Create, update and delete wait until a person allows them on the page in Worktable. Worktable finds the websites the page reaches and asks a person for each; network isn't needed."
      ),
    }),
    HtmlUpdateAction.extend({
      permissions: WidgetPermissionsInput.optional().describe(
        "Optional HTML doc bridge permissions. Omit to keep current permissions; either way they must stay within the Record access this connection has. New create, update or delete access waits until a person allows it; what a person allowed holds through your edits."
      ),
    }),
    ...HtmlLifecycleActions,
  ]),
})

export const RecordsReadInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("list_collections", ListRecordCollectionsInput.shape),
    actionSchema("query", QueryRecordsInput.shape),
    actionSchema("read", ReadRecordInput.shape),
  ]),
})

export const RecordsWriteInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("upsert_collection", UpsertRecordCollectionInput.shape),
    actionSchema("create", CreateRecordInput.shape),
    actionSchema("update", UpdateRecordInput.shape),
  ]),
})

/** Preview surface: the released record writes plus batches. */
export const RecordsWriteInputPreview = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("upsert_collection", {
      ...UpsertRecordCollectionInput.shape,
      titleField: z
        .string()
        .nullable()
        .optional()
        .describe(
          "The field that names each record in lists, links and generated ids (a text, URL, email, person or select field). null clears it."
        ),
      fields: z
        .record(
          z.string(),
          RecordFieldInput.extend({
            unique: z
              .boolean()
              .optional()
              .describe(
                "No two records may hold the same value. create with a value another record has returns that record with created: false and matchedBy."
              ),
          })
        )
        .optional(),
    }),
    actionSchema("create", {
      ...CreateRecordInput.shape,
      recordId: PreviewRecordIdInput.optional(),
    }),
    actionSchema("update", UpdateRecordInput.shape),
    actionSchema("create_many", CreateRecordsInput.shape),
    actionSchema("update_many", UpdateRecordsInput.shape),
    actionSchema("import", {
      spaceId: z.string(),
      collectionId: z.string(),
      path: z
        .string()
        .min(1)
        .max(4096)
        .describe(
          "A .csv, .tsv or .jsonl file in the Space, e.g. research/feedback.csv"
        ),
      dryRun: z
        .boolean()
        .optional()
        .describe(
          "Return the file's columns and proposed fields, writing nothing"
        ),
      columns: z
        .array(
          z.strictObject({
            column: z.string().min(1).describe("The column's name in the file"),
            field: z.string().min(1).describe("The Record field it fills"),
            type: z.enum(["text", "number", "date", "boolean"]),
          })
        )
        .min(1)
        .max(200)
        .optional()
        .describe("The columns to import; the rest are left out and reported"),
      idColumn: z
        .string()
        .optional()
        .describe(
          "A column whose values become record ids, so a row already imported is skipped"
        ),
      titleColumn: z
        .string()
        .optional()
        .describe(
          "An imported column that names each record; a new collection defaults to the proposal's titleColumn"
        ),
    }),
  ]),
})

/**
 * The released Doc target. Passage fields (quote, prefix, suffix) come back in
 * reads; agents can't create them through the released tools yet.
 */
export const ReleasedDocAnnotationTarget = z.object({
  type: z.literal("doc"),
  docPath: z.string().min(1),
})

const PublicAnnotationTargetInput = z.discriminatedUnion("type", [
  ReleasedDocAnnotationTarget,
  blockTargetInput,
  textTargetInput,
  z.strictObject({
    type: z.literal("html"),
    htmlId: HtmlIdInput,
  }),
])

export const AnnotationsReadInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("list", {
      ...ListAnnotationsInput.omit({ widgetId: true }).shape,
      htmlId: HtmlIdInput.optional().describe("Filter to one HTML doc"),
    }),
    actionSchema("read", ReadAnnotationInput.shape),
    actionSchema("context", GetAnnotationContextInput.shape),
  ]),
})

export const AnnotationsWriteInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("create", {
      ...CreateAnnotationInput.omit({ target: true }).shape,
      target: PublicAnnotationTargetInput,
    }),
    actionSchema("reply", ReplyAnnotationInput.shape),
    actionSchema("update", UpdateAnnotationInput.shape),
    actionSchema("resolve", ResolveAnnotationInput.shape),
  ]),
})

export const AnnotationsWriteInputPreview = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("create", {
      ...CreateAnnotationInputPreview.omit({ target: true }).shape,
      target: PublicAnnotationTargetInput,
    }),
    actionSchema("reply", ReplyAnnotationInputPreview.shape),
    actionSchema("update", UpdateAnnotationInput.shape),
    actionSchema("resolve", ResolveAnnotationInput.shape),
    // Answered on the preview surface only.
    actionSchema("react", ReactAnnotationInput.shape),
  ]),
})

export const ReadThreadFileInput = z.object({
  threadId: z.string().min(1),
  location: ThreadLocationSchema.optional(),
  attachmentId: ThreadFileId,
  offset: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Byte offset for a binary file returned in parts."),
})

export const UploadThreadFileInput = z.object({
  name: ThreadFileName.describe("File name with extension."),
  file: ChatGptFileInput.optional(),
  source: GenericDocumentSourceInput.source
    .optional()
    .describe("The file's bytes in base64, or its text with encoding utf8."),
  encoding: z.enum(["base64", "utf8"]).optional(),
})

export const ThreadsReadInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("participants", {}),
    actionSchema("list", ListThreadsInput.shape),
    actionSchema("read", ReadThreadInput.shape),
    actionSchema("message", ReadThreadMessageInput.shape),
    actionSchema("attachment", ReadThreadFileInput.shape),
    actionSchema("wait", WaitThreadInput.shape),
  ]),
})

export const ThreadsWriteInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("post", PostThreadInput.shape),
    actionSchema("upload", UploadThreadFileInput.shape),
    actionSchema("assign_response", AssignResponseRequestInput.shape),
  ]),
})

export const ThreadsWriteInputPreview = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("post", PostThreadInputPreview.shape),
    actionSchema("upload", UploadThreadFileInput.shape),
    actionSchema("assign_response", AssignResponseRequestInput.shape),
    actionSchema("rename", RenameThreadInput.shape),
    // Answered on the preview surface only.
    actionSchema("react", ReactThreadMessageInput.shape),
    actionSchema("ask", AskInThreadInput.shape),
    actionSchema("withdraw", WithdrawQuestionInput.shape),
  ]),
})

export const ThreadDeliveryInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("register_participant", {
      name: z.string().trim().min(1).max(THREAD_IDENTITY_NAME_MAX_LENGTH),
    }),
    actionSchema("claim", ClaimThreadDeliveryInput.shape),
    actionSchema("accept", AcceptThreadDeliveryInput.shape),
    actionSchema("progress", ProgressThreadDeliveryInput.shape),
    actionSchema("fail", FailThreadDeliveryInput.shape),
    actionSchema("reply", ReplyThreadDeliveryInput.shape),
  ]),
})

export const DeleteInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("document", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
    }),
    actionSchema("doc", DeleteDocInput.shape),
    actionSchema("html", {
      spaceId: DeleteWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
    }),
    actionSchema("document_folder", DeleteDocumentFolderInput.shape),
    actionSchema("record", DeleteRecordInput.shape),
  ]),
})

/**
 * Preview: deleting a Doc deletes its folder, keeping by default what other
 * documents use; `keep` names exactly what in the folder stays instead.
 */
export const DeleteInputPreview = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("document", {
      spaceId: ReadDocInput.shape.spaceId,
      path: z.string().min(1).max(4096),
      keep: z
        .array(z.string().min(1).max(4096))
        .max(1000)
        .optional()
        .describe(
          "Paths in the Doc's folder that stay. Without it, what other documents use stays and the rest is deleted."
        ),
    }),
    actionSchema("doc", DeleteDocInput.shape),
    actionSchema("html", {
      spaceId: DeleteWidgetInput.shape.spaceId,
      htmlId: HtmlIdInput,
    }),
    actionSchema("document_folder", DeleteDocumentFolderInput.shape),
    actionSchema("record", DeleteRecordInput.shape),
  ]),
})

export const GuidanceInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("format_spec", {}),
    actionSchema("drawings", {}),
    // Preview only: the current guide behind one of the plugin's skills.
    actionSchema("workflow", {
      name: z
        .enum(WORKFLOW_GUIDE_NAMES)
        .describe("The skill whose current guide to read."),
    }),
  ]),
})

export const MermaidInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("validate", ValidateMermaidInput.shape),
    actionSchema("preview", PreviewMermaidInput.shape),
  ]),
})

// ---- Skill libraries (preview only) ----

const SkillLibraryInput = z.enum(["worktable", "space", "agent"])
const SkillNameInput = z.string().min(1).max(64)

export const ReadSkillInput = z.object({
  name: SkillNameInput.optional().describe(
    "The exact Library skill name. Omit to list available skills and descriptions."
  ),
  library: SkillLibraryInput.optional().describe(
    "When skills in more than one library share the name: worktable, space, or agent for your own."
  ),
  spaceId: z
    .string()
    .optional()
    .describe("With library space: the Space whose library holds it."),
})

export const ProposeSkillInput = z.object({
  name: SkillNameInput.optional().describe(
    "The skill to update or remove. To add, the new skill's name in lowercase words joined by hyphens; the Doc's name when omitted."
  ),
  spaceId: z.string().optional().describe("To add: the Space holding the Doc."),
  path: z
    .string()
    .min(1)
    .max(4096)
    .optional()
    .describe(
      "To add: the Doc's path. Its current content is what you propose."
    ),
  library: SkillLibraryInput.optional().describe(
    "To add: worktable for every agent, space for agents that can work in the Doc's Space, or agent for only you. To update or remove, picks between skills that share a name."
  ),
  description: z
    .string()
    .min(1)
    .max(280)
    .optional()
    .describe("One line saying when the skill applies. Required to add."),
  remove: z
    .boolean()
    .optional()
    .describe("true proposes removing the named skill from its library."),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(280)
    .optional()
    .describe(
      "Why, in a sentence, for the person who decides. They may read it days later without this conversation. Give changes that belong together the same reason."
    ),
})

/** Grouped only so the preview tools route like the others (catalog.ts). */
export const SkillsInput = z.strictObject({
  request: z.discriminatedUnion("action", [
    actionSchema("read", ReadSkillInput.shape),
    actionSchema("propose", ProposeSkillInput.shape),
  ]),
})

export type PublicCapabilityRequest =
  | z.infer<typeof DrawingsReadInput>
  | z.infer<typeof DrawingsWriteInput>
  | z.infer<typeof DiscoverInput>
  | z.infer<typeof SpacesInput>
  | z.infer<typeof DocumentsReadInput>
  | z.infer<typeof DocumentsWriteInput>
  | z.infer<typeof DocsReadInput>
  | z.infer<typeof DocsWriteInput>
  | z.infer<typeof HtmlReadInput>
  | z.infer<typeof HtmlWriteInput>
  | z.infer<typeof RecordsReadInput>
  | z.infer<typeof RecordsWriteInput>
  | z.infer<typeof AnnotationsReadInput>
  | z.infer<typeof AnnotationsWriteInput>
  | z.infer<typeof ThreadsReadInput>
  | z.infer<typeof ThreadsWriteInput>
  | z.infer<typeof ThreadDeliveryInput>
  | z.infer<typeof DeleteInput>
  | z.infer<typeof GuidanceInput>
  | z.infer<typeof MermaidInput>
