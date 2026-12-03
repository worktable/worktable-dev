// Renders a 1200x630 PNG preview card for a shared HTML Doc link using the
// exact HTML and data grant that visitors receive. Never widens access beyond
// the link's grant, never reads private Records when live data is off, and
// signals unavailability cleanly so Cloud falls back to the Worktable card.

import { createHash, randomUUID } from "node:crypto"
import { CanonicalIdSchema } from "@worktable/types"
import type { Page } from "playwright-core"
import {
  PreviewBrowserError,
  previewBrowserFailed,
  withPreviewPage,
} from "./document-preview-browser.ts"
import { effectiveLinkGrant, linkGrantOf } from "./link-grant.ts"
import { queryRecordsForLink } from "./link-query.ts"
import {
  linkDocumentGeneration,
  linkRecordGeneration,
  linkSchemaGeneration,
} from "./link-schema-generation.ts"
import { LinkToolChanged, readLinkTool, type LinkTool } from "./link-tool.ts"
import { fulfillPreviewFont } from "./preview-fonts.ts"
import { recordIndex, recordIndexEnabled } from "./record-index.ts"
import { readWidgetState } from "./record-store.ts"
import { onShareLinksChanged } from "./share-links-store.ts"
import { shareLinkStillOpens, type ShareLinkView } from "./share-link-views.ts"
import { runAsLinkVisitor, withLinkGrantRead } from "./team-policy.ts"
import { workspaceCacheKey } from "./workspace.ts"

export const SHARE_CARD_WIDTH = 1200
export const SHARE_CARD_HEIGHT = 630

const ORIGIN = "https://worktable-share-card.invalid"
const CARD_TIMEOUT_MS = 6_000
const READINESS_BUDGET_MS = 4_000
const MAX_QUERIES = 32
const MAX_REPLY_BYTES = 512 * 1024
const MAX_TOTAL_REPLY_BYTES = 2 * 1024 * 1024
const MAX_CARD_BYTES = 2 * 1024 * 1024
const MAX_CACHED_CARDS = 32
const MAX_CACHE_BYTES = 16 * 1024 * 1024

interface CachedCard {
  bytes: Uint8Array
  bytesLength: number
}

const cardCache = new Map<string, CachedCard>()
const renderingCards = new Map<
  string,
  Promise<Uint8Array | "unavailable" | null>
>()
let cardCacheBytes = 0

function forgetCard(key: string): void {
  const existing = cardCache.get(key)
  if (!existing) return
  cardCache.delete(key)
  cardCacheBytes -= existing.bytesLength
}

function rememberCard(key: string, bytes: Uint8Array): Uint8Array {
  const size = bytes.byteLength
  forgetCard(key)
  if (size > MAX_CARD_BYTES || size > MAX_CACHE_BYTES / 4) return bytes
  cardCache.set(key, { bytes, bytesLength: size })
  cardCacheBytes += size
  for (const [oldest, entry] of cardCache) {
    if (cardCache.size <= MAX_CACHED_CARDS && cardCacheBytes <= MAX_CACHE_BYTES)
      break
    cardCache.delete(oldest)
    cardCacheBytes -= entry.bytesLength
  }
  return bytes
}

export function forgetShareCardsForLinks(linkIds: readonly string[]): void {
  if (!linkIds.length) return
  const targets = new Set(linkIds)
  for (const key of [...cardCache.keys()]) {
    const linkId = key.split("\0", 2)[1]
    if (linkId && targets.has(linkId)) forgetCard(key)
  }
}

onShareLinksChanged(forgetShareCardsForLinks)

/** Revision stamp carried in og:image so chat apps pick up edits and live data changes. */
export function shareCardRevision(
  view: ShareLinkView,
  pageRevision: string
): string {
  const collections = Object.keys(view.link.grant?.collections ?? {})
  const recordsGen = collections.length
    ? linkRecordGeneration(view.link.spaceId, collections)
    : 0
  return createHash("sha256")
    .update(pageRevision)
    .update("\0")
    .update(view.link.grantRevision)
    .update("\0")
    .update(String(recordsGen))
    .digest("base64url")
    .slice(0, 22)
}

interface BrokerRequest {
  path?: unknown
  method?: unknown
  body?: unknown
}
interface BrokerReply {
  ok: boolean
  status: number
  body: unknown
}

function fail(status: number, code: string, error: string): BrokerReply {
  return { ok: false, status, body: { code, error } }
}

/**
 * Link-scoped data broker for share card capture. Mirrors `link-bridge.ts`:
 * queries go through `queryRecordsForLink` with the link's own grant, and
 * team state is readable only when the effective grant permits `team-read`.
 */
function createShareCardBroker(view: ShareLinkView, tool: LinkTool) {
  const savedGrant = linkGrantOf(view.link)
  const effective = savedGrant
    ? effectiveLinkGrant(savedGrant, tool.permissions, view.policy)
    : null
  let visitorState: Record<string, unknown> = {}
  let calls = 0
  let totalBytes = 0

  const bounded = (body: unknown): BrokerReply => {
    const size = Buffer.byteLength(JSON.stringify(body))
    totalBytes += size
    if (size > MAX_REPLY_BYTES || totalBytes > MAX_TOTAL_REPLY_BYTES)
      return fail(413, "PREVIEW_DATA_LIMIT", "Preview data exceeds its budget")
    return { ok: true, status: 200, body }
  }

  return async (request: BrokerRequest): Promise<BrokerReply> => {
    if (++calls > MAX_QUERIES)
      return fail(429, "LINK_BUSY", "Too many requests.")
    if (typeof request.path !== "string" || request.path.length > 2048)
      return fail(400, "INVALID_QUERY", "This request isn't valid.")
    const method = request.method === undefined ? "GET" : request.method

    if (request.path === "/link/state") {
      if (method === "GET") {
        let base: Record<string, unknown> = {}
        if (effective?.state === "team-read") {
          base = await runAsLinkVisitor(() =>
            withLinkGrantRead(view.link.spaceId, () =>
              readWidgetState(view.link.spaceId, view.path)
            )
          )
        }
        return bounded({
          state: { ...base, ...visitorState },
          visitorState: { ...visitorState },
        })
      }
      if (method === "PUT") {
        try {
          const parsed =
            typeof request.body === "string" ? JSON.parse(request.body) : null
          const next = parsed?.state
          if (next && typeof next === "object" && !Array.isArray(next)) {
            visitorState = next as Record<string, unknown>
          }
        } catch {
          return fail(400, "INVALID_QUERY", "The state isn't valid.")
        }
        return bounded({ state: { ...visitorState } })
      }
      return fail(405, "LINK_READ_ONLY", "This link is view only.")
    }

    const match = /^\/link\/records\/([^/]+)\/query$/.exec(request.path)
    if (!match || method !== "POST")
      return fail(403, "LINK_READ_ONLY", "This link is view only.")
    if (!savedGrant)
      return fail(403, "FORBIDDEN", "This link does not share live data.")
    let collectionId: string
    try {
      collectionId = decodeURIComponent(match[1]!)
    } catch {
      return fail(400, "INVALID_QUERY", "This request isn't valid.")
    }
    if (!CanonicalIdSchema.safeParse(collectionId).success)
      return fail(400, "INVALID_QUERY", "This request isn't valid.")
    let query: unknown = {}
    if (typeof request.body === "string" && request.body.length > 0) {
      if (request.body.length > 16 * 1024)
        return fail(400, "INVALID_QUERY", "This request isn't valid.")
      try {
        query = JSON.parse(request.body)
      } catch {
        return fail(400, "INVALID_QUERY", "This request isn't valid.")
      }
    }
    const response = await queryRecordsForLink(
      {
        linkId: view.link.id,
        spaceId: view.link.spaceId,
        path: view.path,
        grant: savedGrant,
        linkKey: tool.key,
      },
      collectionId,
      query,
      {
        policy: view.policy,
        permissions: tool.permissions,
        schemas: tool.schemas,
        loadRows: async (collection) => {
          const rows = recordIndexEnabled()
            ? recordIndex.listCollection(view.link.spaceId, collection, false)
            : null
          if (!rows)
            throw new PreviewBrowserError(
              "PREVIEW_BUSY",
              "Records are being indexed"
            )
          return rows
        },
      }
    )
    if (response.status !== 200) {
      return { ok: false, status: response.status, body: response.body }
    }
    return bounded(response.body)
  }
}

const SHARE_CARD_CSP = [
  "sandbox allow-scripts allow-forms",
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data: blob:",
  "font-src data: 'self'",
  "connect-src 'none'",
  "media-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "worker-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ")

async function renderShareCardOnPage(
  page: Page,
  view: ShareLinkView,
  tool: LinkTool
): Promise<Uint8Array> {
  const startedAt = Date.now()
  const deadline = startedAt + CARD_TIMEOUT_MS
  const readinessDeadline = startedAt + READINESS_BUDGET_MS
  const remaining = (until = deadline) => {
    const ms = until - Date.now()
    if (ms <= 0)
      throw new PreviewBrowserError(
        "PREVIEW_TIMEOUT",
        "Share preview card timed out"
      )
    return ms
  }

  const broker = createShareCardBroker(view, tool)
  const binding = `shareCard_${randomUUID().replaceAll("-", "")}`
  let pending = 0
  let lastActivity = Date.now()
  let loadedDocument = false
  let brokerFailed = false

  function requireSettledBroker(): void {
    if (brokerFailed || pending > 0) {
      throw new PreviewBrowserError(
        "PREVIEW_BUSY",
        "Share preview data is unavailable"
      )
    }
  }

  await page.setViewportSize({
    width: SHARE_CARD_WIDTH,
    height: SHARE_CARD_HEIGHT,
  })
  await page.emulateMedia({
    colorScheme: "light",
    reducedMotion: "reduce",
  })

  await page.exposeBinding(binding, async (source, message: unknown) => {
    if (
      source.frame !== page.mainFrame() ||
      !message ||
      typeof message !== "object"
    )
      return null
    const data = message as Record<string, unknown>
    if (data.type !== "request") return null
    pending++
    lastActivity = Date.now()
    try {
      const reply = await broker(data)
      if (reply.status === 429 || reply.status >= 500) brokerFailed = true
      return reply
    } catch {
      brokerFailed = true
      return fail(503, "LINK_BUSY", "Try again in a moment.")
    } finally {
      pending--
      lastActivity = Date.now()
    }
  })

  const host = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}iframe{display:block;border:0;width:100%;height:100%}</style></head><body><iframe id="artifact" name="worktable-theme:light" sandbox="allow-scripts allow-forms" referrerpolicy="no-referrer" src="/document"></iframe><script>
const frame=document.getElementById('artifact');
window.addEventListener('message',async event=>{
 if(event.source!==frame.contentWindow||!event.data||typeof event.data!=='object')return;
 const d=event.data;
 if(d.type!=='worktable.api.request'||typeof d.id!=='string'||d.id.length>256)return;
 const result=await window.${binding}({type:'request',path:d.path,method:d.method,body:d.body});
 if(result)frame.contentWindow.postMessage({type:'worktable.api.response',id:d.id,...result},'*');
});</script></body></html>`

  await page.route("**/*", async (route) => {
    const request = route.request()
    const url = request.url()
    if (
      request.method() === "GET" &&
      url === `${ORIGIN}/` &&
      request.frame() === page.mainFrame()
    ) {
      await route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: host,
        headers: {
          "Content-Security-Policy":
            "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-src 'self'; base-uri 'none'; form-action 'none'",
        },
      })
    } else if (
      request.method() === "GET" &&
      url === `${ORIGIN}/document` &&
      request.frame().parentFrame() === page.mainFrame() &&
      !loadedDocument
    ) {
      loadedDocument = true
      await route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: tool.html,
        headers: { "Content-Security-Policy": SHARE_CARD_CSP },
      })
    } else if (
      request.method() === "GET" &&
      url.startsWith(`${ORIGIN}/gateway/assets/`) &&
      request.resourceType() === "font"
    ) {
      const name = new URL(url).pathname.slice("/gateway/assets/".length)
      const bytes = await fulfillPreviewFont(`/fonts/${name}`)
      if (bytes) {
        await route.fulfill({
          contentType: name.endsWith(".woff") ? "font/woff" : "font/woff2",
          body: Buffer.from(bytes),
          headers: { "Access-Control-Allow-Origin": "*" },
        })
      } else {
        await route.abort("blockedbyclient")
      }
    } else {
      await route.abort("blockedbyclient")
    }
  })

  await page.goto(`${ORIGIN}/`, {
    waitUntil: "domcontentloaded",
    timeout: remaining(readinessDeadline),
  })
  const frame = page
    .frames()
    .find((item) => item.parentFrame() === page.mainFrame())
  if (!frame) throw new Error("Share card preview frame did not initialize")

  // Best-effort settle: wait for data queries, fonts, images, and two paints,
  // but still capture if an authored asset never settles before the budget.
  try {
    await frame.waitForLoadState("domcontentloaded", {
      timeout: Math.max(1, readinessDeadline - Date.now()),
    })
    for (;;) {
      if (Date.now() >= readinessDeadline) break
      while (pending > 0 || Date.now() - lastActivity < 150) {
        if (Date.now() >= readinessDeadline) break
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      const activity = lastActivity
      await Promise.race([
        frame.evaluate(async () => {
          await document.fonts.ready.catch(() => undefined)
          await Promise.all(
            Array.from(document.images).map((img) =>
              img.complete
                ? Promise.resolve()
                : new Promise<void>((resolve) => {
                    img.addEventListener("load", () => resolve(), {
                      once: true,
                    })
                    img.addEventListener("error", () => resolve(), {
                      once: true,
                    })
                  })
            )
          )
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
        }),
        new Promise((resolve) =>
          setTimeout(resolve, Math.max(1, readinessDeadline - Date.now()))
        ),
      ])
      if (pending === 0 && lastActivity === activity) break
    }
  } catch {
    // Proceed to screenshot if time remains.
  }

  requireSettledBroker()
  const buffer = await page.screenshot({
    type: "png",
    clip: { x: 0, y: 0, width: SHARE_CARD_WIDTH, height: SHARE_CARD_HEIGHT },
    timeout: remaining(deadline),
  })
  requireSettledBroker()
  return new Uint8Array(buffer)
}

/**
 * Capture (or return cached) 1200x630 PNG preview card for a shared HTML Doc.
 * Returns `null` when the link no longer opens for preview, or `"unavailable"`
 * when this host's preview browser cannot capture it right now.
 */
export async function captureShareCard(
  view: ShareLinkView
): Promise<Uint8Array | "unavailable" | null> {
  if (
    view.link.kind !== "html" ||
    view.link.hasPassword ||
    !view.link.previewImage
  )
    return null
  if (previewBrowserFailed()) return "unavailable"
  const tool = await readLinkTool(view).catch((error: unknown) => {
    if (error instanceof LinkToolChanged) return "unavailable" as const
    throw error
  })
  if (tool === "unavailable") return tool
  if (!tool) return null
  const { id, spaceId, grant, grantRevision, passwordRevision } = view.link
  const collections = Object.keys(grant?.collections ?? {})
  const recordsGen = collections.length
    ? linkRecordGeneration(spaceId, collections)
    : 0
  // Team state can change independently of the HTML and Records revisions.
  const cacheable = grant?.state !== "team-read"
  const key = [
    workspaceCacheKey(),
    id,
    spaceId,
    view.path,
    tool.revision,
    tool.generation,
    tool.schemaGeneration,
    grantRevision,
    passwordRevision,
    recordsGen,
    view.policyRevision,
  ].join("\0")

  const cached = cardCache.get(key)
  if (cached) {
    if (
      !shareLinkStillOpens(view.link, view.policyRevision, { preview: true })
    ) {
      forgetCard(key)
      return null
    }
    cardCache.delete(key)
    cardCache.set(key, cached)
    return cached.bytes
  }

  let pending = renderingCards.get(key)
  if (!pending) {
    pending = (async (): Promise<Uint8Array | "unavailable" | null> => {
      try {
        const bytes = await withPreviewPage(
          "html",
          (page) => renderShareCardOnPage(page, view, tool),
          {
            signal: AbortSignal.timeout(CARD_TIMEOUT_MS + 2_000),
            background: true,
          }
        )
        if (bytes.byteLength > MAX_CARD_BYTES) return "unavailable"
        if (
          !shareLinkStillOpens(view.link, view.policyRevision, {
            preview: true,
          })
        )
          return null
        if (
          linkDocumentGeneration(spaceId, view.path) !== tool.generation ||
          linkSchemaGeneration(spaceId, collections) !==
            tool.schemaGeneration ||
          (collections.length &&
            linkRecordGeneration(spaceId, collections) !== recordsGen)
        ) {
          return "unavailable"
        }
        return cacheable ? rememberCard(key, bytes) : bytes
      } catch (error) {
        if (error instanceof PreviewBrowserError) return "unavailable"
        console.error(
          "[public-share-card] capture failed:",
          error instanceof Error ? error.name : "error"
        )
        return "unavailable"
      }
    })()
    renderingCards.set(key, pending)
    void pending
      .finally(() => renderingCards.delete(key))
      .catch(() => undefined)
  }
  return pending
}
