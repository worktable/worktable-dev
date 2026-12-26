import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import type { SpaceFile } from "@worktable/types"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { readDocumentCatalogSnapshot } from "./document-query.ts"
import {
  closeDerivedStore,
  derivedStore,
  type DerivedKey,
} from "./derived-store.ts"
import { sweepDerivedOutput } from "./derived-sweep.ts"
import { writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  writeWorkspaceManifest,
} from "./workspace.ts"
import { noteSpaceChanged } from "./workspace-read-model.ts"

const spaceId = "derived"
let root: string
let appDir: string

const key = (overrides: Partial<DerivedKey> = {}): DerivedKey => ({
  spaceId,
  documentId: "doc_report",
  version: "sha256:aaa",
  kind: "contents",
  variant: "",
  maker: "pdf",
  makerVersion: 1,
  ...overrides,
})

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-derived-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-derived-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(appDir)
  closeDerivedStore()
})

afterEach(async () => {
  closeDerivedStore()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
  await rm(appDir, { recursive: true, force: true })
})

describe("the derived store", () => {
  it("keeps a reader's output for one version and reads it back a page of lines at a time", () => {
    const store = derivedStore()
    store.putContents(key(), {
      state: "ready",
      output: {
        parts: [
          { label: "Page 1", text: "Quarterly report\nRevenue grew\n" },
          { label: "Page 2", text: "" },
          { label: "Page 3", text: "Appendix" },
        ],
        facts: { pages: 3 },
        gaps: [{ where: "Page 2", why: "no text layer" }],
      },
    })
    expect(store.getContents(key())).toEqual({
      state: "ready",
      facts: { pages: 3 },
      missing: [{ where: "Page 2", why: "no text layer" }],
      totalLines: 6,
      outline: [
        { label: "Page 1", line: 1 },
        { label: "Page 2", line: 4 },
        { label: "Page 3", line: 5 },
      ],
    })
    expect(store.readContentsLines(key(), 1, 3)).toEqual({
      text: "<!-- Page 1 -->\nQuarterly report\nRevenue grew\n",
      startLine: 1,
      endLine: 3,
      totalLines: 6,
      nextOffset: 4,
    })
    expect(store.readContentsLines(key(), 4)).toMatchObject({
      text: "<!-- Page 2 -->\n<!-- Page 3 -->\nAppendix\n",
      endLine: 6,
    })
    // A page stops at its bytes; a line too long for one is cut there.
    expect(store.readContentsLines(key(), 1, 10, 36)).toMatchObject({ endLine: 2, nextOffset: 3 })
    expect(store.readContentsLines(key(), 2, 10, 5)).toMatchObject({ text: "Quart\n", cutLine: 2 })

    // Another version, or an older reader, never answers.
    expect(store.getContents(key({ version: "sha256:bbb" }))).toBeNull()
    expect(store.getContents(key({ makerVersion: 2 }))).toBeNull()

    // Why a file has no contents is kept too, so it isn't read again.
    store.putContents(key({ documentId: "doc_locked" }), {
      state: "refused",
      reason: "encrypted",
      message: "This file is password protected.",
    })
    expect(store.getContents(key({ documentId: "doc_locked" }))).toMatchObject({
      state: "refused",
      reason: "encrypted",
      totalLines: 0,
    })
  })

  it("removes what was derived from a file once the file is gone, deleted on disk included", async () => {
    writeWorkspaceManifest({ ...ensureWorkspaceManifest(), version: 2 })
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      await writeSpace({
        type: "worktable.space",
        version: 1,
        id: spaceId,
        name: "Derived",
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-20T00:00:00.000Z",
        createdBy: "test",
        settings: {},
      } satisfies SpaceFile)
      const docs = join(root, "spaces", spaceId, "docs")
      await mkdir(docs, { recursive: true })
      await writeFile(join(docs, "report.pdf"), "%PDF-1.7 not really")
      noteSpaceChanged(spaceId)
      const entry = (await readDocumentCatalogSnapshot(spaceId)).entries.find(
        (candidate) => candidate.kind === "document" && candidate.descriptor.path === "report.pdf"
      )
      if (entry?.kind !== "document") throw new Error("report.pdf isn't listed")
      const documentId = entry.handle.documentId
      const store = derivedStore()
      store.putContents(key({ documentId }), { state: "ready", output: { parts: [], facts: {}, gaps: [] } })
      store.putContents(key({ documentId: "doc_deleted_earlier" }), {
        state: "ready",
        output: { parts: [], facts: {}, gaps: [] },
      })

      expect(await sweepDerivedOutput(spaceId)).toBe(1)
      expect(store.listing(spaceId).map((row) => row.documentId)).toEqual([documentId])

      await rm(join(docs, "report.pdf"))
      noteSpaceChanged(spaceId)
      expect(await sweepDerivedOutput(spaceId)).toBe(1)
      expect(store.listing(spaceId)).toEqual([])
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })
})
