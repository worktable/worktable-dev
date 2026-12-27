import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import fc from "fast-check"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createWorkspaceExport,
  importWorkspaceExport,
} from "./workspace-transfer.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  writeWorkspaceManifest,
} from "./workspace.ts"

let root: string
let source: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-transfer-"))
  source = join(root, "source")
  setWorkspaceRootOverride(source)
  // These fixtures exercise the historical JSON export format, which can
  // contain only V1 storage. Import still must produce a current workspace.
  writeWorkspaceManifest({ ...ensureWorkspaceManifest(), version: 1 })
  await mkdir(join(source, "spaces", "notes", "docs"), { recursive: true })
  await mkdir(join(source, "spaces", "empty"), { recursive: true })
  await writeFile(
    join(source, "spaces", "notes", "docs", "hello.md"),
    "# Hello\n"
  )
  await writeFile(
    join(source, "spaces", "notes", "binary.dat"),
    Buffer.from([0, 1, 2, 255])
  )
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  await rm(root, { recursive: true, force: true })
})

describe("workspace export/import", () => {
  it("rejects path traversal before creating a destination (fast-check)", async () => {
    const bundleFile = join(root, "unsafe.wtb.json")
    const base = await createWorkspaceExport()
    const unsafePath = fc.oneof(
      fc.constant(".."),
      fc.constant("../escape"),
      fc.constant("/absolute"),
      fc.constant("spaces\\escape"),
      fc.string({ maxLength: 40 }).map((value) => `../${value}`),
      fc.string({ maxLength: 40 }).map((value) => `/tmp/${value}`),
      fc.string({ maxLength: 40 }).map((value) => `spaces\\${value}`)
    )
    let iteration = 0

    await fc.assert(
      fc.asyncProperty(unsafePath, async (path) => {
        await writeFile(
          bundleFile,
          JSON.stringify({ ...base, directories: [path] })
        )
        const destination = join(root, `unsafe-target-${iteration++}`)
        await expect(
          importWorkspaceExport(bundleFile, destination)
        ).rejects.toThrow(/invalid workspace path|unsafe workspace path/)
        await expect(
          readFile(join(destination, "worktable.workspace.json"))
        ).rejects.toThrow()
      }),
      { numRuns: 50 }
    )
  })
})
