import { describe, expect, it } from "bun:test"
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  preflightDocumentWorkspace,
} from "./document-preflight.ts"
import { stringifyCanonicalYaml } from "./yaml.ts"

async function writeSpaceManifest(root: string, id: string): Promise<void> {
  await writeFile(
    join(root, "spaces", id, "space.json"),
    JSON.stringify({
      type: "worktable.space",
      version: 1,
      id,
      name: id,
      createdAt: "2026-08-27T00:00:00.000Z",
      updatedAt: "2026-08-27T00:00:00.000Z",
      createdBy: "test",
      settings: {},
    })
  )
}

async function makeWorkspace(spaceId = "meta"): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "worktable-document-preflight-"))
  await mkdir(join(root, "spaces", spaceId, "docs"), { recursive: true })
  await mkdir(join(root, "spaces", spaceId, "widgets"), { recursive: true })
  await writeSpaceManifest(root, spaceId)
  return root
}

async function writeWidget(root: string, id: string): Promise<void> {
  const directory = join(root, "spaces", "meta", "widgets", ...id.split("/"))
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, "widget.yaml"),
    stringifyCanonicalYaml({
      version: 1,
      kind: "worktable.widget",
      id,
      name: "Status",
      createdAt: "2026-08-27T00:00:00.000Z",
      updatedAt: "2026-08-27T00:00:00.000Z",
      createdBy: "test",
      metadata: {},
      runtime: { type: "html", entry: "index.html" },
      permissions: {
        network: false,
        records: {},
        state: { read: true, write: true },
      },
    })
  )
  await writeFile(join(directory, "index.html"), "<h1>Status</h1>")
}

describe("document workspace preflight", () => {
  it("classifies conflicts, portability, metadata, and orphaned sources in one report", async () => {
    const root = await makeWorkspace()
    try {
      const space = join(root, "spaces", "meta")
      const docs = join(space, "docs")
      const widgets = join(space, "widgets")
      await writeFile(join(docs, "same.md"), "markdown")
      await writeFile(join(docs, "same.json"), "[]")
      await writeFile(join(docs, "legacy..md"), "legacy")
      await writeFile(join(docs, "already.html"), "<h1>Raw</h1>")
      await symlink(join(root, "outside"), join(docs, "escape"))
      await mkdir(join(widgets, "content-only"))
      await writeFile(join(widgets, "content-only", "index.html"), "orphan")
      await mkdir(join(widgets, "metadata-only"))
      await writeFile(join(widgets, "metadata-only", "widget.yaml"), "orphan")
      await writeFile(join(space, "docs.meta.json"), "{bad")
      await writeWidget(root, "site")
      await mkdir(join(widgets, "site", "pages"))
      await writeFile(
        join(widgets, "site", "pages", "index.html"),
        "nested asset"
      )

      const report = await preflightDocumentWorkspace(root)
      const codes = report.diagnostics.map((diagnostic) => diagnostic.code)

      expect(report.clean).toBe(false)
      expect(report.conflictCount).toBe(1)
      expect(codes).toEqual(
        expect.arrayContaining([
          "logical-path-conflict",
          "document-warning",
          "filesystem-symlink",
          "orphan-widget-content",
          "orphan-widget-metadata",
          "metadata-invalid-json",
        ])
      )
      expect(
        report.diagnostics.filter(
          (diagnostic) => diagnostic.code === "orphan-widget-content"
        )
      ).toEqual([expect.objectContaining({ path: "widgets/content-only" })])
      expect(await readFile(join(docs, "same.md"), "utf8")).toBe("markdown")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it("rejects symlinked workspace storage roots", async () => {
    const target = await makeWorkspace()
    const linkedParent = await mkdtemp(join(tmpdir(), "worktable-linked-root-"))
    const linkedWorkspace = join(linkedParent, "workspace")
    const linkedSpacesRoot = await mkdtemp(
      join(tmpdir(), "worktable-linked-spaces-")
    )
    const danglingRoot = await makeWorkspace()
    try {
      await symlink(target, linkedWorkspace)
      await symlink(join(target, "spaces"), join(linkedSpacesRoot, "spaces"))
      const docs = join(danglingRoot, "spaces", "meta", "docs")
      await rm(docs, { recursive: true })
      await symlink(join(danglingRoot, "missing-docs"), docs)

      const cases = [
        { root: linkedWorkspace, path: "." },
        { root: linkedSpacesRoot, path: "spaces" },
        { root: danglingRoot, path: "docs" },
      ]
      for (const entry of cases) {
        const report = await preflightDocumentWorkspace(entry.root)
        expect(report.clean).toBe(false)
        expect(report.diagnostics).toContainEqual(
          expect.objectContaining({
            code: "filesystem-symlink",
            path: entry.path,
          })
        )
      }
    } finally {
      await Promise.all(
        [target, linkedParent, linkedSpacesRoot, danglingRoot].map((root) =>
          rm(root, { recursive: true, force: true })
        )
      )
    }
  })
})
