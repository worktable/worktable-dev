import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import type { TokenIdentity } from "./token-store.ts"
import { ownerIdentity } from "./auth.ts"
import { compressApiResponse } from "./http-compression.ts"
import { invalidateLinkGraph } from "./link-graph.ts"
import { settleLinkRewrites } from "./link-rewrite.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import { documentsRouter } from "./routes/documents.ts"
import { spacesRouter } from "./routes/spaces.ts"
import { widgetsRouter } from "./routes/widgets.ts"
import { noteSpaceChanged } from "./workspace-read-model.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const SPACE = "meta"
const previousFiles = process.env["WORKTABLE_FILES"]
let root = ""
let app: Hono
let caller: TokenIdentity | null = null

/** An agent's token with these scopes. */
function token(scopes: string[]): TokenIdentity {
  return {
    user: "owner",
    workspace: root,
    credentialClass: "resource",
    scopes,
    agent: "claude-code",
    principal: { id: "agent:claude-code", type: "agent", displayName: "Claude Code", authorizedBy: "local:owner" },
  }
}

function buildApp(): Hono {
  const next = new Hono()
  next.use("*", async (c, proceed) => {
    c.set("identity", caller ?? ownerIdentity())
    await proceed()
  })
  next.use("/api/*", compressApiResponse)
  next.route("/api/spaces", spacesRouter)
  next.route("/api/spaces/:spaceId/widgets", widgetsRouter)
  next.route("/api/spaces/:spaceId/documents", documentsRouter)
  return next
}

async function call(
  method: string,
  path: string,
  body?: unknown
): Promise<Response> {
  return app.request(path, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  })
}

/** Space images follow the file features. */
function files(on: boolean): void {
  process.env["WORKTABLE_FILES"] = on ? "1" : "0"
}

const docs = () => join(root, "workspace", "spaces", SPACE, "docs")

/** A file in the Space, written as another process would write it. */
function putFile(path: string, bytes: string | Buffer): void {
  const absolute = join(docs(), ...path.split("/"))
  mkdirSync(join(absolute, ".."), { recursive: true })
  writeFileSync(absolute, bytes)
  noteSpaceChanged(SPACE)
}

const base64 = (text: string) => Buffer.from(text).toString("base64")

const page = (body: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>${body}</body></html>`

async function frame(path: string, rev?: string): Promise<string> {
  const response = await call(
    "GET",
    `/api/spaces/${SPACE}/widgets/${path}/content?theme=light${rev ? `&rev=${encodeURIComponent(rev)}` : ""}`
  )
  expect(response.status).toBe(200)
  return response.text()
}

async function pageRevision(path: string): Promise<string> {
  const response = await call(
    "GET",
    `/api/spaces/${SPACE}/documents/page?path=${encodeURIComponent(path)}`
  )
  expect(response.status).toBe(200)
  return ((await response.json()) as { page: { revision: string } }).page
    .revision
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "worktable-html-space-images-"))
  setWorkspaceRootOverride(join(root, "workspace"))
  setAppDirOverride(join(root, "app"))
  mkdirSync(join(root, "workspace"), { recursive: true })
  ensureWorkspaceManifest()
  caller = null
  app = buildApp()
  expect((await call("POST", "/api/spaces", { name: "Meta" })).status).toBe(
    201
  )
  invalidateLinkGraph()
  files(true)
})

afterEach(async () => {
  await settleLinkRewrites()
  if (previousFiles === undefined) delete process.env["WORKTABLE_FILES"]
  else process.env["WORKTABLE_FILES"] = previousFiles
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  rmSync(root, { recursive: true, force: true })
})

describe("Space images in HTML Docs", () => {
  it("shows a page's images only when its writer could read the Space's files", async () => {
    putFile("report/img/chart.png", "chart bytes")
    putFile("report/img/secret.png", "secret bytes")
    const body = `<img src="img/chart.png" alt="Chart"><script>const later = '<img src="img/secret.png">'; worktable.state.set({ copy: document.images[0].src })</script>`
    // An agent that can write HTML Docs but not read files: nothing to copy.
    const written = await dispatchOperation(
      "html.create",
      { spaceId: SPACE, id: "report/summary", name: "Summary", html: page(body), lifetime: "durable" },
      { scopes: ["widgets:write", "widgets:read"], identity: token(["widgets:write", "widgets:read"]), principal: token([]).principal }
    ) as { warnings: Array<{ code: string }> }
    // It is told only that, never whether the file is there.
    expect(
      written.warnings.map((warning) => warning.code).filter((code) => code.startsWith("space_image"))
    ).toEqual(["space_images_need_file_access"])
    // Not even for a person who opens it.
    expect(await frame("report/summary")).not.toContain(base64("chart bytes"))
    const before = await pageRevision("report/summary")
    // Once a person saves it, its images show, in a new frame revision.
    const raw = await call("GET", `/api/spaces/${SPACE}/widgets/report/summary/content?format=raw`)
    const saved = await call("PUT", `/api/spaces/${SPACE}/widgets/report/summary`, {
      name: "Summary",
      html: page(body),
      expectedRevision: raw.headers.get("etag")?.replaceAll('"', ""),
    })
    expect(saved.status).toBe(200)
    expect(await frame("report/summary")).toContain(base64("chart bytes"))
    expect(await pageRevision("report/summary")).not.toBe(before)
    // A path that only script text mentions is never placed.
    expect(await frame("report/summary")).not.toContain(base64("secret bytes"))
    // A reader who can't read the Space's files doesn't get them through it.
    caller = token(["widgets:read"])
    expect(await frame("report/summary")).not.toContain(base64("chart bytes"))
  })
})
