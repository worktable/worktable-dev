// ============================================================
// What the panel's pages may ask for
// ============================================================
//
// The panel runs Worktable's own page components, whose requests arrive as
// tool calls (tools.ts). Each is answered by the same routes the web app
// uses, as the person, limited to what reading and editing a page needs.
// Anything else is refused here before any route sees it: sharing, moving,
// deleting, people, settings and the page permissions a person grants stay in
// Worktable itself.

import { createHash } from "node:crypto"
import { Hono } from "hono"
import { runAsActivityActor } from "../../activity-log.ts"
import { apiErrorResponse } from "../../api-error-response.ts"
import { isSpaceGuest, runWithTeamIdentity } from "../../team-policy.ts"
import type { TokenIdentity } from "../../token-store.ts"
import { requireWorkspaceContentEpoch } from "../../workspace-content-epoch.ts"

type Rule = [methods: string, pathname: RegExp]

const SPACE = "^/api/spaces/[^/]+"
const rule = (methods: string, pathname: string): Rule => [
  methods,
  new RegExp(`${pathname}$`),
]

const READS: Rule[] = [
  rule("GET", "^/api/(?:spaces|recent|activity(?:/agents)?|workspace)"),
  rule("GET", "^/api/system/(?:deployment|settings)"),
  // Who the person is, for their own comments, and people's photos.
  rule("GET", "^/api/profile(?:/photos/[^/]+/[^/]+)?"),
  rule("GET", SPACE),
  rule("GET", `${SPACE}/documents`),
  rule(
    "GET",
    `${SPACE}/documents/(?:reference|resolve|passage-author|page|content|editable-source|versions(?:/.+)?|file|picture|uses)`
  ),
  rule("POST", `${SPACE}/documents/reference`),
  rule("GET", `${SPACE}/docs(?:/.+)?`),
  rule("POST", `${SPACE}/docs/resolve-references`),
  rule("GET", `${SPACE}/widgets(?:/.+)?`),
  rule("POST", `${SPACE}/widgets/.+/records/[^/]+/query`),
  rule("GET", `${SPACE}/records(?:/.+)?`),
  rule("POST", `${SPACE}/records/[^/]+/(?:query|changes)`),
  rule("GET", `${SPACE}/annotations(?:/.+)?`),
]

const WRITES: Rule[] = [
  // Pictures put in a Doc.
  rule("PUT", `${SPACE}/documents/file`),
  // A drawing, a copy of one, and going back to an earlier version.
  rule("POST|PUT", `${SPACE}/documents`),
  rule("POST", `${SPACE}/documents/(?:checkpoint|restore-version)`),
  rule("PUT", `${SPACE}/docs/.+`),
  rule("POST", `${SPACE}/docs/.+/convert(?:-to-markdown)?`),
  rule("POST", `${SPACE}/docs/.+/versions/(?:checkpoint|[^/]+/restore)`),
  rule("PUT", `${SPACE}/widgets/.+/state`),
  rule("POST", `${SPACE}/widgets/.+/versions/(?:checkpoint|[^/]+/restore)`),
  // Moving a page is a POST that ends in "move", whatever comes before it.
  rule("POST", `${SPACE}/widgets/.+/records/(?!move$)[^/]+`),
  rule("PATCH|DELETE", `${SPACE}/widgets/.+/records/[^/]+/[^/]+`),
  rule("POST", `${SPACE}/records(?:/[^/]+)?`),
  rule("POST", `${SPACE}/records/[^/]+/(?:import|reconcile|revert)`),
  rule("PATCH", `${SPACE}/records/[^/]+/[^/]+`),
  rule("POST", `${SPACE}/records/[^/]+/[^/]+/(?:archive|restore)`),
  rule("POST", `${SPACE}/records/[^/]+/[^/]+/history/[^/]+/undo`),
  rule("POST", `${SPACE}/annotations`),
  rule("PATCH", `${SPACE}/annotations/[^/]+`),
  rule("POST", `${SPACE}/annotations/[^/]+/(?:replies|reactions|resolve)`),
]

/**
 * What a guest on their page for a shared Space may ask for beside that. The
 * page stands in for Worktable itself there, so it has the Space's Home and
 * threads, and organizes what is in it. Never deleting, sharing or settings.
 */
const GUEST_READS: Rule[] = [
  rule("GET", "^/api/(?:home|search)"),
  rule(
    "GET",
    `${SPACE}/threads(?:/participants(?:/self)?|/uploads/[^/]+|/[^/]+(?:/shared|/(?:files|messages)/[^/]+)?)?`
  ),
]
const GUEST_WRITES: Rule[] = [
  rule("PUT", `${SPACE}/pins`),
  rule("POST", `${SPACE}/docs(?:/.+)?`),
  rule(
    "POST",
    `${SPACE}/documents/(?:move|archive|restore|lifetime)(?:-folder)?`
  ),
  rule("POST", `${SPACE}/threads(?:/[^/]+/messages)?`),
  rule(
    "POST",
    `${SPACE}/threads/[^/]+/messages/[^/]+/(?:answer|reactions|retry|withdraw)`
  ),
  rule("PUT", `${SPACE}/threads/[^/]+/messages/[^/]+/assignment`),
  rule("PUT", `${SPACE}/threads/[^/]+/(?:place|lifetime|agents)`),
  rule("PATCH", `${SPACE}/threads/[^/]+`),
  rule("PUT", `${SPACE}/threads/uploads`),
  rule("DELETE", `${SPACE}/threads/uploads/[^/]+`),
  rule("POST", `${SPACE}/threads/[^/]+/files/[^/]+/save`),
]

/** Pages' own origin inside the panel; only the path is ever used. */
const ORIGIN = "http://panel.worktable.invalid"

export type PanelRequestKind = "load" | "save"

/**
 * The request as the routes will see it, or null when the panel may not make
 * it. The pathname is normalized first, and refused if it still hides a step
 * up, so what is matched is what is routed.
 */
export function panelRequestUrl(
  kind: PanelRequestKind,
  method: string,
  path: string,
  guestPage = false
): URL | null {
  if (!path.startsWith("/api/")) return null
  let url: URL
  try {
    url = new URL(path, ORIGIN)
    // A Doc in a folder may have its path encoded whole.
    const parts = decodeURIComponent(url.pathname).split(/[/\\]/)
    if (parts.some((part) => part === "." || part === "..")) return null
  } catch {
    return null
  }
  if (url.origin !== ORIGIN) return null
  const rules =
    kind === "load"
      ? [...READS, ...(guestPage ? GUEST_READS : [])]
      : [...WRITES, ...(guestPage ? GUEST_WRITES : [])]
  const allowed = rules.some(
    ([methods, pathname]) =>
      methods.split("|").includes(method) && pathname.test(url.pathname)
  )
  return allowed ? url : null
}

interface PanelEnv {
  Bindings: { identity: TokenIdentity }
}

let app: Promise<Hono<PanelEnv>> | undefined

/** The web app's own routes. Imported late: they import the MCP modules. */
function routes(): Promise<Hono<PanelEnv>> {
  return (app ??= (async () => {
    const [
      { spacesRouter },
      { documentsRouter },
      { docsRouter },
      { widgetsRouter },
      { recordsRouter },
      { annotationsRouter },
      { recentRouter },
      { activityRouter },
      { profileRouter },
      { workspaceRouter },
      { systemRouter },
      { homeRouter },
      { searchRouter },
      { threadsRouter },
    ] = await Promise.all([
      import("../../routes/spaces.ts"),
      import("../../routes/documents.ts"),
      import("../../routes/docs.ts"),
      import("../../routes/widgets.ts"),
      import("../../routes/records.ts"),
      import("../../routes/annotations.ts"),
      import("../../routes/recent.ts"),
      import("../../routes/activity.ts"),
      import("../../routes/profile.ts"),
      import("../../routes/workspace.ts"),
      import("../../routes/system.ts"),
      import("../../routes/home.ts"),
      import("../../routes/search.ts"),
      import("../../routes/threads.ts"),
    ])
    const hono = new Hono<PanelEnv>()
    hono.onError(apiErrorResponse)
    hono.use("*", (c, next) => {
      const { identity } = c.env
      c.set("identity", identity)
      return runWithTeamIdentity(identity, () =>
        runAsActivityActor(identity.principal, next)
      )
    })
    hono.use("*", requireWorkspaceContentEpoch)
    hono.route("/api/spaces", spacesRouter)
    hono.route("/api/spaces/:spaceId/documents", documentsRouter)
    hono.route("/api/spaces/:spaceId/docs", docsRouter)
    hono.route("/api/spaces/:spaceId/widgets", widgetsRouter)
    hono.route("/api/spaces/:spaceId/records", recordsRouter)
    hono.route("/api/spaces/:spaceId/annotations", annotationsRouter)
    hono.route("/api/recent", recentRouter)
    hono.route("/api/activity", activityRouter)
    hono.route("/api/profile", profileRouter)
    hono.route("/api/workspace", workspaceRouter)
    hono.route("/api/system", systemRouter)
    hono.route("/api/home", homeRouter)
    hono.route("/api/search", searchRouter)
    hono.route("/api/spaces/:spaceId/threads", threadsRouter)
    return hono
  })().catch((error) => {
    app = undefined
    throw error
  }))
}

/**
 * Bytes answered at once; anything larger is read in parts. Chat apps don't
 * say how much they carry: 1.7 MB in one answer is too much for Claude's on
 * Android, and as base64 this is under half a million characters.
 */
export const PANEL_PART_BYTES = 360_000
/** A guest's page is Cloud's own, which carries as much as it sends. */
const GUEST_PART_BYTES = 2_700_000
/** The largest file read at all. */
const MAX_BYTES = 32_400_000

/** Response headers the pages read. */
const KEPT_HEADERS = [
  "content-type",
  "content-security-policy",
  "content-disposition",
  "content-range",
  "etag",
  "retry-after",
]
/** Request headers the pages send; the rest say things only a browser may. */
const SENT_HEADERS = [
  "content-type",
  "accept",
  "if-match",
  "if-none-match",
  "range",
  "x-worktable-content-epoch",
]

export interface PanelResponse {
  status: number
  headers: Record<string, string>
  /** Text as text, anything else as base64. */
  text?: string
  base64?: string
  /** How many parts the body has, when it is more than one. */
  parts?: number
  /** The whole body's hash, the same in every part of one version of it. */
  whole?: string
}

export async function answerPanelRequest(
  identity: TokenIdentity,
  url: URL,
  input: {
    method: string
    headers?: Record<string, string>
    body?: string
    base64?: string
    /** A body that came ahead in parts (uploads.ts). */
    bytes?: Buffer<ArrayBuffer>
    part?: number
    /** For the server's own reading, which no app has to carry. */
    whole?: boolean
    signal?: AbortSignal
  }
): Promise<PanelResponse> {
  const headers = new Headers()
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (SENT_HEADERS.includes(name.toLowerCase())) headers.set(name, value)
  }
  const body =
    input.bytes ??
    (input.base64 !== undefined
      ? Buffer.from(input.base64, "base64")
      : input.body)
  const response = await (
    await routes()
  ).fetch(
    new Request(url, {
      method: input.method,
      headers,
      ...(body !== undefined && input.method !== "GET" ? { body } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    }),
    { identity }
  )
  const kept: Record<string, string> = {}
  response.headers.forEach((value, name) => {
    if (KEPT_HEADERS.includes(name) || name.startsWith("x-worktable-"))
      kept[name] = value
  })
  const answer = { status: response.status, headers: kept }
  if (response.status === 204 || response.status === 304) return answer
  const size = Number(response.headers.get("content-length") ?? 0)
  if (size > MAX_BYTES) {
    await response.body?.cancel()
    return tooLarge()
  }
  const bytes = Buffer.from(await response.arrayBuffer())
  if (bytes.length > MAX_BYTES) return tooLarge()
  const most = isSpaceGuest(identity) ? GUEST_PART_BYTES : PANEL_PART_BYTES
  const parts = input.whole ? 1 : Math.max(1, Math.ceil(bytes.length / most))
  const part = input.part ?? 0
  if (part >= parts) return { status: 416, headers: {} }
  const slice =
    parts === 1
      ? bytes
      : bytes.subarray(part * most, (part + 1) * most)
  const type = response.headers.get("content-type") ?? ""
  // A part can end inside a character, so only a whole body goes as text.
  const readable =
    parts === 1 && /^(?:text\/|application\/(?:json|javascript)|image\/svg)/.test(type)
  return {
    ...answer,
    ...(readable
      ? { text: slice.toString("utf8") }
      : { base64: slice.toString("base64") }),
    ...(parts > 1
      ? { parts, whole: createHash("sha256").update(bytes).digest("base64url") }
      : {}),
  }
}

function tooLarge(): PanelResponse {
  return {
    status: 413,
    headers: { "content-type": "application/json" },
    text: JSON.stringify({
      error: "This file is too large to show here. Open it in Worktable.",
      code: "PANEL_TOO_LARGE",
    }),
  }
}
