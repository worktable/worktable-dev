import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Hono } from "hono"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import {
  ACTOR_HEADERS,
  GATEWAY_HEADER,
  PublicSharePreviewCard,
  SHARE_PREVIEW_CARD_HEADER,
  SHARE_CODE_HEADER,
} from "@worktable/hosted-contract"
import { JSDOM } from "jsdom"
import type { CreatedShareLink, DocumentShareLinks } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import {
  PreviewBrowserError,
  PreviewBrowserPool,
  runWithPreviewBrowserPool,
} from "./document-preview-browser.ts"
import { renameDocAndSync } from "./doc-rename.ts"
import { threadsRouter } from "./routes/threads.ts"
import { postThreadMessage } from "./thread-service.ts"
import { createToken, verifyToken } from "./token-store.ts"
import { resolveParticipant } from "./participant-store.ts"
import { secret } from "./thread-guest-store.ts"
import { closeVisitorCommentStores } from "./visitor-comment-store.ts"
import { ownerIdentity } from "./auth.ts"
import { OWNER_SETUP_KEY, setupSummary } from "./personal-setup.ts"
import { gatewayAdmits } from "./hosted.ts"
import { linkBudgets } from "./link-budget.ts"
import { linkGrantOf } from "./link-grant.ts"
import { publicSharesRouter } from "./routes/public-shares.ts"
import { sharesRouter } from "./routes/shares.ts"
import { setSpaceArchived, writeDoc, writeSpace } from "./store.ts"
import { closeShareLinkStores } from "./share-links-store.ts"
import { shareLinkWords } from "./share-link-address.ts"
import { expandHtmlQr } from "./html-qr.ts"
import { setWidgetArchived, updateWidgetMetadata } from "./widget-store.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const originalEnv = { ...process.env }
const gatewaySecret = "g".repeat(43)
let appDir: string
let workspaceDir: string

function app(): Hono {
  const next = new Hono()
  next.use("*", async (c, proceed) => {
    if (!gatewayAdmits(c.req.raw)) {
      return c.json({ error: "Forbidden" }, 403)
    }
    // As the app's auth sets it for a signed-in browser person.
    const actor = c.req.header(ACTOR_HEADERS.ID)
    if (actor)
      c.set("identity", {
        ...ownerIdentity(),
        principal: { id: actor, type: "human", displayName: "Owner" },
      })
    return proceed()
  })
  next.route("/api/threads", threadsRouter)
  next.route("/api/shares", sharesRouter)
  next.route("/public/share", publicSharesRouter)
  return next
}

function admittedHeaders(owner = false): HeadersInit {
  return {
    [GATEWAY_HEADER]: gatewaySecret,
    ...(owner
      ? {
          [ACTOR_HEADERS.ID]: "workos:user_owner",
          [ACTOR_HEADERS.TYPE]: "human",
          [ACTOR_HEADERS.NAME]: "Owner",
        }
      : {}),
  }
}

type Artifact = { kind: "doc" | "html"; spaceId: string; artifactKey: string }

async function ownerRequest(
  method: string,
  path: string,
  body?: unknown,
  owner = true
): Promise<Response> {
  return app().fetch(
    new Request(`http://tenant/api/shares/links${path}`, {
      method,
      headers: {
        ...admittedHeaders(owner),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
  )
}

function target(artifact: Artifact) {
  return {
    kind: artifact.kind,
    spaceId: artifact.spaceId,
    path: artifact.artifactKey,
  }
}

async function createLink(
  artifact: Artifact,
  extra: Record<string, unknown> = {}
): Promise<Response> {
  return ownerRequest("POST", "", { target: target(artifact), ...extra })
}

async function created(
  artifact: Artifact
): Promise<CreatedShareLink & { token: string }> {
  const response = await createLink(artifact)
  expect(response.status).toBe(201)
  const body = (await response.json()) as CreatedShareLink
  return { ...body, token: body.url.split("/").at(-1)! }
}

async function documentLinks(artifact: Artifact): Promise<DocumentShareLinks> {
  const query = new URLSearchParams(target(artifact))
  return (await (
    await ownerRequest("GET", `?${query}`)
  ).json()) as DocumentShareLinks
}

async function writeHtml(
  artifactKey: string,
  html: string,
  name = "Report",
  records: Record<string, { read: boolean }> = {}
): Promise<Artifact> {
  const manifestPath = join(workspaceDir, "worktable.workspace.json")
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`
  )
  const written = await createHtmlDocument({
    spaceId: "space",
    explicitId: artifactKey,
    name,
    html,
    createdBy: "test",
    permissions: {
      network: true,
      records,
      state: { read: true, write: true },
    },
    versionSource: "test",
    versionUpdatedBy: "test",
  })
  expect(written.error).toBeUndefined()
  return { kind: "html", spaceId: "space", artifactKey }
}

async function publicRequest(
  token: string,
  path = "/public/share",
  method = "GET",
  headers: Record<string, string> = {}
): Promise<Response> {
  return app().fetch(
    new Request(`http://tenant${path}`, {
      method,
      headers: {
        ...admittedHeaders(),
        ...headers,
        "x-worktable-share-capability": token,
      },
    })
  )
}

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-share-routes-app-"))
  workspaceDir = await mkdtemp(
    join(tmpdir(), "worktable-share-routes-workspace-")
  )
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  ensureWorkspaceManifest()
  process.env["WORKTABLE_HOSTED"] = "1"
  process.env["WORKTABLE_GATEWAY_SECRET"] = gatewaySecret
  process.env["WORKTABLE_OWNER_SUBJECT"] = "user_owner"
  process.env["WORKTABLE_CLOUD_WORKSPACE_ID"] = "workspace_cloud_123"
  process.env["WORKTABLE_SHARE_BASE_URL"] = "https://share.worktable.cloud"
  process.env["WORKTABLE_HTML_SHARE_BASE_URL"] =
    "https://html.worktable-usercontent.com"
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "space",
    name: "Test space",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
})

afterEach(async () => {
  closeVisitorCommentStores()
  closeShareLinkStores()
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)

  process.env = { ...originalEnv }
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

it("invites one guest through Cloud without exposing a tenant or a general thread session", async () => {
  process.env["WORKTABLE_SHARED_THREADS"] = "1"
  const owner = ownerIdentity()
  owner.principal.id = "workos:user_owner"
  const { token } = await createToken({ scopes: ["threads:*"], agent: "test" })
  const { participant } = await resolveParticipant((await verifyToken(token))!)
  const { threadId } = await postThreadMessage(owner, {
    location: { kind: "worktable" },
    to: participant.id,
    body: "Earlier private note",
    expectsReply: false,
    idempotencyKey: "first",
  })
  const settings = {
    access: "view",
    review: "both",
    agents: [],
    approveJoin: false,
    expiresAt: Date.now() + 60000,
  }
  const manage = (op: string, fingerprint?: string) =>
    app().request("/api/threads/" + threadId + "/guests", {
      method: "POST",
      headers: { ...admittedHeaders(true), "Content-Type": "application/json" },
      body: JSON.stringify({
        op,
        settings,
        note: "A new introduction",
        fingerprint,
      }),
    })
  const preview = await manage("preview")
  expect(preview.status).toBe(200)
  const { fingerprint } = (await preview.json()) as { fingerprint: string }
  const created = await manage("create", fingerprint)
  expect(created.status).toBe(200)
  const { link } = (await created.json()) as { link: string }
  const [url, capability] = link.split("#")
  expect(url).toBe("https://share.worktable.cloud/s/workspace_cloud_123/thread")
  const joinGuest = (viaGateway: boolean) =>
    app().request("/public/share/thread", {
      method: "POST",
      headers: {
        ...(viaGateway ? admittedHeaders() : {}),
        "Content-Type": "application/json",
        "x-worktable-share-capability": capability!,
      },
      body: JSON.stringify({ op: "join", device: secret(), name: "Guest" }),
    })
  expect((await joinGuest(false)).status).toBe(403)
  const joined = await joinGuest(true)
  expect(joined.status).toBe(200)
  const visible = await joined.text()
  expect(visible).toContain("A new introduction")
  expect(visible).not.toContain("Earlier private note")
}, 30000)

describe("Cloud document share HTTP boundary", () => {
  it("issues a stable short address that resolves through the gateway until revoked", async () => {
    const artifact: Artifact = { kind: "doc", spaceId: "space", artifactKey: "notes" }
    await writeDoc("space", "notes", "# Notes\n")
    const old = await created(artifact)
    process.env["WORKTABLE_SHARE_NAME"] = "d3m0"
    const createdResponse = await createLink(artifact, { label: "Short", password: "correct-horse-battery" })
    expect(createdResponse.status).toBe(201)
    const short = (await createdResponse.json()) as CreatedShareLink
    expect(short.url).toMatch(/^https:\/\/share\.worktable\.cloud\/d3m0\/[0-9a-hjkmnp-tv-z]{10}$/)
    closeShareLinkStores()
    const listed = await documentLinks(artifact)
    expect(listed.links.find((link) => link.id === short.link.id)?.url).toBe(short.url)
    expect(listed.links.find((link) => link.id === old.link.id)?.url).toBe(old.url)
    expect(short.link.pageNameInLink).toBe(false)
    // The page's name goes in only when the owner turns it on; the code stays.
    const named = async (pageNameInLink: boolean) => {
      const res = await ownerRequest("PATCH", `/${short.link.id}`, { pageNameInLink })
      expect(res.status).toBe(200)
      return ((await res.json()) as { link: { url: string; pageNameInLink: boolean } }).link
    }
    const withName = await named(true)
    expect(withName.pageNameInLink).toBe(true)
    expect(withName.url).toBe(short.url.replace("/d3m0/", "/d3m0/notes-"))
    expect((await documentLinks(artifact)).links.find((link) => link.id === short.link.id)?.url).toBe(withName.url)
    expect((await named(false)).url).toBe(short.url)
    expect(shareLinkWords("Café: Q4 plan / Draft!")).toBe("cafe-q4-plan-draft")
    expect(shareLinkWords("計画")).toBe("")
    expect(shareLinkWords("A very long page name that keeps going on and on")).toBe("a-very-long-page-name-that-keeps-going")
    const resolve = (admitted: boolean) => app().fetch(
      new Request("http://tenant/public/share/short", {
        method: "POST",
        headers: {
          ...(admitted ? admittedHeaders() : {}),
          [SHARE_CODE_HEADER]: short.url.split("/").at(-1)!,
        },
      })
    )
    expect((await resolve(false)).status).toBe(403)
    const response = await resolve(true)
    expect(response.status).toBe(200)
    const { url } = (await response.json()) as { url: string }
    expect(url).toMatch(/\/s\/workspace_cloud_123\/[A-Za-z0-9_-]{43}$/)
    expect((await publicRequest(url.split("/").at(-1)!)).status).toBe(401)
    expect((await ownerRequest("DELETE", `/${short.link.id}`)).status).toBe(200)
    expect((await resolve(true)).status).toBe(404)
  })

  it("creates a Doc link, serves the latest save anonymously, copies it again, and permanently stops it", async () => {
    const artifact = {
      kind: "doc" as const,
      spaceId: "space",
      artifactKey: "launch-plan",
    }
    await writeDoc(
      artifact.spaceId,
      artifact.artifactKey,
      `# First\n\nPrivate notes.\n\n${"Shared detail. ".repeat(80)}`
    )

    const forbidden = await ownerRequest(
      "POST",
      "",
      { target: target(artifact) },
      false
    )
    expect(forbidden.status).toBe(403)

    const linkMade = () => setupSummary(OWNER_SETUP_KEY).helpEvidence?.["link-made"]
    expect(linkMade()).toBeUndefined()
    const response = await createLink(artifact)
    expect(response.status).toBe(201)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    // The first link finishes Try Next's Share a Link.
    for (let attempt = 0; attempt < 200 && !linkMade(); attempt++) {
      // test-policy: external-readiness-backoff (help evidence saves off the write path)
      await Bun.sleep(5)
    }
    expect(linkMade()).toMatchObject({ spaceId: "space", path: "launch-plan" })
    const link = (await response.json()) as CreatedShareLink
    expect(link.url).toMatch(
      /^https:\/\/share\.worktable\.cloud\/s\/workspace_cloud_123\/[A-Za-z0-9_-]{43}$/
    )
    const token = link.url.split("/").at(-1)!

    const first = await publicRequest(token)
    expect(first.status).toBe(200)
    const firstProjection = (await first.json()) as {
      kind: "doc"
      format: "markdown"
      title: string
      projectionHtml: string
    }
    expect(firstProjection.title).toBe("First")
    expect(firstProjection.projectionHtml).toContain("Private notes.")
    const firstPage = new JSDOM(firstProjection.projectionHtml).window.document
    expect(
      [...firstPage.querySelectorAll("h1")].map((heading) =>
        heading.textContent?.trim()
      )
    ).toEqual(["First"])
    expect(firstProjection.format).toBe("markdown")
    expect(first.headers.get("Cache-Control")).toContain("no-store")
    expect(first.headers.get("Content-Type")).toContain("application/json")

    const compressed = await publicRequest(token, "/public/share", "GET", {
      "Accept-Encoding": "gzip",
    })
    expect(compressed.headers.get("Content-Encoding")).toBe("gzip")
    expect(compressed.headers.get("Vary")).toContain("Accept-Encoding")
    expect(
      JSON.parse(
        gunzipSync(new Uint8Array(await compressed.arrayBuffer())).toString()
      )
    ).toEqual(firstProjection)

    await writeDoc(
      artifact.spaceId,
      artifact.artifactKey,
      "# Second\n\nLatest save."
    )
    const latest = await publicRequest(token)
    const latestProjection = (await latest.json()) as {
      projectionHtml: string
    }
    expect(latestProjection.projectionHtml).toContain("Latest save.")

    // Its URL can be copied again later, by the owner who manages it.
    closeShareLinkStores()
    expect((await documentLinks(artifact)).links).toEqual([
      expect.objectContaining({ id: link.link.id, url: link.url }),
    ])

    expect(
      (await ownerRequest("DELETE", `/${link.link.id}`)).status
    ).toBe(200)
    const stopped = await publicRequest(token)
    expect(stopped.status).toBe(404)
    expect(await stopped.text()).toBe("")

    const reshared = await created(artifact)
    expect(reshared.url).not.toBe(link.url)
    expect((await publicRequest(token)).status).toBe(404)
  })

  it("keeps comment links and live data to the owner policy, and takes passwords", async () => {
    const doc = { kind: "doc" as const, spaceId: "space", artifactKey: "plan" }
    await writeDoc(doc.spaceId, doc.artifactKey, "# Plan")
    const refused = async (extra: Record<string, unknown>, code: string) => {
      const response = await createLink(doc, extra)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ code })
    }
    await refused({ level: "comment" }, "LEVEL_NOT_AVAILABLE")
    await refused(
      {
        grant: {
          version: 1,
          collections: {},
          limits: { rowsPerQuery: 200, queriesPerMinute: 120, rowsPerHour: 10_000 },
          state: "visitor",
        },
      },
      "LIVE_NOT_AVAILABLE"
    )
    const link = await created(doc)
    expect((await publicRequest(link.token, "/public/share/comments")).status).toBe(
      404
    )
    expect(
      (
        await publicRequest(link.token, "/public/share/bridge", "POST", {
          "Content-Type": "application/json",
        })
      ).status
    ).toBe(404)

    // An HTML Doc's password link: the visitor unlocks it, and its frame
    // takes a ticket, since the unlock cookie stays on the share origin.
    const artifact = await writeHtml("report", "<h1>Quarterly report</h1>")
    const password = "test-only visitor password"
    const response = await createLink(artifact, { password })
    expect(response.status).toBe(201)
    const locked = (await response.json()) as CreatedShareLink
    expect(locked.link.hasPassword).toBe(true)
    const token = locked.url.split("/").at(-1)!
    expect((await publicRequest(token)).status).toBe(401)
    expect((await publicRequest(token, "/public/share/content")).status).toBe(404)
    const unlock = (value: string) =>
      app().fetch(
        new Request("http://tenant/public/share/unlock", {
          method: "POST",
          headers: {
            ...admittedHeaders(),
            "Content-Type": "application/json",
            "x-worktable-share-capability": token,
          },
          body: JSON.stringify({ password: value }),
        })
      )
    expect((await unlock("wrong password")).status).toBe(401)
    const unlocked = await unlock(password)
    expect(unlocked.status).toBe(200)
    const { ticket } = (await unlocked.json()) as { ticket: string }
    const outer = await publicRequest(token, "/public/share", "GET", {
      "x-worktable-share-unlock": ticket,
    })
    expect(outer.status).toBe(200)
    const projection = (await outer.json()) as { contentTicket?: string }
    const frame = await publicRequest(
      projection.contentTicket!,
      "/public/share/content"
    )
    expect(frame.status).toBe(200)
    expect(await frame.text()).toContain("Quarterly report")

    // Removed, the link opens for anyone who has it.
    expect(
      (await ownerRequest("PATCH", `/${locked.link.id}`, { password: null }))
        .status
    ).toBe(200)
    expect((await publicRequest(token)).status).toBe(200)
  })

  it("follows a Doc through a rename and gives malformed tokens the same page", async () => {
    const artifact = {
      kind: "doc" as const,
      spaceId: "space",
      artifactKey: "old-name",
    }
    await writeDoc(artifact.spaceId, artifact.artifactKey, "# Rename me")
    const { token } = await created(artifact)
    expect(
      (await renameDocAndSync("space", "old-name", "new-name")).error
    ).toBeNull()
    expect((await publicRequest(token)).status).toBe(200)

    const unknown = await publicRequest("A".repeat(43))
    const malformed = await publicRequest("not-a-token")
    expect(unknown.status).toBe(404)
    expect(malformed.status).toBe(404)
    expect(await unknown.text()).toBe(await malformed.text())
  })

  it("does not revoke a link while its existing artifact is temporarily unreadable", async () => {
    const artifact = {
      kind: "doc" as const,
      spaceId: "space",
      artifactKey: "external-edit",
    }
    await writeDoc(artifact.spaceId, artifact.artifactKey, [])
    const link = await created(artifact)
    const path = join(
      workspaceDir,
      "spaces",
      "space",
      "docs",
      "external-edit.json"
    )

    await writeFile(path, "{", "utf8")
    expect((await publicRequest(link.token)).status).toBe(404)

    await writeFile(path, "[]\n", "utf8")
    expect((await publicRequest(link.token)).status).toBe(200)
    expect((await documentLinks(artifact)).links).toEqual([
      expect.objectContaining({ id: link.link.id, status: "active" }),
    ])
  })

  it("ends every link when its Space is archived", async () => {
    const artifact = {
      kind: "doc" as const,
      spaceId: "space",
      artifactKey: "space-lifecycle",
    }
    await writeDoc(artifact.spaceId, artifact.artifactKey, "# Space lifecycle")
    const link = await created(artifact)

    expect((await setSpaceArchived("space", true)).error).toBeNull()
    expect((await publicRequest(link.token)).status).toBe(404)
    expect((await createLink(artifact)).status).toBe(404)

    expect((await setSpaceArchived("space", false)).error).toBeNull()
    expect((await publicRequest(link.token)).status).toBe(404)
    const reshared = await created(artifact)
    expect(reshared.url).not.toBe(link.url)
  })

  it("preserves an HTML link across display-name edits and runs its page for visitors", async () => {
    const artifact = await writeHtml(
      "status",
      `<style>.card{color:tomato}</style><main class="card"><h1>Operational</h1><script>fetch("https://attacker.test")</script><a href="https://attacker.test">leave</a></main>`,
      "Status board"
    )

    const { token } = await created(artifact)
    const outer = (await (await publicRequest(token)).json()) as {
      kind: string
      title: string
      contentTicket: string
      live?: { rev: string; poll: number }
    }
    // Nothing was saved on the link: the page runs all the same.
    expect(outer).toEqual({
      kind: "html",
      title: "Status board",
      contentTicket: expect.any(String),
      live: { rev: expect.any(String), poll: 30 },
    })

    // The frame opens with its ticket, never with the link itself.
    expect((await publicRequest(token, "/public/share/content")).status).toBe(
      404
    )
    const content = await publicRequest(
      outer.contentTicket,
      "/public/share/content"
    )
    const contentHtml = await content.text()
    expect(content.status).toBe(200)
    expect(contentHtml).toContain("Operational")
    expect(contentHtml).toContain("color:tomato")
    // Its own script is there, in a frame that runs scripts and reaches
    // nothing: no network, no pop-ups, no origin of its own. A form reaches
    // the page's submit handler and sends nowhere.
    expect(contentHtml).toContain('fetch("https://attacker.test")')
    const policy = content.headers.get("Content-Security-Policy") ?? ""
    expect(policy).toStartWith(
      "sandbox allow-scripts allow-forms; default-src 'none'; script-src 'unsafe-inline'"
    )
    expect(policy).toContain("connect-src 'none'")
    expect(policy).toContain("form-action 'none'")
    expect(content.headers.get("Cross-Origin-Resource-Policy")).toBe(
      "cross-origin"
    )

    const renamed = await updateWidgetMetadata("space", "status", {
      name: "Live status",
    })
    expect(renamed.error).toBeNull()
    renamed.release?.()
    const renamedOuter = await publicRequest(token)
    expect(await renamedOuter.json()).toMatchObject({
      kind: "html",
      title: "Live status",
    })

    expect((await setWidgetArchived("space", "status", true)).error).toBeNull()
    expect((await publicRequest(token)).status).toBe(404)

    // A page that reads Records the sharer can show: one names them, one
    // may read any collection it computes, and this one reads none.
    expect(await documentLinks(artifact)).not.toHaveProperty("toolReadsAny")
    const named = await writeHtml(
      "deals",
      `<script>worktable.records.query("deals")</script>`,
      "Deals",
      { deals: { read: true } }
    )
    expect((await documentLinks(named)).toolReads).toEqual(["deals"])
    const computed = await writeHtml(
      "explorer",
      `<script>worktable.records.query(location.hash.slice(1))</script>`,
      "Explorer",
      { "*": { read: true } }
    )
    expect(await documentLinks(computed)).toMatchObject({ toolReadsAny: true })
  })

  it("draws each share link's own address where its page asks for the share QR code", async () => {
    const artifact = await writeHtml(
      "deck",
      `<h1>Scan to follow along</h1><svg data-qr="share"></svg>`,
      "Deck"
    )
    const codeOf = async (token: string) => {
      const outer = (await (await publicRequest(token)).json()) as {
        contentTicket: string
      }
      const html = await (
        await publicRequest(outer.contentTicket, "/public/share/content")
      ).text()
      return /<svg data-qr="share"[^>]*>(.*?)<\/svg>/.exec(html)?.[1]
    }
    const first = await created(artifact)
    const second = await created(artifact)
    const firstCode = await codeOf(first.token)
    expect(firstCode).toBe(
      /<svg[^>]*>(.*?)<\/svg>/.exec(
        expandHtmlQr(`<svg data-qr="${first.url}"></svg>`, null)
      )?.[1]
    )
    expect(await codeOf(second.token)).not.toBe(firstCode)
  })

  it("rejects direct tenant requests and keeps HEAD bodies empty", async () => {
    expect(
      (
        await app().fetch(
          new Request("http://tenant/public/share", {
            headers: { "x-worktable-share-capability": "A".repeat(43) },
          })
        )
      ).status
    ).toBe(403)

    const unavailable = await publicRequest(
      "A".repeat(43),
      "/public/share",
      "HEAD"
    )
    expect(unavailable.status).toBe(404)
    expect(await unavailable.text()).toBe("")
  })

  it("emits and serves preview cards for unpassworded HTML links with previewImage on, and stops when turned off", async () => {
    const html = await writeHtml(
      "pitch-deck",
      `<h1>Pitch Deck</h1><p>Demo night</p>`,
      "Pitch Deck"
    )
    const docArtifact: Artifact = {
      kind: "doc",
      spaceId: "space",
      artifactKey: "notes",
    }
    await writeDoc("space", "notes", "# Notes\n")

    // HTML links default to previewImage: true; text Docs default to false.
    const htmlLink = await created(html)
    const docLink = await created(docArtifact)
    expect(htmlLink.link.previewImage).toBe(true)
    expect(docLink.link.previewImage).toBe(false)

    const docOuter = await publicRequest(docLink.token)
    expect(docOuter.headers.has(SHARE_PREVIEW_CARD_HEADER)).toBe(false)

    const outer = await publicRequest(htmlLink.token)
    const { ticket: previewTicket } = PublicSharePreviewCard.parse(
      JSON.parse(outer.headers.get(SHARE_PREVIEW_CARD_HEADER) ?? "null")
    )
    expect(previewTicket).toStartWith("p1.")
    expect(previewTicket).not.toContain(htmlLink.token)
    const htmlOuter = await outer.json()
    expect(htmlOuter.previewCard).toBeUndefined()

    // /public/share/card refuses bearer tokens and frame tickets.
    expect(
      (await publicRequest(htmlLink.token, "/public/share/card")).status
    ).toBe(404)
    expect(
      (await publicRequest(htmlOuter.contentTicket, "/public/share/card"))
        .status
    ).toBe(404)

    // With a working preview pool, /public/share/card returns the captured PNG and caches it.
    const fakePng = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
    ])
    let captures = 0
    let requestRecords = true
    const mainFrame = {}
    const poolWithFrame = new PreviewBrowserPool({
      launch: async () => ({
        browser: {
          newContext: async () => ({
            route: async () => {},
            routeWebSocket: async () => {},
            addInitScript: async () => {},
            on: () => {},
            newPage: async () => {
              let request:
                | ((
                    source: { frame: object },
                    message: unknown
                  ) => Promise<unknown>)
                | undefined
              return {
                setDefaultTimeout: () => {},
                setDefaultNavigationTimeout: () => {},
                on: () => {},
                setViewportSize: async () => {},
                emulateMedia: async () => {},
                exposeBinding: async (
                  _name: string,
                  binding: typeof request
                ) => {
                  request = binding
                },
                route: async () => {},
                goto: async () => {
                  if (requestRecords) {
                    await request?.(
                      { frame: mainFrame },
                      {
                        type: "request",
                        path: "/link/records/tasks/query",
                        method: "POST",
                      }
                    )
                  }
                },
                mainFrame: () => mainFrame,
                frames: () => [
                  {
                    parentFrame: () => mainFrame,
                    waitForLoadState: async () => {},
                    evaluate: async () => {},
                  },
                ],
                screenshot: async () => {
                  captures += 1
                  return fakePng
                },
                close: async () => {},
              }
            },
            close: async () => {},
          }),
          close: async () => {},
          isConnected: () => true,
        } as never,
        server: { kill: async () => {} },
      }),
    })
    try {
      await runWithPreviewBrowserPool(poolWithFrame, async () => {
        const { limits } = linkGrantOf({ kind: "html", grant: null })!
        linkBudgets.take(htmlLink.link.id, limits.rowsPerHour, limits)
        const limited = await publicRequest(previewTicket, "/public/share/card")
        expect(limited.status).toBe(503)
        expect(captures).toBe(0)
        requestRecords = false
        const first = await publicRequest(previewTicket, "/public/share/card")
        expect(first.status).toBe(200)
        expect(first.headers.get("Content-Type")).toBe("image/png")
        expect(new Uint8Array(await first.arrayBuffer())).toEqual(
          new Uint8Array(fakePng)
        )
        const second = await publicRequest(previewTicket, "/public/share/card")
        expect(second.status).toBe(200)
        expect(captures).toBe(1)
      })
    } finally {
      await poolWithFrame.close()
    }

    // When the host cannot start a preview browser, /card signals 503 so Cloud falls back.
    const brokenPool = new PreviewBrowserPool({
      launch: async () => {
        throw new PreviewBrowserError("PREVIEW_UNAVAILABLE", "No Chromium")
      },
    })
    // Use a second link so the cache from the first link isn't hit.
    const secondRes = await createLink(html, { label: "Room B" })
    expect(secondRes.status).toBe(201)
    const secondCreated = (await secondRes.json()) as CreatedShareLink
    const secondToken = secondCreated.url.split("/").at(-1)!
    const secondOuter = await publicRequest(secondToken)
    const { ticket: secondTicket } = PublicSharePreviewCard.parse(
      JSON.parse(secondOuter.headers.get(SHARE_PREVIEW_CARD_HEADER) ?? "null")
    )
    try {
      await runWithPreviewBrowserPool(brokenPool, async () => {
        const res = await publicRequest(
          secondTicket,
          "/public/share/card"
        )
        expect(res.status).toBe(503)
      })
    } finally {
      await brokenPool.close()
    }

    // Turning previewImage off drops previewCard and immediately invalidates the ticket.
    const turnedOff = await ownerRequest("PATCH", `/${htmlLink.link.id}`, {
      previewImage: false,
    })
    expect(turnedOff.status).toBe(200)
    expect(
      ((await turnedOff.json()) as { link: { previewImage: boolean } }).link
        .previewImage
    ).toBe(false)
    const afterOff = await publicRequest(htmlLink.token)
    expect(afterOff.headers.has(SHARE_PREVIEW_CARD_HEADER)).toBe(false)
    expect(
      (await publicRequest(previewTicket, "/public/share/card")).status
    ).toBe(404)

    // Password-protected HTML links never emit previewCard.
    const lockedRes = await createLink(html, {
      label: "Private",
      password: "correct-horse-battery",
    })
    expect(lockedRes.status).toBe(201)
    const locked = (await lockedRes.json()) as CreatedShareLink
    const lockedToken = locked.url.split("/").at(-1)!
    const unlockRes = await app().fetch(
      new Request("http://tenant/public/share/unlock", {
        method: "POST",
        headers: {
          ...admittedHeaders(),
          "x-worktable-share-capability": lockedToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password: "correct-horse-battery" }),
      })
    )
    expect(unlockRes.status).toBe(200)
    const { ticket: unlockTicket } = (await unlockRes.json()) as {
      ticket: string
    }
    const unlockedOuter = await app().fetch(
      new Request("http://tenant/public/share", {
        headers: {
          ...admittedHeaders(),
          "x-worktable-share-capability": lockedToken,
          "x-worktable-share-unlock": unlockTicket,
        },
      })
    )
    expect(unlockedOuter.status).toBe(200)
    expect(unlockedOuter.headers.has(SHARE_PREVIEW_CARD_HEADER)).toBe(false)
  })
})
