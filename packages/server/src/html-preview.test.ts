import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { writeSpace } from "./store.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import {
  createHtmlPreviewBroker,
  freezeHtmlPreviewSnapshot,
} from "./html-preview.ts"
import {
  buildRecordCollectionSchema,
  createRecord,
  queryRecords,
  readWidgetState,
  updateRecord,
  writeRecordCollectionSchema,
  writeWidgetState,
} from "./record-store.ts"
import { recordIndex } from "./record-index.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { previewTest } from "./test-support/synthetic-preview.ts"
import { prepareShareLinkAccess } from "./link-sharing-access.ts"
import { defaultSharingPolicy } from "@worktable/types"

let root: string
let app: string
const spaceId = "preview"
const path = "dashboards/current"
const api = `/api/spaces/${spaceId}/widgets/__document/${Buffer.from(path).toString("base64url")}`
const permissions = {
  network: false,
  state: { read: true, write: true },
  records: { tasks: { read: true, create: true, update: true, delete: true } },
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "html-preview-ws-"))
  app = await mkdtemp(join(tmpdir(), "html-preview-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(app)
  await ensureWorkspaceManifest()
  const manifestPath = join(root, "worktable.workspace.json")
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  await writeFile(manifestPath, JSON.stringify({ ...manifest, version: 2 }))
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: spaceId,
    name: "Preview",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
  const created = await createHtmlDocument({
    spaceId,
    explicitId: path,
    name: "Dashboard",
    html: "<h1>Original</h1>",
    permissions,
    versionSource: "test",
    versionUpdatedBy: "test",
  })
  expect(created.error).toBeUndefined()
  await writeWidgetState(spaceId, path, { label: "Initial state" })
  await writeRecordCollectionSchema(
    spaceId,
    buildRecordCollectionSchema({
      id: "tasks",
      fields: {
        title: { type: "string" },
        project: { type: "relation", references: "projects" },
      },
    })
  )
  await writeRecordCollectionSchema(
    spaceId,
    buildRecordCollectionSchema({
      id: "projects",
      fields: { title: { type: "string" } },
    })
  )
  expect(
    (
      await createRecord(spaceId, "projects", {
        id: "private",
        data: { title: "Private project" },
      })
    ).error
  ).toBeNull()
  expect(
    (
      await createRecord(spaceId, "tasks", {
        id: "visible",
        data: { title: "Initial task", project: "private" },
      })
    ).error
  ).toBeNull()
})
afterEach(async () => {
  recordIndex.stop()
  invalidateSearchIndex()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all(
    [root, app].map((dir) => rm(dir, { recursive: true, force: true }))
  )
})

test("read-only brokerage rejects on-load mutations and unrelated endpoints even for owner authority", async () => {
  const frozen = await freezeHtmlPreviewSnapshot({ spaceId, path })
  const broker = createHtmlPreviewBroker(frozen, ["*"])
  const attempts = [
    {
      path: `${api}/state`,
      method: "PUT",
      body: JSON.stringify({ state: { label: "Corrupt" } }),
    },
    {
      path: `${api}/records/tasks`,
      method: "POST",
      body: JSON.stringify({ data: { title: "Injected" } }),
    },
    {
      path: `${api}/records/tasks/visible`,
      method: "PATCH",
      body: JSON.stringify({ data: { title: "Corrupt" } }),
    },
    { path: `${api}/records/tasks/visible`, method: "DELETE" },
    { path: "/api/tokens", method: "GET" },
    { path: `${api}/review`, method: "POST" },
    { path: `https://evil.invalid${api}/state`, method: "GET" },
    { path: `${api}/../state`, method: "GET" },
  ]
  for (const request of attempts)
    expect((await broker(request)).status).toBe(403)
  expect(await readWidgetState(spaceId, path)).toEqual({
    label: "Initial state",
  })
  expect(
    (await queryRecords(spaceId, "tasks", {})).records.map(
      (record) => record.data.title
    )
  ).toEqual(["Initial task"])
  const state = await broker({ path: `${api}/state` })
  expect(state).toMatchObject({
    ok: true,
    body: { state: { label: "Initial state" } },
  })
})

test("Records reads intersect caller and document authority, including expanded collections, with per-capture memoization", async () => {
  const frozen = await freezeHtmlPreviewSnapshot({ spaceId, path })
  const query = {
    path: `${api}/records/tasks/query`,
    method: "POST",
    body: "{}",
  }
  const noRecords = createHtmlPreviewBroker(frozen, ["documents:read"])
  expect((await noRecords(query)).status).toBe(403)
  const noDocument = createHtmlPreviewBroker(frozen, ["records:read"])
  expect((await noDocument(query)).status).toBe(403)
  const observed: unknown[] = []
  const broker = createHtmlPreviewBroker(
    frozen,
    ["widgets:read", "records:read"],
    (read) => observed.push(read)
  )
  expect(
    (
      await broker({
        ...query,
        body: JSON.stringify({ expand: { project: true } }),
      })
    ).status
  ).toBe(403)
  expect(await broker(query)).toMatchObject({
    ok: true,
    body: { records: [{ data: { title: "Initial task" } }] },
  })
  await updateRecord(spaceId, "tasks", "visible", {
    data: { title: "Later task" },
  })
  expect(await broker(query)).toMatchObject({
    ok: true,
    body: { records: [{ data: { title: "Initial task" } }] },
  })
  // The observer sees every query as sent, refused and repeated ones too.
  expect(observed).toEqual([
    { collectionId: "tasks", query: { expand: { project: true } } },
    { collectionId: "tasks", query: {} },
    { collectionId: "tasks", query: {} },
  ])
  const fresh = createHtmlPreviewBroker(frozen, [
    "documents:read",
    "records:read",
  ])
  expect(await fresh(query)).toMatchObject({
    ok: true,
    body: { records: [{ data: { title: "Later task" } }] },
  })
  const denied = structuredClone(frozen)
  denied.permissions.state.read = false
  expect(
    (await createHtmlPreviewBroker(denied, ["*"])({ path: `${api}/state` }))
      .status
  ).toBe(403)
})

previewTest(
  "prepares a live link from actual first-load record observations",
  async () => {
    const created = await createHtmlDocument({
      spaceId,
      explicitId: "access-check",
      name: "Access check",
      html: "<h1>Loading</h1><script>worktable.records.query('tasks',{fields:['title']}).then(rows=>document.querySelector('h1').textContent=rows[0].data.title)</script>",
      permissions,
      versionSource: "test",
      versionUpdatedBy: "test",
    })
    expect(created.error).toBeUndefined()
    recordIndex.start()
    await recordIndex.whenReady()
    const access = await prepareShareLinkAccess({
      spaceId,
      path: "access-check",
      policy: { ...defaultSharingPolicy(), liveLinks: true },
      observe: true,
      scopes: ["documents:read", "records:read"],
      signal: AbortSignal.timeout(15_000),
    })
    expect(access).not.toBeNull()
    expect(access!.grant.collections.tasks?.fields).toEqual(["title"])
    expect(access!.counts.tasks).toBe(1)
    expect(
      access!.warnings.some(
        (warning) =>
          warning.code === "preview_unavailable" ||
          warning.code === "preview_partial"
      )
    ).toBe(false)
    expect(JSON.stringify(access)).not.toContain("Initial task")
  }
)
