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

const key = (documentId: string): DerivedKey => ({
  spaceId,
  documentId,
  version: "sha256:aaa",
  kind: "contents",
  variant: "",
  maker: "pdf",
  makerVersion: 1,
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
      store.putContents(key(documentId), { state: "ready", output: { parts: [], facts: {}, gaps: [] } })
      store.putContents(key("doc_deleted_earlier"), {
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
