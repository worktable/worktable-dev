import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { ownerIdentity } from "./auth.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { clearFileTickets } from "./file-tickets.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import { fileLinksRouter } from "./routes/file-links.ts"
import { spacesRouter } from "./routes/spaces.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import type { TokenIdentity } from "./token-store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

const testDir = join(tmpdir(), `worktable-html-links-${Date.now()}`)
const appDir = join(tmpdir(), `worktable-html-links-app-${Date.now()}`)
const page = (title: string) =>
  `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>${title}</title></head><body><h1>${title}</h1>${"<p>row</p>".repeat(2000)}</body></html>`

const agent: TokenIdentity = {
  user: "owner",
  workspace: testDir,
  credentialClass: "resource",
  scopes: ["*"],
  agent: "claude-code",
  principal: { id: "agent:claude-code", type: "agent", displayName: "Claude Code", authorizedBy: "local:owner" },
}

type Result = Record<string, unknown>

describe("HTML Docs through file links", () => {
  let app: Hono

  const mcp = (operation: Parameters<typeof dispatchOperation>[0], args: Record<string, unknown>, surface: "preview" | "released" = "preview") =>
    dispatchOperation(operation, { spaceId: "meta", ...args }, {
      surface,
      identity: agent,
      principal: agent.principal,
      fileLinkOrigin: "http://localhost",
    }) as Promise<Result>
  const read = () => mcp("html.read", { widgetId: "plan" }) as Promise<Result & { html: string; revision: string; downloadUrl: string }>

  beforeEach(async () => {
    setWorkspaceRootOverride(testDir)
    setAppDirOverride(appDir)
    ensureWorkspaceManifest()
    mkdirSync(join(testDir, "spaces"), { recursive: true })
    app = new Hono()
    app.use("*", async (c, next) => {
      c.set("identity", ownerIdentity())
      await next()
    })
    app.route("/api/spaces", spacesRouter)
    app.route("/api/file-links", fileLinksRouter)
    await app.request("/api/spaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Meta" }),
    })
  })

  afterEach(() => {
    clearFileTickets()
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    invalidateSearchIndex()
    rmSync(testDir, { recursive: true, force: true })
    rmSync(appDir, { recursive: true, force: true })
  })

  it("downloads the source at the revision a read gave, sandboxed so it never runs", async () => {
    await mcp("html.create", { id: "plan", name: "Plan", lifetime: "durable", html: page("Q3") })
    const { downloadUrl } = await read()
    const res = await app.request(new URL(downloadUrl).pathname)
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(page("Q3"))
    expect(res.headers.get("content-security-policy")).toContain("sandbox")
    expect(res.headers.get("x-content-type-options")).toBe("nosniff")

    const { revision } = await read()
    await mcp("html.update", { widgetId: "plan", html: page("Q4"), expectedRevision: revision })
    expect((await app.request(new URL(downloadUrl).pathname)).status).toBe(409)
  })
})
