import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import fc from "fast-check"
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  createWorkspaceExport,
  importWorkspaceExport,
  WORKSPACE_EXPORT_MAX_ENCODED_BYTES,
  writeWorkspaceExport,
} from "./workspace-transfer.ts"
import {
  ensureWorkspaceManifest,
  isWorkspaceManifest,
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
  it("round-trips a real workspace as an independent one-way snapshot", async () => {
    const sourceManifest = ensureWorkspaceManifest()
    const bundleFile = join(root, "workspace.wtb.json")
    const bundle = await writeWorkspaceExport(bundleFile)
    const destination = join(root, "restored")
    const imported = await importWorkspaceExport(bundleFile, destination)

    expect(bundle.sourceWorkspaceId).toBe(sourceManifest.id)
    expect(imported.id).not.toBe(sourceManifest.id)
    expect(imported.version).toBe(2)
    expect(imported.provenance).toMatchObject({
      source: { workspaceId: sourceManifest.id },
      snapshotAt: bundle.exportedAt,
      oneWay: true,
    })
    expect(
      await readFile(
        join(destination, "spaces", "notes", "docs", "hello.md"),
        "utf8"
      )
    ).toBe("# Hello\n")
    expect(
      await readFile(join(destination, "spaces", "notes", "binary.dat"))
    ).toEqual(Buffer.from([0, 1, 2, 255]))
    const restoredManifest = JSON.parse(
      await readFile(join(destination, "worktable.workspace.json"), "utf8")
    )
    expect(isWorkspaceManifest(restoredManifest)).toBe(true)
    expect(restoredManifest.id).toBe(imported.id)
    expect(restoredManifest.version).toBe(2)
    expect((await stat(bundleFile)).size).toBeLessThanOrEqual(
      WORKSPACE_EXPORT_MAX_ENCODED_BYTES
    )

    const capturedManifest = JSON.parse(
      Buffer.from(
        bundle.files.find((file) => file.path === "worktable.workspace.json")!
          .data,
        "base64"
      ).toString("utf8")
    )
    expect({
      id: bundle.sourceWorkspaceId,
      name: bundle.sourceWorkspaceName,
    }).toEqual({ id: capturedManifest.id, name: capturedManifest.name })
  })

  it("refuses symlinks instead of following them", async () => {
    await symlink(
      join(source, "worktable.workspace.json"),
      join(source, "spaces", "manifest-link")
    )
    await expect(createWorkspaceExport()).rejects.toThrow(/refuses symlink/)
  })

  it("verifies integrity before creating the destination", async () => {
    const bundleFile = join(root, "tampered.wtb.json")
    await writeWorkspaceExport(bundleFile)
    const bundle = JSON.parse(await readFile(bundleFile, "utf8"))
    const file = bundle.files.find((entry: { path: string }) =>
      entry.path.endsWith("hello.md")
    )
    file.data = Buffer.from("tampered").toString("base64")
    await writeFile(bundleFile, JSON.stringify(bundle))
    const destination = join(root, "never-created")
    await expect(
      importWorkspaceExport(bundleFile, destination)
    ).rejects.toThrow(/integrity check failed/)
    await expect(
      readFile(join(destination, "worktable.workspace.json"))
    ).rejects.toThrow()
  })

  it("never replaces an existing workspace", async () => {
    const bundleFile = join(root, "workspace.wtb.json")
    await writeWorkspaceExport(bundleFile)
    const destination = join(root, "existing")
    setWorkspaceRootOverride(destination)
    ensureWorkspaceManifest()
    setWorkspaceRootOverride(source)
    await expect(
      importWorkspaceExport(bundleFile, destination)
    ).rejects.toThrow(/never replaced/)
  })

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
