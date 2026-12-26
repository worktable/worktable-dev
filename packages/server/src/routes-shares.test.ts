import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Hono } from "hono"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  ACTOR_HEADERS,
  GATEWAY_HEADER,
  SHARE_CODE_HEADER,
} from "@worktable/hosted-contract"
import type { CreatedShareLink, DocumentShareLinks } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { ownerIdentity } from "./auth.ts"
import { gatewayAdmits } from "./hosted.ts"
import { publicSharesRouter } from "./routes/public-shares.ts"
import { sharesRouter } from "./routes/shares.ts"
import { writeDoc, writeSpace } from "./store.ts"
import { closeShareLinkStores } from "./share-links-store.ts"
import { shareLinkWords } from "./share-link-address.ts"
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

type Artifact = { kind: "doc"; spaceId: string; artifactKey: string }

async function ownerRequest(
  method: string,
  path: string,
  body?: unknown
): Promise<Response> {
  return app().fetch(
    new Request(`http://tenant/api/shares/links${path}`, {
      method,
      headers: {
        ...admittedHeaders(true),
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

async function publicRequest(token: string): Promise<Response> {
  return app().fetch(
    new Request("http://tenant/public/share", {
      headers: { ...admittedHeaders(), "x-worktable-share-capability": token },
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
  closeShareLinkStores()
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)

  process.env = { ...originalEnv }
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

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
})
