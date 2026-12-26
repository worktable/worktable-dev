import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import type { DocumentSummary, SpaceFile } from "@worktable/types"
import { ownerIdentity } from "./auth.ts"
import { runLifetimeSweep, LIFETIME_ACTOR } from "./document-lifetime.ts"
import { setRegisteredDocumentArchived } from "./document-write-service.ts"
import { documentsRouter } from "./routes/documents.ts"
import { widgetsRouter } from "./routes/widgets.ts"
import { getDocArchiveInfo, writeSpace } from "./store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

const spaceId = "lifetime"
const DAY = 86_400_000
let root = ""

function space(): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id: spaceId,
    name: "Lifetime",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

function app() {
  const instance = new Hono()
  instance.use("*", async (c, next) => {
    c.set("identity", { ...ownerIdentity(), scopes: ["*"] })
    return next()
  })
  instance.route("/api/spaces/:spaceId/documents", documentsRouter)
  instance.route("/api/spaces/:spaceId/widgets", widgetsRouter)
  return instance
}

async function call(
  method: string,
  route: string,
  body?: unknown
): Promise<{ status: number; json: Record<string, unknown> }> {
  const base = route.startsWith("/widgets") ? "" : "/documents"
  const response = await app().request(`/api/spaces/${spaceId}${base}${route}`, {
    method,
    ...(body === undefined
      ? {}
      : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  })
  const text = await response.text()
  let json: Record<string, unknown> = {}
  try { json = JSON.parse(text) } catch { json = { raw: text } }
  return { status: response.status, json }
}

async function create(path: string, extra: Record<string, unknown> = {}) {
  return call("POST", "", {
    path,
    format: { id: "worktable.markdown", sourceVersion: 1 },
    source: `# ${path}\n`,
    ...extra,
  })
}

async function edit(path: string, text: string) {
  const { json } = await call("GET", `/editable-source?path=${encodeURIComponent(path)}`)
  const revision = json["sourceRevision"] as string
  const response = await call("PUT", "", {
    path,
    source: text,
    expectedRevision: revision,
  })
  expect(response.status).toBe(200)
}

async function summary(path: string): Promise<DocumentSummary | undefined> {
  const { json } = await call("GET", "?includeArchived=true")
  return (json["documents"] as DocumentSummary[]).find(
    (item) => item.kind === "document" && item.path === path
  )
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-lifetime-"))
  setWorkspaceRootOverride(root)
  await ensureWorkspaceManifest()
  await writeSpace(space())
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  await rm(root, { recursive: true, force: true })
})

describe("document lifetime", () => {

  it("archives documents whose date passed, keeps edited ones, and restores them as durable", async () => {
    await create("notes/done", { lifetime: "temporary" })
    await create("notes/active", { lifetime: "temporary" })
    const yesterday = new Date(Date.now() - DAY).toISOString()
    for (const path of ["notes/done", "notes/active"]) {
      await call("POST", "/lifetime", { path, lifetime: "temporary", archiveOn: yesterday })
    }
    await edit("notes/active", "# Active\n\nEdited after the date was chosen.\n")

    const receipts = await runLifetimeSweep()
    expect(receipts).toEqual([{ spaceId, archived: ["notes/done"], failed: [] }])
    expect((await getDocArchiveInfo(spaceId, "notes/done"))?.archivedBy).toBe(LIFETIME_ACTOR)
    expect((await summary("notes/active"))?.archived).toBeUndefined()

    const blocked = await call("POST", "/lifetime", { path: "notes/done", lifetime: "durable" })
    expect(blocked.status).toBe(409)

    // The archive itself re-checks the date under its lock.
    const raced = await setRegisteredDocumentArchived({
      spaceId,
      path: "notes/active",
      archived: true,
      archivedBy: LIFETIME_ACTOR,
      onlyIfDueBy: Date.now(),
    })
    expect(raced.notDue).toBe(true)
    expect((await summary("notes/active"))?.archived).toBeUndefined()

    expect((await call("POST", "/restore", { path: "notes/done" })).status).toBe(200)
    const restored = await summary("notes/done")
    expect(restored?.archived).toBeUndefined()
    expect(restored?.archiveOn).toBeUndefined()
    expect(await runLifetimeSweep()).toEqual([])
  })
})
