import { captureMcpCall } from "../analytics.ts"
import { takeResultMedia } from "./media.ts"
import { ambientNotices } from "../pending-ambient.ts"
import { LibraryError, skillReaderFor } from "../skill-libraries.ts"
import { skillChangeNotice } from "../skill-notices.ts"
import type { AnalyticsFailureReason } from "@worktable/types/analytics"
import { HtmlPermissionError } from "../html-permission-authority.ts"
import { ManagedDocumentAdmissionError } from "../document-identity-admission.ts"
import { StorageLimitError } from "../storage-limit.ts"
import { TeamAccessError, currentRequestIdentity } from "../team-policy.ts"
import { passageTargetForReader, readsDocs } from "../annotation-store.ts"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { toolCallers } from "@worktable/mcp-router"
import type { McpSurface } from "./surface.ts"
import { ok, mkAccessErr, mkErr, mkJoinPendingErr, JOIN_PENDING_MESSAGE } from "./helpers.ts"
import {
  allowsScope,
  hasScope,
  type RequestPrincipal,
  type TokenIdentity,
} from "../token-store.ts"
import { asHttpOrigin } from "../public-origin.ts"
import { resolveLocalWorkspaceOrigin } from "../workspace-origin.ts"
import { addUrlToSendInChat } from "./chat-links.ts"
import { MermaidDocumentValidationError } from "../mermaid-document.ts"
import {
  OPERATION_DEFINITIONS,
  resolvePublicOperation,
  type OperationId,
  type ResolvedOperation,
  type WorktableToolName,
} from "./operations.ts"
import { addsToSpace, dispatchOperation } from "./dispatcher.ts"
import { OperationFailure } from "./operation-failure.ts"
import { registerCompanyKnowledgeTools } from "./company-knowledge.ts"
import { pageNotice, registerPanelTools } from "./panel/tools.ts"
import {
  assertPublicOperationOutput,
  PublicOperationOutputError,
  withNotices,
  withWorktable,
} from "./output-schemas.ts"
import {
  installOpenAiToolDescriptorCompatibility,
  oauthToolMetadata,
} from "./openai-tool-auth.ts"
import { logError } from "../debug-log.ts"
import { ensureWorkspaceManifest, workspaceProvenanceMode } from "../workspace.ts"
import { isHosted } from "../hosted.ts"
import {
  catalogTools,
  ToolArgumentError,
  forgivenArguments,
  catalogOutputSchema,
  routeCatalogCall,
} from "./catalog.ts"
import { installLegacyCalls } from "./legacy-calls.ts"
import { ownSpaceId, worktableLabel, worktableLine, WrongWorktableError } from "../worktable-handle.ts"

// ============================================================
// Public capability registry
// ============================================================

function managedCredentialIdentity(
  identity:
    | Pick<TokenIdentity, "agent" | "credentialClass" | "principal">
    | undefined
): Pick<TokenIdentity, "agent" | "credentialClass" | "principal"> | undefined {
  if (!identity?.agent?.startsWith("managed:")) return identity
  const stableName = identity.agent.slice("managed:".length)
  if (!stableName) return identity
  const words = stableName
    .split("-")
    .filter((word) => word !== "mcp" && word !== "client")
  const displayName = words
    .map((word) => word.charAt(0).toLocaleUpperCase() + word.slice(1))
    .join(" ")
  return {
    agent: `managed:${stableName}`,
    credentialClass: identity.credentialClass,
    principal: {
      ...identity.principal,
      displayName: displayName || identity.principal.displayName,
    },
  }
}

/** The first scope an operation needs but the token lacks, or null. */
export function missingOperationScope(
  { id, args }: ResolvedOperation,
  scopes: string[]
): string | null {
  const definition = OPERATION_DEFINITIONS[id]
  const required: string[] = definition.scope ? [definition.scope] : []
  if ((id === "html.create" || id === "html.update") && args.preview !== undefined)
    required.push("widgets:read")
  if (id.startsWith("drawings.") && definition.mutation !== "none")
    required.push("documents:read")
  if (id === "spaces.update" && args.pins !== undefined)
    required.push("documents:write")
  // A where filter reads record contents to choose the records it updates.
  if (id === "records.update_many" && args.where !== undefined)
    required.push("records:read")
  // An import reads a file in the Space: its proposal shows sample rows.
  if (id === "records.import") required.push("documents:read")
  // A skill proposal reads the Doc it proposes.
  if (id === "skills.propose") required.push("documents:read")
  return required.find((scope) => !allowsScope(scopes, scope)) ?? null
}

/** The first scope an earlier-surface request needs but the token lacks. */
export function missingMcpScope(
  toolName: WorktableToolName,
  request: Record<string, unknown>,
  scopes: string[]
): string | null {
  return missingOperationScope(resolvePublicOperation(toolName, request), scopes)
}

export function mcpToolAuthorized(
  toolName: WorktableToolName,
  request: Record<string, unknown>,
  scopes: string[]
): boolean {
  return missingMcpScope(toolName, request, scopes) === null
}

/**
 * The request's full identity when it is this caller: Teams access needs
 * its binding, while a local connection's request runs as the owner and
 * its tools act as an agent.
 */
function sameCaller(identity: {
  principal: { id: string }
}): ReturnType<typeof currentRequestIdentity> | undefined {
  const full = currentRequestIdentity()
  return full?.principal.id === identity.principal.id ? full : undefined
}

function publicizeAnnotation(
  annotation: unknown,
  readsHtml: boolean,
  readsDocuments: boolean
): unknown {
  if (
    !annotation ||
    typeof annotation !== "object" ||
    Array.isArray(annotation)
  ) {
    return annotation
  }
  const output = { ...(annotation as Record<string, unknown>) }
  const target = output.target
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    return output
  }
  // The text around a passage, and what edits carried it to, are the
  // Doc's own text; see annotationForReader.
  const publicTarget = passageTargetForReader(
    { ...(target as Record<string, unknown>) },
    readsDocuments
  )
  if (
    publicTarget.type === "widget" &&
    typeof publicTarget.widgetId === "string"
  ) {
    publicTarget.type = "html"
    publicTarget.htmlId = publicTarget.widgetId
    delete publicTarget.widgetId
    // What describes an element is taken from the page, so it goes only
    // to an agent that may read HTML Docs; see annotationForReader.
    if (!readsHtml) delete publicTarget.element
  }
  output.target = publicTarget
  return output
}

function publicizeAnnotationResult(
  result: unknown,
  readsHtml: boolean,
  readsDocuments: boolean
): unknown {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return result
  }
  const output = { ...(result as Record<string, unknown>) }
  if (Array.isArray(output.annotations)) {
    output.annotations = output.annotations.map((annotation) =>
      publicizeAnnotation(annotation, readsHtml, readsDocuments)
    )
  }
  if ("annotation" in output) {
    output.annotation = publicizeAnnotation(
      output.annotation,
      readsHtml,
      readsDocuments
    )
  }
  return output
}

/**
 * An HTML Doc as agents read it. Whether its page shows its Space's images
 * is how Worktable serves the page, decided by who wrote it last; it is
 * not part of the HTML Doc an agent reads or writes.
 */
function publicizeHtmlDoc(widget: unknown): unknown {
  if (!widget || typeof widget !== "object" || Array.isArray(widget)) {
    return widget
  }
  const htmlDoc = { ...(widget as Record<string, unknown>) }
  delete htmlDoc.spaceImages
  return htmlDoc
}

/** What thread messages, comments and replies carry on the preview surface only. */
const PREVIEW_MESSAGE_FIELDS = new Set(["reactions", "answers", "by"])

/**
 * A thread or comment result without what only the preview surface returns
 * on its messages: reactions, and whom a reply answers. Each message keeps
 * the rest of what it had.
 */
function withoutReactions(value: unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const stripped = withoutReactions(item)
      if (stripped !== item) changed = true
      return stripped
    })
    return changed ? next : value
  }
  if (!value || typeof value !== "object") return value
  const record = value as Record<string, unknown>
  // A message, comment or reply: the only things that carry reactions.
  const isMessage =
    typeof record.id === "string" && typeof record.body === "string"
  let next: Record<string, unknown> | null = null
  for (const [key, item] of Object.entries(record)) {
    if (key === "metadata") continue
    const stripped =
      isMessage && PREVIEW_MESSAGE_FIELDS.has(key)
        ? undefined
        : withoutReactions(item)
    if (stripped === item) continue
    next ??= { ...record }
    if (stripped === undefined) delete next[key]
    else next[key] = stripped
  }
  return next ?? value
}

const CARRIES_REACTIONS = /^(threads|annotations|thread_delivery)\./

function publicizeResult(
  operationId: keyof typeof OPERATION_DEFINITIONS,
  result: unknown,
  scopes: string[],
  surface: McpSurface
): unknown {
  if (surface !== "preview" && CARRIES_REACTIONS.test(operationId)) {
    result = withoutReactions(result)
  }
  if (operationId.startsWith("annotations.")) {
    return publicizeAnnotationResult(
      result,
      hasScope(scopes, "widgets:read"),
      readsDocs(scopes)
    )
  }
  if (
    // The preview surface says a Space's pins once.
    (operationId === "spaces.update" ||
      (operationId === "workspace.state" && surface !== "preview")) &&
    result &&
    typeof result === "object" &&
    Array.isArray((result as Record<string, unknown>).pins)
  ) {
    const record = result as Record<string, unknown>
    return { ...record, startHere: record.pins }
  }
  if (
    !operationId.startsWith("html.") ||
    !result ||
    typeof result !== "object" ||
    Array.isArray(result)
  ) {
    return result
  }
  const record = { ...(result as Record<string, unknown>) }
  if (Array.isArray(record.widgets)) {
    record.htmlDocs = record.widgets.map(publicizeHtmlDoc)
    delete record.widgets
  }
  if ("widget" in record) {
    record.htmlDoc = publicizeHtmlDoc(record.widget)
    delete record.widget
  }
  if (typeof record.widgetId === "string") {
    record.htmlId = record.widgetId
    delete record.widgetId
  }
  return record
}

// Tool contracts are immutable, and a server is built for every request.
// On the preview surface every result names its Worktable.
const CATALOG_OUTPUT_SCHEMAS = Object.fromEntries(
  (["released", "preview"] as const).map((surface) => [
    surface,
    new Map(
      catalogTools(surface).map((tool) => {
        const schema = withNotices(catalogOutputSchema(tool))
        return [tool.name, surface === "preview" ? withWorktable(schema) : schema]
      })
    ),
  ])
) as Record<McpSurface, Map<string, ReturnType<typeof withNotices>>>

/**
 * A call's Space ids as this Worktable knows them, on the preview surface:
 * `general@k7q2m9xd` is `general` here when the handle is this Worktable's,
 * and refused when it isn't.
 */
function withOwnSpaceIds(args: Record<string, unknown>): Record<string, unknown> {
  const own = (value: Record<string, unknown>) => {
    let changed: Record<string, unknown> | null = null
    for (const key of ["spaceId", "toSpaceId"]) {
      const spaceId = value[key]
      if (typeof spaceId !== "string" || !spaceId.includes("@")) continue
      changed ??= { ...value }
      changed[key] = ownSpaceId(spaceId)
    }
    return changed ?? value
  }
  let result = own(args)
  // Where a Space is named inside an argument: pending's scope and a
  // thread's location.
  for (const key of ["scope", "location"]) {
    const nested = result[key]
    if (!nested || typeof nested !== "object" || Array.isArray(nested)) continue
    const owned = own(nested as Record<string, unknown>)
    if (owned !== nested) result = { ...result, [key]: owned }
  }
  return result
}

export function registerTools(
  server: McpServer,
  options?: {
    scopes?: string[]
    urlOrigin?: string
    principal?: RequestPrincipal
    identity?: Pick<TokenIdentity, "agent" | "credentialClass" | "principal">
    surface?: McpSurface
    fileLinkBase?: string | null
    pendingWaitHold?: { holdId?: string; nonce?: string; includeReleased?: boolean }
    /** An agent waiting for an owner or admin to approve it here. */
    joinPending?: boolean
    /** Aborts when the HTTP caller goes away. */
    requestSignal?: AbortSignal
    /** Offer the panel (panel/tools.ts). */
    panel?: boolean
    /** Offer nothing else: a guest on their page for a shared Space. */
    panelOnly?: boolean | undefined
  }
): void {
  const scopes = options?.scopes ?? ["*"]
  const surface = options?.surface ?? "released"
  const callerIdentity = managedCredentialIdentity(options?.identity)
  const callerPrincipal = options?.principal
  let configuredUrlOrigin = options?.urlOrigin
    ? asHttpOrigin(options.urlOrigin)
    : null
  if (options?.urlOrigin) {
    const resource = new URL(options.urlOrigin)
    if (
      resource.protocol === "https:" &&
      !resource.username &&
      !resource.password &&
      !resource.search &&
      !resource.hash &&
      /^\/api\/mcp\/d\/[a-f0-9]{32}$/.test(resource.pathname)
    )
      configuredUrlOrigin = resource.href
  }
  if (options?.urlOrigin && !configuredUrlOrigin) {
    throw new Error("urlOrigin must be an absolute HTTP(S) URL")
  }
  // File links work where the tools run in this HTTP server, which keeps
  // their tickets, and the agent reaches it: directly, on Cloud where the
  // gateway says it forwards them, or through Worktable Link at the
  // device's own file-link address. Not from a stdio server in the agent's
  // own process.
  const fileLinkOrigin = isHosted()
    ? (options?.fileLinkBase ?? null)
    : !configuredUrlOrigin
      ? null
      : configuredUrlOrigin.replace(/\/api\/mcp\/d\/([a-f0-9]{32})$/, "/d/$1")
  const urlOriginFor = () => configuredUrlOrigin ?? resolveLocalWorkspaceOrigin()
  const addPanelTools = () =>
    registerPanelTools(server, {
      urlOrigin: urlOriginFor(),
      ...(options?.panelOnly ? { guestPage: true } : {}),
      ...(options?.requestSignal ? { requestSignal: options.requestSignal } : {}),
    })
  if (options?.panelOnly) {
    if (options.panel) addPanelTools()
    return
  }

  /**
   * Run a call's operations in order, as this caller, and answer with their
   * public results merged. Every operation's scope is checked before any runs.
   */
  const run = async (
    toolName: string,
    operations: ResolvedOperation[],
    extra: CallExtra,
    call: { file?: Record<string, unknown>; legacyFileRead?: boolean } = {}
  ) => {
    const analyticsStarted = performance.now()
    const single = operations.length === 1 ? operations[0] : undefined
    const analyticsOperation = single?.id === "skills.read"
      ? skillReadOperation(single.args)
      : single?.id ?? "compound"
    // A waiting agent learns only that it waits, and where.
    if (options?.joinPending) {
      captureMcpCall(toolName, analyticsOperation, "denied", performance.now() - analyticsStarted, "approval_pending")
      const listing =
        surface === "preview" &&
        single?.id === "workspace.state" &&
        single.args["spaceId"] === undefined
      return listing ? waitingState() : mkJoinPendingErr()
    }
    for (const operation of operations) {
      const missingScope = missingOperationScope(operation, scopes)
      if (missingScope) {
        captureMcpCall(toolName, analyticsOperation, "denied", performance.now() - analyticsStarted)
        return mkAccessErr(toolName, missingScope)
      }
    }
    try {
      const urlOrigin = urlOriginFor()
      const identity = callerIdentity
      let data: Record<string, unknown> = {}
      const media: Array<ReturnType<typeof takeResultMedia>["content"][number]> = []
      let last: { operation: ResolvedOperation; result: Record<string, unknown> } | null = null
      // A reply that also resolves its comment: once the reply is saved, a
      // resolve that fails returns the reply with a note, so a retry doesn't
      // post the reply again.
      let unresolved: string | null = null
      const adds =
        options?.panel === true &&
        single !== undefined &&
        (await addsToSpace(single.id, single.args))
      for (const resolved of operations) {
        // A file attached in ChatGPT goes with upload, the one operation that takes one.
        const operation =
          call.file !== undefined && resolved.id === "documents.upload"
            ? { ...resolved, args: { ...resolved.args, file: call.file } }
            : resolved
        const definition = OPERATION_DEFINITIONS[operation.id]
        const result = await dispatchOperation(operation.id, operation.args, {
          principal: identity?.principal ?? callerPrincipal,
          identity,
          scopes,
          signal: callSignal(extra?.signal, options?.requestSignal),
          canReadRecords: hasScope(scopes, "records:read"),
          surface,
          legacyFileRead: call.legacyFileRead ?? false,
          fileLinkOrigin,
          contentOrigin: urlOrigin,
          pendingWaitHold: options?.pendingWaitHold,
          onThreadProgress: async ({ activity }) => {
            const progressToken = extra._meta?.progressToken
            if (progressToken === undefined) return
            const count = activity.receivedCharacters
            await extra.sendNotification({
              method: "notifications/progress",
              params: {
                progressToken,
                progress: count ?? activity.revision,
                message:
                  activity.state === "receiving" && count !== undefined
                    ? `Receiving response · ${count} characters`
                    : activity.state === "working"
                      ? "Agent is working"
                      : activity.state,
              },
            })
          },
        }).catch((error: unknown) => {
          if (resolved.id !== "annotations.resolve" || last?.operation.id !== "annotations.reply")
            throw error
          unresolved = error instanceof Error ? error.message : String(error)
          return null
        })
        if (result === null) break
        const { data: resultData, content } = takeResultMedia(result)
        const linked = addUrlToSendInChat(
          definition.resultLink,
          operation.args,
          resultData,
          urlOrigin
        )
        const publicResult = publicizeResult(operation.id, linked, scopes, surface)
        assertPublicOperationOutput(operation.id, publicResult)
        data = { ...data, ...publicResult }
        media.push(...content)
        last = { operation, result: publicResult }
      }
      // On the preview surface a result names its Worktable, in both forms.
      const worktable = surface === "preview" ? worktableLabel() : null
      const response = ok(worktable ? { ...data, worktable } : data)
      // What waits on the agent rides beside the result, and on the preview
      // surface, a line when its skills changed.
      const reader = identity ? { ...identity, ...sameCaller(identity), scopes } : null
      const resolveNote = unresolved
        ? `The reply was posted, but resolving the comment failed: ${unresolved} Resolve it on its own with annotationId and resolved: true; don't send the reply again.`
        : null
      const ambient =
        reader && last
          ? [
              await ambientNotices(
                // The request's whole identity: Teams access needs its binding.
                reader,
                last.operation.id,
                last.operation.args,
                last.result,
                { surface }
              ),
              await skillChangeNotice(skillReaderFor(reader), last.operation.id, last.operation.args),
            ]
              .filter(Boolean)
              .join("\n\n") || null
          : null
      const show = options?.panel && single && last ? pageNotice(last.operation, last.result, adds) : null
      const notices = [resolveNote, show, ambient].filter(Boolean).join("\n\n") || null
      captureMcpCall(toolName, analyticsOperation, "success", performance.now() - analyticsStarted)
      // Some clients show the model only the structured content, others
      // only the text, so the notices go in both.
      return {
        ...response,
        ...(notices && response.structuredContent
          ? { structuredContent: { ...response.structuredContent, notices } }
          : {}),
        content: [
          ...response.content,
          ...(worktable ? [{ type: "text" as const, text: worktableLine(worktable) }] : []),
          ...media,
          ...(notices ? [{ type: "text" as const, text: notices }] : []),
        ],
      }
    } catch (error) {
      captureMcpCall(
        toolName,
        analyticsOperation,
        "error",
        performance.now() - analyticsStarted,
        failureReason(error, single?.id)
      )
      return errorResult(error)
    }
  }

  // Calls in the earlier tool surface's shape keep working, unlisted.
  const restoreLegacyCalls = installLegacyCalls(server, (name, match, extra) => {
    if (!match.ok) return Promise.resolve(mkErr(match.error))
    const { tool, request, file, legacyFileRead } = match.call
    const operation = resolvePublicOperation(tool, request)
    if (file !== undefined && operation.id !== "documents.upload") {
      return Promise.resolve(mkErr("file goes with action upload."))
    }
    return run(name, [operation], extra as CallExtra, { file, legacyFileRead })
  }, (name, args) => forgivenArguments(name, args, surface))
  const restoreToolListing = installOpenAiToolDescriptorCompatibility(server)

  // Beside the panel, a tool says it isn't one of the panel's.
  const callers = (name: string) => (options?.panel ? { ui: toolCallers(name) } : {})
  registerCompanyKnowledgeTools(server, {
    scopes,
    callers,
    joinPending: options?.joinPending ?? false,
    surface,
    urlOrigin: urlOriginFor(),
    // Agents often start with search, so it carries the skills line too.
    ...(callerIdentity
      ? {
          notice: (operationId: string) =>
            skillChangeNotice(
              skillReaderFor({ ...callerIdentity, ...sameCaller(callerIdentity), scopes }),
              operationId
            ),
        }
      : {}),
  })

  if (options?.panel) addPanelTools()

  for (const tool of catalogTools(surface)) {
    const metadata = oauthToolMetadata()
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        // Directory checks such as Anthropic's read the display name from
        // annotations.title, so it repeats the top-level title.
        annotations: { title: tool.title, ...tool.annotations },
        ...metadata,
        _meta: {
          ...metadata._meta,
          ...callers(tool.name),
          // ChatGPT passes a file the user attached as a link to it.
          ...(tool.fileParams ? { "openai/fileParams": tool.fileParams } : {}),
        },
        inputSchema: tool.inputSchema,
        outputSchema: CATALOG_OUTPUT_SCHEMAS[surface].get(tool.name),
      },
      async (args: Record<string, unknown>, extra: CallExtra) => {
        const started = performance.now()
        let routed
        try {
          routed = routeCatalogCall(tool, surface === "preview" ? withOwnSpaceIds(args) : args)
        } catch (error) {
          const operation = error instanceof ToolArgumentError ? error.operation : "unresolved"
          captureMcpCall(
            tool.name,
            tool.name === "worktable_skills_read" ? skillReadOperation(args) : operation,
            "error",
            performance.now() - started,
            failureReason(error)
          )
          if (error instanceof ToolArgumentError) return mkErr(error.message)
          if (error instanceof WrongWorktableError) return errorResult(error)
          throw error
        }
        return run(tool.name, routed.operations, extra, { file: routed.file })
      }
    )
  }
  restoreToolListing()
  restoreLegacyCalls()
}

/** Aborts when the call is cancelled or its HTTP caller goes away. */
function callSignal(
  call: AbortSignal | undefined,
  request: AbortSignal | undefined
): AbortSignal | undefined {
  return call && request ? AbortSignal.any([call, request]) : (call ?? request)
}

type CallExtra = {
  signal?: AbortSignal
  _meta?: { progressToken?: string | number }
  sendNotification: (notification: {
    method: "notifications/progress"
    params: {
      progressToken: string | number
      progress: number
      message?: string
    }
  }) => Promise<void>
}

/**
 * Orientation for an agent waiting for approval: this Worktable in its list,
 * marked as waiting, with nothing inside it yet.
 */
function waitingState() {
  const here = worktableLabel()
  const manifest = ensureWorkspaceManifest()
  const response = ok({
    workspace: { name: here?.name ?? manifest.name, mode: workspaceProvenanceMode(manifest) },
    spaces: [],
    hint: JOIN_PENDING_MESSAGE,
    worktables: here
      ? [
          {
            ...here,
            kind: "team" as const,
            isDefault: false,
            access: "none" as const,
            spaces: [],
            waiting: true,
          },
        ]
      : [],
    ...(here ? { worktable: here } : {}),
  })
  return here
    ? { ...response, content: [...response.content, { type: "text" as const, text: worktableLine(here) }] }
    : response
}

// Keep the tool total across releases. Older servers reported both cases
// as skills.read, so give each a distinct operation even in mixed traffic.
function skillReadOperation(args: Record<string, unknown>) {
  return args.name ? "skills.read_named" : "skills.list"
}

function failureReason(error: unknown, operation?: OperationId): AnalyticsFailureReason {
  if (error instanceof OperationFailure) return error.reason
  // A conflict on read means several libraries matched. Proposals can
  // conflict for other reasons.
  if (operation === "skills.read" && error instanceof LibraryError) {
    if (error.code === "not_found") return "skill_not_found"
    if (error.code === "conflict") return "skill_ambiguous"
    if (error.code === "invalid") return "skill_invalid"
  }
  if (error instanceof ToolArgumentError || error instanceof MermaidDocumentValidationError) return "validation"
  if (error instanceof TeamAccessError || error instanceof HtmlPermissionError) return "permission"
  if (error instanceof WrongWorktableError) return "wrong_worktable"
  if (error instanceof ManagedDocumentAdmissionError) return "document_admission"
  if (error instanceof StorageLimitError) return "storage_limit"
  if (error instanceof PublicOperationOutputError) return "invalid_output"
  return "unknown"
}

function errorResult(error: unknown) {
  if (error instanceof PublicOperationOutputError) {
    console.error(
      `[mcp] invalid public output for ${error.operationId}:`,
      logError(error)
    )
    return mkErr(
      `Worktable could not return a valid result for ${error.operationId}.`
    )
  }
  if (error instanceof MermaidDocumentValidationError) {
    return mkErr(JSON.stringify(error.toJSON(), null, 2))
  }
  if (
    error instanceof Error &&
    "code" in error &&
    typeof (error as { code?: unknown }).code === "string"
  ) {
    const details = (error as { details?: unknown }).details
    return mkErr(
      JSON.stringify(
        {
          error: error.message,
          code: (error as { code: string }).code,
          ...(details && typeof details === "object" ? details : {}),
        },
        null,
        2
      )
    )
  }
  return mkErr(error instanceof Error ? error.message : String(error))
}
