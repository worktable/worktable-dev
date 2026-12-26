import {
  previewTest as it,
} from "./test-support/synthetic-preview.ts"
import { recordIndex } from "./record-index.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { afterEach, beforeEach, describe, expect } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { DrawingsWriteRequest, SpaceFile } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { drawingRead, drawingWrite } from "./drawing-service.ts"
import {
  readRegisteredDocumentSource,
} from "./document-write-service.ts"
import { writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

let root = "",
  app = ""
const spaceId = "agent-drawings",
  path = "drawings/checkout"
const attribution = { actor: "diagram-agent", source: "mcp" }
const address = { spaceId, path }
const write = (request: DrawingsWriteRequest) =>
  drawingWrite(request, attribution)
async function create() {
  const result = await write({
    action: "create",
    lifetime: "durable",
    ...address,
    requestId: "create",
    title: "Checkout",
    operations: [
      {
        op: "add",
        ref: "browser",
        object: {
          type: "rectangle",
          x: 0,
          y: 0,
          width: 180,
          height: 100,
          text: "Browser",
        },
      },
      {
        op: "add",
        ref: "api",
        object: { type: "rectangle", x: 300, y: 0, text: "API", color: "blue" },
      },
      {
        op: "add",
        ref: "request",
        object: { type: "arrow", x: 180, y: 50, dx: 120, dy: 0 },
      },
      {
        op: "add",
        ref: "retry",
        object: {
          type: "note",
          x: 300,
          y: 180,
          text: "Retry on timeout",
          width: 240,
        },
      },
    ],
  })
  if (!("changeId" in result) || !result.sourceRevision)
    throw new Error("Expected saved drawing")
  return result
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-drawing-service-"))
  app = await mkdtemp(join(tmpdir(), "worktable-drawing-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(app)
  await ensureWorkspaceManifest()
  const manifestPath = join(root, "worktable.workspace.json"),
    manifest = JSON.parse(await readFile(manifestPath, "utf8"))
  await writeFile(manifestPath, JSON.stringify({ ...manifest, version: 2 }))
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: spaceId,
    name: "Drawing agents",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  } satisfies SpaceFile)
})
afterEach(async () => {
  recordIndex.stop()
  invalidateSearchIndex()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all(
    [root, app].map((p) => rm(p, { recursive: true, force: true }))
  )
})

describe("drawing agent workflows", () => {
  it("rejects entire invalid batches, stale revisions, request-ID reuse, and undo conflicts without changing saved content", async () => {
    const initial = await create(),
      id = initial.references.api!
    await expect(
      write({
        action: "edit",
        ...address,
        requestId: "invalid",
        expectedRevision: initial.sourceRevision,
        operations: [
          { op: "move", id, x: 42, y: 42 },
          { op: "update", id: "missing", changes: { text: "lost" } },
        ],
      })
    ).rejects.toThrow("Operation 2")
    expect((await readRegisteredDocumentSource(address)).sourceRevision).toBe(
      initial.sourceRevision
    )
    await expect(
      write({
        action: "edit",
        ...address,
        requestId: "note-height",
        expectedRevision: initial.sourceRevision,
        operations: [
          {
            op: "update",
            id: initial.references.retry!,
            changes: { height: 300 },
          },
        ],
      })
    ).rejects.toThrow("set width only")
    const changed = await write({
      action: "edit",
      ...address,
      requestId: "rename",
      expectedRevision: initial.sourceRevision,
      operations: [
        {
          op: "update",
          id,
          changes: { text: "New API " + "details ".repeat(150) },
        },
      ],
    })
    if (!("changeId" in changed)) throw new Error("Expected commit")
    const reread = await drawingRead({ action: "query", ...address, ids: [id] })
    if (!("objects" in reread)) throw new Error("Expected objects")
    expect(reread.objects[0]).toMatchObject({
      textTruncated: true,
      textLength: 1208,
    })
    expect((reread.objects[0] as Record<string, unknown>).text).toHaveLength(
      1000
    )
    expect(reread.objects[0]).not.toHaveProperty("labelTruncated")
    await expect(
      write({
        action: "edit",
        ...address,
        requestId: "rename",
        expectedRevision: initial.sourceRevision,
        operations: [{ op: "remove", id }],
      })
    ).rejects.toThrow("different drawing operations")
    await expect(
      write({
        action: "edit",
        ...address,
        requestId: "stale",
        expectedRevision: initial.sourceRevision,
        operations: [{ op: "remove", id }],
      })
    ).rejects.toThrow("Drawing changed")
    await expect(
      write({
        action: "undo",
        ...address,
        requestId: "undo-create",
        expectedRevision: changed.sourceRevision,
        changeId: initial.changeId,
      })
    ).rejects.toThrow("affected objects changed afterward")
    expect((await readRegisteredDocumentSource(address)).sourceRevision).toBe(
      changed.sourceRevision
    )

    // Undo takes back only its own change, never a person's later one.
    const human = await drawingWrite(
      {
        action: "edit",
        ...address,
        requestId: "human-note",
        expectedRevision: changed.sourceRevision,
        operations: [
          { op: "update", id: initial.references.retry!, changes: { text: "Ask Ana first" } },
        ],
      },
      { actor: "human", source: "test" }
    )
    const undone = await write({
      action: "undo",
      ...address,
      requestId: "undo-rename",
      expectedRevision: human.sourceRevision!,
      changeId: changed.changeId,
    })
    expect(JSON.stringify(undone.drawing)).toContain("Ask Ana first")
    expect(JSON.stringify(undone.drawing)).not.toContain("New API")
  })
})
