import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  mkdtemp,
  rm,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DocumentAnnotationV2Schema,
  type AnnotationTarget,
  type DocumentFormatClaim,
  type DocumentId,
} from "@worktable/types"
import {
  readDocumentAnnotationsV2,
  readDocumentPortableStateV2,
  translateDocumentAnnotationTargetV2ToLegacy,
  translateLegacyDocumentAnnotationTarget,
  writeDocumentAnnotationsV2,
  writeDocumentPortableStateV2,
} from "./document-data-v2.ts"
import {
  BUILTIN_DOCUMENT_FORMATS,
} from "./document-format-registry.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

const encoder = new TextEncoder()
const spaceId = "alpha"
let workspaceRoot = ""

function documentId(index: number): DocumentId {
  return `doc_${String(index).padStart(22, "0")}` as DocumentId
}

function claim(id: string): DocumentFormatClaim {
  return { id: id as DocumentFormatClaim["id"], sourceVersion: 1 }
}

function bytes(value: string): Uint8Array {
  return encoder.encode(value)
}

beforeEach(async () => {
  workspaceRoot = await mkdtemp(join(tmpdir(), "worktable-storage-v2-"))
  setWorkspaceRootOverride(workspaceRoot)
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  await rm(workspaceRoot, { recursive: true, force: true })
})

describe("document storage V2", () => {
  it("atomically advances format-owned state with identity-bound revisions", async () => {
    const id = documentId(30)
    const format = claim(BUILTIN_DOCUMENT_FORMATS.html)
    const first = await writeDocumentPortableStateV2({
      workspaceRoot,
      spaceId,
      documentId: id,
      logicalPath: "dashboards/first",
      format,
      stateVersion: 1,
      entries: [{ path: "state.json", bytes: bytes('{"tab":1}') }],
      expectedRevision: null,
      updatedAt: "2026-08-01T00:00:00.000Z",
    })
    const moved = await writeDocumentPortableStateV2({
      workspaceRoot,
      spaceId,
      documentId: id,
      logicalPath: "dashboards/moved",
      format,
      stateVersion: 1,
      entries: [{ path: "state.json", bytes: bytes('{"tab":1}') }],
      expectedRevision: first.revision,
      updatedAt: "2026-08-02T00:00:00.000Z",
    })

    expect(moved.revision).not.toBe(first.revision)
    await expect(
      writeDocumentPortableStateV2({
        workspaceRoot,
        spaceId,
        documentId: id,
        logicalPath: "dashboards/moved",
        format,
        stateVersion: 1,
        entries: [{ path: "state.json", bytes: bytes('{"tab":2}') }],
        expectedRevision: first.revision,
      })
    ).rejects.toThrow("changed before write")
    const current = await readDocumentPortableStateV2({
      workspaceRoot,
      spaceId,
      documentId: id,
    })
    expect(current?.manifest).toMatchObject({
      spaceId,
      documentId: id,
      logicalPath: "dashboards/moved",
      revision: moved.revision,
    })
    expect(new TextDecoder().decode(current?.entries[0]?.bytes)).toBe(
      '{"tab":1}'
    )
  })

  it("translates legacy anchors and preserves unknown selectors unresolved", async () => {
    const id = documentId(40)
    const logicalPath = "notes/anchors"
    const legacyTargets: Array<{
      target: Extract<
        AnnotationTarget,
        { type: "doc" | "block" | "text" | "widget" }
      >
      kind: "docs" | "widgets"
    }> = [
      { target: { type: "doc", docPath: logicalPath }, kind: "docs" },
      {
        target: {
          type: "doc",
          docPath: logicalPath,
          quote: "a passage",
          prefix: "before ",
          suffix: " after",
        },
        kind: "docs",
      },
      {
        target: {
          type: "block",
          docPath: logicalPath,
          blockId: "block-1",
          quote: "Heading",
        },
        kind: "docs",
      },
      {
        target: {
          type: "text",
          docPath: logicalPath,
          blockId: "block-2",
          start: 2,
          end: 7,
          quote: "range",
        },
        kind: "docs",
      },
      { target: { type: "widget", widgetId: logicalPath }, kind: "widgets" },
    ]
    for (const fixture of legacyTargets) {
      const translated = translateLegacyDocumentAnnotationTarget(
        fixture.target,
        { documentId: id, logicalPath }
      )
      expect(translated).not.toBeNull()
      expect(
        translateDocumentAnnotationTargetV2ToLegacy(translated!, fixture.kind)
      ).toEqual({ kind: "resolved", target: fixture.target })
    }

    const unknown = DocumentAnnotationV2Schema.parse({
      id: "annotation-1",
      spaceId,
      target: {
        type: "document",
        documentId: id,
        path: logicalPath,
        selector: {
          type: "future-canvas.element-anchor",
          version: 3,
          data: { elementId: "shape-1", fallback: [10, 20] },
          resolverHint: "canvas-v3",
        },
      },
      category: "comment",
      body: "Check this shape",
      author: { type: "user", id: "owner" },
      createdAt: "2026-08-01T00:00:00.000Z",
      updatedAt: "2026-08-01T00:00:00.000Z",
      metadata: { reviewedAt: new Date("2026-08-01T12:00:00.000Z") },
    })
    await writeDocumentAnnotationsV2({
      workspaceRoot,
      spaceId,
      documentId: id,
      logicalPath,
      annotations: [unknown],
      expectedRevision: null,
      updatedAt: "2026-08-01T00:00:00.000Z",
    })
    // A writer that read before this comment was saved can't save over it.
    await expect(
      writeDocumentAnnotationsV2({
        workspaceRoot,
        spaceId,
        documentId: id,
        logicalPath,
        annotations: [],
        expectedRevision: null,
      })
    ).rejects.toThrow("changed before write")
    const stored = await readDocumentAnnotationsV2({
      workspaceRoot,
      spaceId,
      documentId: id,
    })
    const target = stored!.annotations[0]!.target
    expect(stored!.annotations[0]!.metadata["reviewedAt"]).toBe(
      "2026-08-01T12:00:00.000Z"
    )
    expect(target.selector).toEqual(unknown.target.selector)
    expect(translateDocumentAnnotationTargetV2ToLegacy(target, "docs")).toEqual(
      {
        kind: "unresolved",
        reason: "unsupported-selector",
        target,
      }
    )
  })
})
