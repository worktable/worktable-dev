import { measureMcpCall } from "../analytics.ts"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { CanonicalIdSchema, documentReferenceHref, recordTitleFieldKey } from "@worktable/types"
import { z } from "zod"
import { docMarkdownProjection } from "../doc-markdown-projection.ts"
import { readDocumentWithView } from "../document-query.ts"
import { analyzeDocumentPath } from "../document-path.ts"
import { readRecord, readRecordCollectionSchema } from "../record-store.ts"
import {
  extractBlockNoteText,
  extractMarkdownTitle,
  extractTitle,
  recordTitle,
  search as searchWorkspace,
} from "../search-index.ts"
import {
  getDocArchiveInfo,
  getSpaceArchiveInfo,
  readDocSourceSnapshot,
  readSpace,
  sanitizeDocPath,
} from "../store.ts"
import { cloudRouted } from "../hosted.ts"
import { hasScope } from "../token-store.ts"
import { docUrlToSendInChat, recordUrlToSendInChat, mcpContentUrl } from "./chat-links.ts"
import { mkAccessErr, mkErr, mkJoinPendingErr, ok } from "./helpers.ts"
import type { McpSurface } from "./surface.ts"
import { isWorktableHandle } from "@worktable/mcp-router"
import {
  worktableLabel,
  worktableLine,
  WrongWorktableError,
} from "../worktable-handle.ts"
import { oauthToolMetadata } from "./openai-tool-auth.ts"

const SearchInput = z
  .object({
    query: z
      .string()
      .min(1)
      .describe("Natural-language or keyword query to search in Worktable."),
  })
  .strict()

const SearchResult = z
  .object({
    id: z.string(),
    title: z.string(),
    url: z.string().url(),
  })
  .strict()

const SearchOutput = z
  .object({
    results: z.array(SearchResult),
  })
  .strict()

const FetchInput = z
  .object({
    id: z.string().min(1).describe("Opaque result ID returned by search."),
  })
  .strict()

const FetchOutput = z
  .object({
    id: z.string(),
    title: z.string(),
    text: z.string(),
    url: z.string().url(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()

/** The handle of the Worktable a result came from, in ids made on the preview surface. */
const WorktableHandleField = z.string().refine(isWorktableHandle).optional()

const DocFetchTarget = z
  .object({
    kind: z.literal("doc"),
    spaceId: CanonicalIdSchema,
    w: WorktableHandleField,
    docPath: z
      .string()
      .min(1)
      .refine(
        (path) =>
          sanitizeDocPath(path) === path &&
          !path.includes("\\") &&
          !path.includes("\0"),
        "Invalid document path"
      ),
  })
  .strict()

const CommonDocumentFetchTarget = z
  .object({
    kind: z.literal("document"),
    spaceId: CanonicalIdSchema,
    w: WorktableHandleField,
    path: z
      .string()
      .min(1)
      .refine(
        (path) => analyzeDocumentPath(path).safe,
        "Invalid document path"
      ),
  })
  .strict()

const RecordFetchTarget = z
  .object({
    kind: z.literal("record"),
    spaceId: CanonicalIdSchema,
    w: WorktableHandleField,
    collectionId: CanonicalIdSchema,
    recordId: CanonicalIdSchema,
  })
  .strict()

const FetchTarget = z.discriminatedUnion("kind", [
  DocFetchTarget,
  CommonDocumentFetchTarget,
  RecordFetchTarget,
])

export type CompanyKnowledgeFetchTarget = z.infer<typeof FetchTarget>

const FETCH_ID_PREFIX = "wt1."

export function encodeCompanyKnowledgeId(
  target: CompanyKnowledgeFetchTarget
): string {
  const parsed = FetchTarget.parse(target)
  return `${FETCH_ID_PREFIX}${Buffer.from(JSON.stringify(parsed)).toString("base64url")}`
}

function encodeFetchableCompanyKnowledgeId(target: unknown, handle?: string): string | null {
  const parsed = FetchTarget.safeParse(target)
  return parsed.success
    ? encodeCompanyKnowledgeId(handle ? { ...parsed.data, w: handle } : parsed.data)
    : null
}

export function decodeCompanyKnowledgeId(
  id: string
): CompanyKnowledgeFetchTarget {
  if (!id.startsWith(FETCH_ID_PREFIX)) {
    throw new Error("Unknown Worktable result ID")
  }
  const encoded = id.slice(FETCH_ID_PREFIX.length)
  if (
    !encoded ||
    Buffer.from(encoded, "base64url").toString("base64url") !== encoded
  ) {
    throw new Error("Malformed Worktable result ID")
  }
  let target: CompanyKnowledgeFetchTarget
  try {
    target = FetchTarget.parse(
      JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))
    )
  } catch {
    throw new Error("Malformed Worktable result ID")
  }
  // An id from another Worktable could name a Space and path this one has
  // too: it is refused rather than answered with this Worktable's item.
  if (target.w) {
    const here = worktableLabel()
    if (here && target.w !== here.handle) throw new WrongWorktableError("This result ID", here)
  }
  return target
}

function requireScope(scopes: string[], scope: string, toolName: string) {
  return hasScope(scopes, scope) ? null : mkAccessErr(toolName, scope)
}

async function ensureVisibleSpace(spaceId: string): Promise<string | null> {
  const { data: space, error } = await readSpace(spaceId)
  if (error || !space) return error ?? `Space not found: ${spaceId}`
  if (getSpaceArchiveInfo(space)) return `Space is archived: ${spaceId}`
  return null
}

function spaceUrlToSendInChat(origin: string, spaceId: string): string {
  return mcpContentUrl(origin, `/spaces/${encodeURIComponent(spaceId)}`)
}

function commonDocumentUrl(
  origin: string,
  spaceId: string,
  path: string
): string {
  return mcpContentUrl(origin, documentReferenceHref(spaceId, path))
}

type ToolResult = { content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown>; isError?: boolean }

/** A line for the agent beside a result, as other tools carry it, in both forms. */
async function withNotice<T extends ToolResult>(
  result: T,
  operationId: string,
  notice: ((operationId: string) => Promise<string | null>) | undefined
): Promise<T> {
  if (!notice || result.isError) return result
  const line = await notice(operationId)
  if (!line) return result
  return {
    ...result,
    ...(result.structuredContent ? { structuredContent: { ...result.structuredContent, notices: line } } : {}),
    content: [...result.content, { type: "text", text: line }],
  }
}

/**
 * On the preview surface a result names its Worktable. search and fetch
 * keep the shapes OpenAI's company knowledge expects, so search says it only
 * in a line of text and in its ids, and fetch in its metadata too.
 */
function namingWorktable<T extends ToolResult>(
  result: T,
  worktable: { handle: string; name: string } | null,
  inMetadata: boolean
): T {
  if (!worktable || result.isError) return result
  const line = { type: "text", text: worktableLine(worktable) }
  const structured = result.structuredContent
  if (!structured || !inMetadata) return { ...result, content: [...result.content, line] }
  const named = ok({
    ...structured,
    metadata: { ...(structured.metadata as Record<string, unknown> | undefined), worktable },
  })
  return { ...result, ...named, content: [...named.content, ...result.content.slice(1), line] }
}

export function registerCompanyKnowledgeTools(
  server: McpServer,
  options: {
    scopes: string[]
    urlOrigin: string
    /** On the preview surface results name their Worktable. */
    surface?: McpSurface
    /** For an identified caller: the skills line for this call, if any. */
    notice?: (operationId: string) => Promise<string | null>
    /** An agent waiting for an owner or admin to approve it here. */
    joinPending?: boolean
    /** What a tool's `_meta` says of who may call it, beside the panel. */
    callers?: (name: string) => object
  }
): void {
  const metadataFor = (name: string) => {
    const metadata = oauthToolMetadata()
    return { ...metadata, _meta: { ...metadata._meta, ...options.callers?.(name) } }
  }
  const worktable = () => (options.surface === "preview" ? worktableLabel() : null)
  // Notices go beside results.
  const searchOutput = SearchOutput.extend({ notices: z.string().optional() })
  const fetchOutput = FetchOutput.extend({ notices: z.string().optional() })
  server.registerTool(
    "search",
    {
      title: "Search Worktable",
      description:
        "Search Worktable documents and records for matching knowledge.",
      inputSchema: SearchInput,
      outputSchema: searchOutput,
      annotations: {
        title: "Search Worktable",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      ...metadataFor("search"),
    },
    async ({ query }) => measureMcpCall("search", "search.query", async () => withNotice(namingWorktable(await (async () => {
      if (options.joinPending) return mkJoinPendingErr()
      const denied = requireScope(options.scopes, "search:read", "search")
      if (denied) return denied
      try {
        // On the preview surface, and on a Cloud Worktable Cloud's router
        // may route to, ids carry this Worktable's handle.
        const handle = (worktable() ?? (cloudRouted() ? worktableLabel() : null))?.handle
        const commonDocuments = hasScope(options.scopes, "documents:read")
        const hits = await searchWorkspace(query, {
          maxResults: 50,
          includeArchived: false,
          documentAccess: commonDocuments ? "common" : "legacy",
        })
        return ok({
          results: hits.flatMap((hit) => {
            if (hit.type === "doc" && hit.path) {
              if (hit.documentKind) {
                const id = encodeFetchableCompanyKnowledgeId({
                  kind: "document",
                  spaceId: hit.spaceId,
                  path: hit.path,
                }, handle)
                if (!id) return []
                return [
                  {
                    id,
                    title: hit.title,
                    url: commonDocumentUrl(
                      options.urlOrigin,
                      hit.spaceId,
                      hit.path
                    ),
                  },
                ]
              }
              const id = encodeFetchableCompanyKnowledgeId({
                kind: "doc",
                spaceId: hit.spaceId,
                docPath: hit.path,
              }, handle)
              if (!id) return []
              return [
                {
                  id,
                  title: hit.title,
                  url: docUrlToSendInChat(
                    options.urlOrigin,
                    hit.spaceId,
                    hit.path
                  ),
                },
              ]
            }
            if (hit.type === "record" && hit.collectionId && hit.recordId) {
              const id = encodeFetchableCompanyKnowledgeId({
                kind: "record",
                spaceId: hit.spaceId,
                collectionId: hit.collectionId,
                recordId: hit.recordId,
              }, handle)
              if (!id) return []
              return [
                {
                  id,
                  title: hit.title,
                  url: recordUrlToSendInChat(
                    options.urlOrigin,
                    hit.spaceId,
                    hit.collectionId,
                    hit.recordId
                  ),
                },
              ]
            }
            return []
          }),
        })
      } catch (error) {
        return mkErr(error instanceof Error ? error.message : String(error))
      }
    })(), worktable(), false), "search.query", options.notice))
  )

  server.registerTool(
    "fetch",
    {
      title: "Fetch Worktable item",
      description:
        "Fetch the full text and URL of one Worktable document or record by opaque result ID.",
      inputSchema: FetchInput,
      outputSchema: fetchOutput,
      annotations: {
        title: "Fetch Worktable item",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      ...metadataFor("fetch"),
    },
    async ({ id }) => measureMcpCall("fetch", "company_knowledge.fetch", async () => withNotice(namingWorktable(await (async () => {
      if (options.joinPending) return mkJoinPendingErr()
      try {
        const target = decodeCompanyKnowledgeId(id)
        const requiredScope =
          target.kind === "document"
            ? "documents:read"
            : target.kind === "doc"
              ? "docs:read"
              : "records:read"
        const denied = requireScope(options.scopes, requiredScope, "fetch")
        if (denied) return denied

        const spaceError = await ensureVisibleSpace(target.spaceId)
        if (spaceError) return mkErr(spaceError)

        if (target.kind === "doc") {
          if (await getDocArchiveInfo(target.spaceId, target.docPath)) {
            return mkErr(`Doc is archived: ${target.docPath}`)
          }
          // The same text docs read, grep and edit see, so fetched text can be
          // copied into an edit as oldText.
          const snapshot = await readDocSourceSnapshot(target.spaceId, target.docPath)
          const result = snapshot.result
          if (result.error || result.data === null) {
            return mkErr(result.error ?? `Doc not found: ${target.docPath}`)
          }
          const title =
            typeof result.data === "string"
              ? extractMarkdownTitle(result.data, target.docPath)
              : extractTitle(result.data, target.docPath)
          const text =
            typeof result.data === "string"
              ? result.data
              : ((await docMarkdownProjection(target.spaceId, target.docPath, snapshot)) ??
                extractBlockNoteText(result.data))
          return ok({
            id,
            title,
            text,
            url: docUrlToSendInChat(
              options.urlOrigin,
              target.spaceId,
              target.docPath
            ),
          })
        }

        if (target.kind === "document") {
          const commonRead = await readDocumentWithView({
            spaceId: target.spaceId,
            path: target.path,
          })
          const { result } = commonRead
          if (result.kind === "conflict") {
            return ok({
              id,
              title: extractTitle([], result.conflict.pathKey),
              text: `Path: ${result.conflict.pathKey}\nStatus: ambiguous`,
              url: spaceUrlToSendInChat(options.urlOrigin, target.spaceId),
              metadata: {
                documentKind: "conflict",
                health: result.conflict.health,
              },
            })
          }

          const { document, projection } = result
          const projectedTitle =
            projection.kind !== "text"
              ? undefined
              : document.format.id === "worktable.markdown"
                ? extractMarkdownTitle(projection.text, document.path)
                : document.format.id !== "worktable.html"
                  ? projection.headings[0]?.trim()
                  : undefined
          const title = projectedTitle || document.title
          const text =
            projection.kind === "text"
              ? projection.text
              : [
                  `Path: ${document.path}`,
                  `Format: ${document.format.id}`,
                  `Status: ${document.health}`,
                  `Text projection: ${projection.reason}`,
                ].join("\n")
          return ok({
            id,
            title,
            text,
            url: commonDocumentUrl(
              options.urlOrigin,
              target.spaceId,
              document.path
            ),
            metadata: {
              documentKind: "document",
              format: document.format,
              health: document.health,
              ...(projection.kind === "metadata-only"
                ? { projectionReason: projection.reason }
                : {}),
            },
          })
        }

        const result = await readRecord(
          target.spaceId,
          target.collectionId,
          target.recordId
        )
        if (result.error || !result.data) {
          return mkErr(result.error ?? `Record not found: ${target.recordId}`)
        }
        if (result.data.archive) {
          return mkErr(`Record is archived: ${target.recordId}`)
        }
        const collection = await readRecordCollectionSchema(
          target.spaceId,
          target.collectionId
        )
        const collectionName = collection.data?.name ?? target.collectionId
        return ok({
          id,
          title: recordTitle(
            result.data,
            collectionName,
            recordTitleFieldKey(collection.data)
          ),
          text: JSON.stringify(result.data.data, null, 2),
          url: recordUrlToSendInChat(
            options.urlOrigin,
            target.spaceId,
            target.collectionId,
            target.recordId
          ),
        })
      } catch (error) {
        if (error instanceof WrongWorktableError)
          return mkErr(JSON.stringify({ error: error.message, code: error.code, ...error.details }, null, 2))
        return mkErr(error instanceof Error ? error.message : String(error))
      }
    })(), worktable(), true), "company_knowledge.fetch", options.notice))
  )
}
