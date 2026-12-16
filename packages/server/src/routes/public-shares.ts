import { publicThreadRouter } from "./thread-guests.ts"
import { getDocumentSharingConfig } from "../linked-sharing.ts"
import {
  embeddedFilesUnchanged,
  inlineSharedImages,
  type EmbeddedFile,
} from "../share-images.ts"
import { htmlIconsEnabled } from "../html-icons.ts"
import { HTML_QR_VERSION } from "../html-qr.ts"
import { createPublicVisitorCommentsRouter } from "./public-visitor-comments.ts"
import { createPublicShareViewsRouter } from "./public-share-views.ts"
import { visitorCommentNamespace } from "../visitor-comment-access.ts"
import { commentPause } from "../visitor-comment-store.ts"
import { linkBridge } from "../link-bridge.ts"
import { LinkToolChanged, readLinkTool } from "../link-tool.ts"
import { previewBrowserFailed } from "../document-preview-browser.ts"
import { captureShareCard, shareCardRevision } from "../share-card-preview.ts"
import {
  SHARE_UNLOCK_HEADER,
  SHARE_CODE_HEADER,
  ShareCode,
  SHARE_VIEW_HEADERS,
  ShareUnlockRequest,
} from "@worktable/hosted-contract"
import {
  mintShareTicket,
  mintLegacyFrameTicket,
  legacyFrameToken,
  SharePasswordBusy,
  verifyShareLinkPassword,
  SharePasswordLimited,
} from "../share-link-credentials.ts"
import { createHash } from "node:crypto"
import { SOURCE_URL } from "../release-info.ts"
import { Hono, type Context } from "hono"
import {
  PUBLIC_SHARE_STATUS,
  SHARE_PREVIEW_CARD_HEADER,
  PublicShareProjection,
} from "@worktable/hosted-contract"
import {
  getHostedDocumentSharingConfig,
  SHARE_CAPABILITY_HEADER,
} from "../hosted.ts"
import { acceptsGzip, gzipAsync } from "../http-compression.ts"
import {
  renderPublicDocProjection,
  renderPublicHtmlProjection,
} from "../public-share-renderer.ts"
import { resolveDocumentShare } from "../share-store.ts"
import {
  currentSharingPolicy,
  effectiveExpiresAt,
  legacyShareHeldBack,
} from "../share-policy.ts"
import {
  readShareLinkDocument,
  resolveShareLinkView,
  shareLinkStillOpens,
  type ShareLinkView,
} from "../share-link-views.ts"
import {
  noteShareLinkUsed,
  shareUnlockSecret,
  readShareTokenForShortCode,
  onShareLinksChanged,
  ShareLinksStoreError,
} from "../share-links-store.ts"
import {
  readSharedArtifact,
  type ReadableSharedArtifact,
} from "../shared-artifact.ts"

const COMMON_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive, nosnippet, noimageindex",
  "X-Content-Type-Options": "nosniff",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()",
} as const

function projectionHeaders(): Headers {
  return new Headers({
    ...COMMON_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Cross-Origin-Resource-Policy": "same-origin",
  })
}

function contentHeaders(shareOrigin: string, live = false): Headers {
  return new Headers({
    ...COMMON_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "Origin-Agent-Cluster": "?1",
    "Content-Security-Policy": [
      live
        ? "sandbox allow-scripts allow-forms"
        : "sandbox allow-popups allow-popups-to-escape-sandbox",
      "default-src 'none'",
      live ? "script-src 'unsafe-inline'" : "script-src 'none'",
      "style-src 'unsafe-inline'",
      live ? "img-src data: blob:" : "img-src data:",
      live ? "font-src data: 'self'" : "font-src data:",
      "connect-src 'none'",
      "media-src 'none'",
      "object-src 'none'",
      "frame-src 'none'",
      "worker-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      `frame-ancestors ${shareOrigin}`,
    ].join("; "),
  })
}

function htmlResponse(
  request: Request,
  body: string,
  status: number,
  headers: Headers
): Response {
  return new Response(request.method === "HEAD" ? null : body, {
    status,
    headers,
  })
}

function unavailable(
  request: Request,
  content = false,
  shareOrigin?: string
): Response {
  const headers =
    content && shareOrigin ? contentHeaders(shareOrigin) : projectionHeaders()
  return htmlResponse(request, "", 404, headers)
}

/** Too many pages are rendering; the gateway shows its waiting page. */
function busy(
  request: Request,
  content: boolean,
  shareOrigin: string
): Response {
  const headers = content ? contentHeaders(shareOrigin) : projectionHeaders()
  headers.set("Retry-After", "5")
  return htmlResponse(
    request,
    content ? "" : JSON.stringify({ error: "Busy", code: "BUSY" }),
    PUBLIC_SHARE_STATUS.BUSY,
    headers
  )
}

// ── Rendered pages ───────────────────────────────────────────
//
// Rendering (BlockNote and JSDOM) is most of a view's cost, so recent pages
// are kept by share and artifact revision. Every view resolves its share
// first, so a revoked share never reaches this cache, and a page is kept only
// if its share was still current after the artifact was read.

const MAX_RENDERED_PAGES = 64
// A quarter of this is the largest page kept: room for one whose images
// reach their budget (space-images.ts), about 5.4 MB once encoded.
const MAX_RENDERED_BYTES = 32 * 1024 * 1024

interface RenderedPage {
  revision: string
  body: string
  bytes: number
  gzip?: ReturnType<typeof gzipAsync>
  /** The files the page embeds, so a page whose images changed renders again. */
  embeds?: EmbeddedFile[]
}

const renderedPages = new Map<string, RenderedPage>()
const renderingPages = new Map<string, Promise<RenderedPage | null>>()
let renderedBytes = 0

function forgetPage(key: string): void {
  const page = renderedPages.get(key)
  if (!page) return
  renderedPages.delete(key)
  renderedBytes -= page.bytes
}

function rememberPage(
  key: string,
  revision: string,
  body: string,
  embeds: EmbeddedFile[] = []
): RenderedPage {
  const page = {
    revision,
    body,
    bytes: Buffer.byteLength(body),
    ...(embeds.length > 0 ? { embeds } : {}),
  }
  forgetPage(key)
  // One large page must not push every other share out of the cache.
  if (page.bytes > MAX_RENDERED_BYTES / 4) return page
  renderedPages.set(key, page)
  renderedBytes += page.bytes
  for (const [oldest, old] of renderedPages) {
    if (
      renderedPages.size <= MAX_RENDERED_PAGES &&
      renderedBytes <= MAX_RENDERED_BYTES
    ) {
      break
    }
    renderedPages.delete(oldest)
    renderedBytes -= old.bytes
  }
  return page
}

// Pages of links (v2) are kept by link, surface, path and content revision,
// so a hit needs neither the content nor a second lookup: the link was live
// when this request resolved it, and the revision names the content. A
// revoked or edited link's pages are dropped at once.

function linkPageKey(
  linkId: string,
  surface: "projection" | "content",
  path: string,
  revision: string,
  title: string
): string {
  // The outer page shows the title, which an HTML Doc keeps apart from its
  // content.
  const key = `${linkId}\0${surface}\0${path}\0${revision}`
  return surface === "projection" ? `${key}\0${title}` : key
}

function forgetLinkPages(linkId: string): void {
  const prefix = `${linkId}\0`
  for (const key of [...renderedPages.keys()]) {
    if (key.startsWith(prefix)) forgetPage(key)
  }
}

onShareLinksChanged((ids) => {
  for (const id of ids) forgetLinkPages(id)
})

// Rendering a missed page is the expensive part of a view. A few run at
// once, a few more wait, and the rest are told to come back.
const RENDER_CONCURRENCY = 2
const RENDER_QUEUE = 16
let rendersRunning = 0
const renderWaiting: Array<() => void> = []
const renderingLinkPages = new Map<
  string,
  Promise<RenderedPage | null | "busy">
>()

async function withRenderSlot<T>(
  render: () => Promise<T>
): Promise<T | "busy"> {
  if (rendersRunning < RENDER_CONCURRENCY) rendersRunning++
  else if (renderWaiting.length >= RENDER_QUEUE) return "busy"
  else await new Promise<void>((resolve) => renderWaiting.push(resolve))
  try {
    return await render()
  } finally {
    // The slot passes straight to the next waiter.
    const next = renderWaiting.shift()
    if (next) next()
    else rendersRunning--
  }
}

/** A Doc link's page. */
async function renderLinkBody(view: ShareLinkView): Promise<RenderedPage | null> {
  const document = await readShareLinkDocument(view)
  if (!document) return null
  // The images the Doc embeds from its Space show in the page itself.
  const inlined = await inlineSharedImages(
    view.link.spaceId,
    view.path,
    document.content
  )
  const embeds = inlined.embeds
  const body = JSON.stringify(
    PublicShareProjection.parse({
      kind: "doc",
      sourceUrl: SOURCE_URL,
      format: document.format,
      title: document.title,
      projectionHtml: await renderPublicDocProjection(
        inlined.content,
        document.format
      ),
    })
  )
  const revision = document.revision
  // Rendering takes a while: a link revoked or held back meanwhile gets
  // neither this page nor a cached one. One statement, on a miss only.
  if (!shareLinkStillOpens(view.link)) return null
  // Kept under the revision that was read, which may be newer than the one
  // the request looked up.
  return rememberPage(
    linkPageKey(view.link.id, "projection", view.path, revision, view.title),
    revision,
    body,
    embeds
  )
}

/** The link's page at its current revision, rendering it at most once. */
async function renderLinkPage(
  view: ShareLinkView,
  surface: "projection" | "content"
): Promise<RenderedPage | null | "busy"> {
  // An HTML Doc runs for its visitors: its page is the tool itself.
  if (view.link.kind === "html")
    return withRenderSlot(async () => {
      const tool = await readLinkTool(view)
      if (!tool) return null
      const key = linkPageKey(
        view.link.id,
        surface,
        view.path,
        `${view.link.grantRevision}:${tool.revision}`,
        view.title
      )
      const cached = renderedPages.get(key)
      if (cached) return cached
      const body =
        surface === "content"
          ? tool.html
          : JSON.stringify({
              kind: "html",
              sourceUrl: SOURCE_URL,
              title: view.title,
            })
      return rememberPage(key, tool.revision, body)
    })
  if (view.revision === null) {
    return withRenderSlot(() => renderLinkBody(view))
  }
  const key = linkPageKey(
    view.link.id,
    surface,
    view.path,
    view.revision,
    view.title
  )
  const cached = renderedPages.get(key)
  // A page's images can change while the Doc doesn't: then it renders again.
  if (
    cached &&
    (!cached.embeds || (await embeddedFilesUnchanged(view.link.spaceId, cached.embeds)))
  ) {
    renderedPages.delete(key)
    renderedPages.set(key, cached)
    return cached
  }
  if (cached) forgetPage(key)
  // Requests for the same page wait for one render.
  let rendering = renderingLinkPages.get(key)
  if (!rendering) {
    rendering = withRenderSlot(() => renderLinkBody(view))
    renderingLinkPages.set(key, rendering)
    void rendering
      .finally(() => renderingLinkPages.delete(key))
      .catch(() => undefined)
  }
  return rendering
}

function pageKeys(token: string): string[] {
  return [`projection:${token}`, `content:${token}`]
}

interface ResolvedShare {
  token: string
  artifact: ReadableSharedArtifact
}

async function resolveRequest(request: Request): Promise<ResolvedShare | null> {
  const token = request.headers.get(SHARE_CAPABILITY_HEADER) ?? ""
  // The lifecycle lock covers only the lookup; see renderedPage.
  const share = await resolveDocumentShare(token)
  // The owner policy holds back links not yet moved from the earlier file.
  if (!share || legacyShareHeldBack(share)) {
    for (const key of pageKeys(token)) forgetPage(key)
    return null
  }
  const artifact = await readSharedArtifact(share)
  return artifact ? { token, artifact } : null
}

async function legacyShareStillOpens(token: string): Promise<boolean> {
  const share = await resolveDocumentShare(token)
  return Boolean(share && !legacyShareHeldBack(share))
}

/** The page for this share and artifact revision, rendering it at most once. */
async function renderedPage(
  key: string,
  resolved: ResolvedShare,
  render: () => Promise<string> | string
): Promise<RenderedPage | null> {
  const revision = createHash("sha256")
    .update(JSON.stringify(resolved.artifact))
    .digest("base64url")
  const cached = renderedPages.get(key)
  if (cached?.revision === revision) {
    if (!(await legacyShareStillOpens(resolved.token))) return null
    renderedPages.delete(key)
    renderedPages.set(key, cached)
    return cached
  }

  const renderKey = `${key}\0${revision}`
  let rendering = renderingPages.get(renderKey)
  if (!rendering) {
    rendering = (async () => {
      const body = await render()
      // The artifact was read after the lookup released the lifecycle lock.
      // Shares are revoked before their path changes owner, so a share that
      // is still current proves the read was this share's artifact.
      if (!(await legacyShareStillOpens(resolved.token))) return null
      return rememberPage(key, revision, body)
    })()
    renderingPages.set(renderKey, rendering)
    void rendering
      .finally(() => renderingPages.delete(renderKey))
      .catch(() => undefined)
  }
  return rendering
}

async function pageResponse(
  request: Request,
  page: RenderedPage,
  headers: Headers
): Promise<Response> {
  headers.set("Vary", "Accept-Encoding")
  const gzip =
    page.bytes >= 1024 &&
    acceptsGzip(request.headers.get("Accept-Encoding") ?? "")
  if (gzip) headers.set("Content-Encoding", "gzip")
  if (request.method === "HEAD") {
    return new Response(null, { status: 200, headers })
  }
  return new Response(
    gzip ? await (page.gzip ??= gzipAsync(page.body)) : page.body,
    { status: 200, headers }
  )
}

/** The caller must admit requests before mounting this capability-only router. */
export function createPublicSharesRouter(
  getShareOrigin: () => string | null = () =>
    getHostedDocumentSharingConfig()?.shareOrigin ?? null,
  options: { trustedLinkIngress?: boolean } = {}
): Hono {
  const router = new Hono()
  router.route(
    "/thread",
    publicThreadRouter(options.trustedLinkIngress, getShareOrigin)
  )
  router.route(
    "/comments",
    createPublicVisitorCommentsRouter(options.trustedLinkIngress)
  )
  // Views come only from the gateway; Link ingress doesn't carry them yet.
  if (!options.trustedLinkIngress)
    router.route("/visit", createPublicShareViewsRouter())
  router.post("/bridge", linkBridge(getShareOrigin))
  router.onError((error, c) => {
    if (error instanceof SharePasswordLimited) {
      const headers = projectionHeaders()
      headers.set("Retry-After", String(error.retryAfter))
      return Response.json(
        { code: "RATE_LIMITED" },
        { status: PUBLIC_SHARE_STATUS.RATE_LIMITED, headers }
      )
    }
    if (error instanceof SharePasswordBusy || error instanceof LinkToolChanged)
      return busy(
        c.req.raw,
        c.req.path.endsWith("/content"),
        getShareOrigin() ?? ""
      )
    console.error(
      "[public-share] unavailable:",
      error instanceof Error ? error.name : "error"
    )
    return unavailable(
      c.req.raw,
      c.req.path.endsWith("/content"),
      getShareOrigin() ?? undefined
    )
  })

  /**
   * Serve a link from the links store, or null when the token is not one of
   * its links and the older share store answers instead.
   */
  async function serveLink(
    c: Context,
    surface: "projection" | "content",
    shareOrigin: string
  ): Promise<Response | null> {
    const content = surface === "content"
    let view: Awaited<ReturnType<typeof resolveShareLinkView>>
    try {
      view = await resolveShareLinkView(
        c.req.raw.headers.get(SHARE_CAPABILITY_HEADER) ?? "",
        { content, unlock: c.req.header(SHARE_UNLOCK_HEADER) }
      )
    } catch (error) {
      // A store this binary cannot open serves none of its links, and its
      // policy, which can't be checked, holds older links back too.
      if (error instanceof ShareLinksStoreError) return null
      throw error
    }
    if (view === null) return null
    if (view === "expired")
      return htmlResponse(
        c.req.raw,
        JSON.stringify({ code: "EXPIRED" }),
        PUBLIC_SHARE_STATUS.EXPIRED,
        projectionHeaders()
      )
    if (view === "password-required")
      return htmlResponse(
        c.req.raw,
        JSON.stringify({ code: "PASSWORD_REQUIRED" }),
        PUBLIC_SHARE_STATUS.PASSWORD_REQUIRED,
        projectionHeaders()
      )
    if (view === "unavailable" || (content && view.link.kind !== "html")) {
      return unavailable(c.req.raw, content, shareOrigin)
    }
    const page = await renderLinkPage(view, surface)
    if (page === "busy") return busy(c.req.raw, content, shareOrigin)
    if (!page) return unavailable(c.req.raw, content, shareOrigin)
    let response: Response
    const frameTicket = view.link.kind === "html"
    if (!content && (frameTicket || view.link.level === "comment")) {
      const projection = JSON.parse(page.body)
      const headers = projectionHeaders()
      if (view.link.level === "comment") {
        const context = await visitorCommentNamespace()
        if (context.epoch !== view.link.workspaceEpoch)
          return unavailable(c.req.raw)
        projection.comments = {
          accepting:
            view.policy.allowComments &&
            view.link.comments.acceptComments &&
            !commentPause(context.worktableId, view.link.id),
          // The gateway requires both; visitors see only their own
          // comments, always under a name.
          anonymousAllowed: false,
          visitorsSee: "own",
        }
      }
      if (frameTicket) {
        if (!view.ticketSecret) return busy(c.req.raw, false, shareOrigin)
        const ticket = mintShareTicket(
          view.ticketSecret,
          view.link,
          "frame",
          view.expiresAt
        )
        if (!ticket) return unavailable(c.req.raw)
        projection.contentTicket = ticket.ticket
        projection.live = { rev: page.revision, poll: 30 }
        if (
          !view.link.hasPassword &&
          view.link.previewImage &&
          !previewBrowserFailed()
        ) {
          const preview = mintShareTicket(
            view.ticketSecret,
            view.link,
            "preview",
            view.expiresAt
          )
          if (preview) {
            headers.set(
              SHARE_PREVIEW_CARD_HEADER,
              JSON.stringify({
                ticket: preview.ticket,
                rev: shareCardRevision(view, page.revision),
              })
            )
          }
        }
      }
      // Tickets are minted per response; cached projections contain no ticket
      // that could expire while the document's content revision stays current.
      response = new Response(
        c.req.method === "HEAD" ? null : JSON.stringify(projection),
        { headers }
      )
    } else if (content) {
      const headers = contentHeaders(shareOrigin, true)
      const etag = `"${page.revision}"`
      headers.set("ETag", etag)
      response =
        c.req.header("If-None-Match") === etag
          ? new Response(null, { status: 304, headers })
          : await pageResponse(c.req.raw, page, headers)
    } else {
      response = await pageResponse(c.req.raw, page, projectionHeaders())
    }
    // Covers cached pages, compression and password changes during rendering.
    if (
      !shareLinkStillOpens(view.link, view.policyRevision, {
        comments: !content && view.link.level === "comment",
      })
    )
      return unavailable(c.req.raw, content, shareOrigin)
    // A HEAD request or a chat app's link preview isn't someone opening it.
    if (
      c.req.method !== "HEAD" &&
      !c.req.header(SHARE_VIEW_HEADERS.PREVIEW)
    )
      noteShareLinkUsed(view.link)
    return response
  }

  async function renderOuterShare(c: Context): Promise<Response> {
    const shareOrigin = getShareOrigin()
    if (!shareOrigin) return unavailable(c.req.raw)
    const link = await serveLink(c, "projection", shareOrigin)
    if (link) return link
    const resolved = await resolveRequest(c.req.raw)
    if (!resolved) return unavailable(c.req.raw)

    const { artifact } = resolved
    const page = await renderedPage(
      `projection:${resolved.token}`,
      resolved,
      async () =>
        JSON.stringify(
          artifact.kind === "doc"
            ? PublicShareProjection.parse({
                kind: "doc",
                sourceUrl: SOURCE_URL,
                format: artifact.format,
                title: artifact.title,
                projectionHtml: await renderPublicDocProjection(
                  artifact.content,
                  artifact.format
                ),
              })
            : PublicShareProjection.parse({
                kind: "html",
                sourceUrl: SOURCE_URL,
                title: artifact.title,
              })
        )
    )
    if (!page) return unavailable(c.req.raw)
    let response: Response
    if (artifact.kind === "html") {
      const secret = shareUnlockSecret()
      if (!secret) return busy(c.req.raw, false, shareOrigin)
      const share = await resolveDocumentShare(resolved.token)
      if (!share || legacyShareHeldBack(share)) return unavailable(c.req.raw)
      const ticket = mintLegacyFrameTicket(
        secret,
        resolved.token,
        effectiveExpiresAt(
          { createdAt: Date.parse(share.createdAt), expiresAt: null },
          currentSharingPolicy()
        )
      )
      if (!ticket) return unavailable(c.req.raw)
      response = new Response(
        c.req.method === "HEAD"
          ? null
          : JSON.stringify({ ...JSON.parse(page.body), contentTicket: ticket }),
        { headers: projectionHeaders() }
      )
    } else response = await pageResponse(c.req.raw, page, projectionHeaders())
    return (await legacyShareStillOpens(resolved.token))
      ? response
      : unavailable(c.req.raw)
  }

  async function renderHtmlContent(c: Context): Promise<Response> {
    const shareOrigin = getShareOrigin()
    if (!shareOrigin) return unavailable(c.req.raw, true)
    const capability = c.req.header(SHARE_CAPABILITY_HEADER) ?? ""
    let request = c.req.raw
    if (capability.startsWith("lf1.")) {
      const secret = shareUnlockSecret()
      const token = secret ? legacyFrameToken(secret, capability) : null
      if (!token) return unavailable(c.req.raw, true, shareOrigin)
      const headers = new Headers(c.req.raw.headers)
      headers.set(SHARE_CAPABILITY_HEADER, token)
      request = new Request(c.req.raw, { headers })
    } else {
      const link = await serveLink(c, "content", shareOrigin)
      if (link) return link
    }
    const resolved = await resolveRequest(request)
    const artifact = resolved?.artifact
    if (!resolved || artifact?.kind !== "html") {
      return unavailable(c.req.raw, true, shareOrigin)
    }
    // Whether icons are drawn is part of the render.
    const icons = htmlIconsEnabled() ? "icons" : "plain"
    const page = await renderedPage(
      `content:${resolved.token}:${icons}:${HTML_QR_VERSION}`,
      resolved,
      () => renderPublicHtmlProjection(artifact.html)
    )
    if (!page) return unavailable(c.req.raw, true, shareOrigin)
    const response = await pageResponse(
      c.req.raw,
      page,
      contentHeaders(shareOrigin)
    )
    return (await legacyShareStillOpens(resolved.token))
      ? response
      : unavailable(c.req.raw, true, shareOrigin)
  }

  router.post("/short", async (c) => {
    const config = getDocumentSharingConfig()
    const code = ShareCode.safeParse(c.req.header(SHARE_CODE_HEADER))
    if (!config?.shareName || !getShareOrigin() || !code.success)
      return unavailable(c.req.raw)
    try {
      const token = readShareTokenForShortCode(code.data)
      if (!token) return unavailable(c.req.raw)
      const view = await resolveShareLinkView(token, {
        allowLocked: true,
        revision: false,
      })
      if (
        !view ||
        typeof view === "string" ||
        !shareLinkStillOpens(view.link, view.policyRevision)
      )
        return unavailable(c.req.raw)
      const url = `${config.shareOrigin}/s/${encodeURIComponent(config.workspaceId)}/${token}`
      return c.json({ url }, 200, { "Cache-Control": "no-store" })
    } catch (error) {
      if (error instanceof ShareLinksStoreError)
        return busy(c.req.raw, false, config.shareOrigin)
      throw error
    }
  })

  router.post("/unlock", async (c) => {
    if (!getShareOrigin()) return unavailable(c.req.raw)
    const input = ShareUnlockRequest.safeParse(
      await c.req.json().catch(() => null)
    )
    if (!input.success) return unavailable(c.req.raw)
    const capability = c.req.header(SHARE_CAPABILITY_HEADER) ?? ""
    const view = await resolveShareLinkView(capability, { allowLocked: true })
    if (
      !view ||
      typeof view === "string" ||
      !view.link.passwordHash ||
      !view.ticketSecret
    )
      return unavailable(c.req.raw)
    if (
      !(await verifyShareLinkPassword(
        view.link,
        input.data.password,
        view.link.passwordHash
      ))
    ) {
      return Response.json(
        { code: "PASSWORD_REQUIRED" },
        {
          status: PUBLIC_SHARE_STATUS.PASSWORD_REQUIRED,
          headers: projectionHeaders(),
        }
      )
    }
    // Hashing awaits native work. A concurrent revoke/password/flag/policy
    // change must not issue a ticket for the state we verified earlier.
    if (!shareLinkStillOpens(view.link)) return unavailable(c.req.raw)
    const ticket = mintShareTicket(
      view.ticketSecret,
      view.link,
      "unlock",
      view.expiresAt
    )
    return ticket
      ? Response.json(ticket, { headers: projectionHeaders() })
      : unavailable(c.req.raw)
  })

  async function renderShareCard(c: Context): Promise<Response> {
    if (!getShareOrigin()) return unavailable(c.req.raw)
    const capability = c.req.header(SHARE_CAPABILITY_HEADER) ?? ""
    let view: Awaited<ReturnType<typeof resolveShareLinkView>>
    try {
      view = await resolveShareLinkView(capability, {
        preview: true,
        revision: false,
      })
    } catch (error) {
      if (error instanceof ShareLinksStoreError) return unavailable(c.req.raw)
      throw error
    }
    if (!view || typeof view === "string") return unavailable(c.req.raw)
    if (c.req.method === "HEAD") {
      if (previewBrowserFailed()) {
        return new Response(null, {
          status: PUBLIC_SHARE_STATUS.BUSY,
          headers: { ...COMMON_HEADERS, "Retry-After": "5" },
        })
      }
      return new Response(null, {
        status: 200,
        headers: {
          ...COMMON_HEADERS,
          "Content-Type": "image/png",
          "Cross-Origin-Resource-Policy": "cross-origin",
        },
      })
    }
    const card = await captureShareCard(view)
    if (card === null) return unavailable(c.req.raw)
    if (card === "unavailable") {
      return new Response(null, {
        status: PUBLIC_SHARE_STATUS.BUSY,
        headers: { ...COMMON_HEADERS, "Retry-After": "5" },
      })
    }
    return new Response(Buffer.from(card), {
      status: 200,
      headers: {
        ...COMMON_HEADERS,
        "Content-Type": "image/png",
        "Cross-Origin-Resource-Policy": "cross-origin",
      },
    })
  }

  router.on(["GET", "HEAD"], "/", renderOuterShare)
  router.on(["GET", "HEAD"], "/content", renderHtmlContent)
  router.on(["GET", "HEAD"], "/card", renderShareCard)
  router.all("*", (c) =>
    unavailable(
      c.req.raw,
      c.req.path.endsWith("/content"),
      getShareOrigin() ?? undefined
    )
  )
  return router
}

export const publicSharesRouter = createPublicSharesRouter()
