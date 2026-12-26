import { describe, expect, it } from "bun:test"
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, relative, sep } from "node:path"
import {
  materializeDocumentIdsAt,
  planDocumentIdMaterialization,
} from "./document-id-materialization.ts"
import {
  mintDocumentId,
} from "./document-inventory.ts"

const CREATED_AT = "2026-08-28T00:00:00.000Z"

async function writeWorkspaceManifest(root: string): Promise<void> {
  await writeFile(
    join(root, "worktable.workspace.json"),
    `${JSON.stringify({
      type: "worktable.workspace",
      version: 1,
      id: "workspace-materialization",
      name: "Materialization",
      createdAt: CREATED_AT,
      cloud: { status: "unlinked" },
    })}\n`
  )
}

async function writeSpace(root: string, id: string): Promise<void> {
  await mkdir(join(root, "spaces", id, "docs"), { recursive: true })
  await mkdir(join(root, "spaces", id, "widgets"), { recursive: true })
  await writeFile(
    join(root, "spaces", id, "space.json"),
    `${JSON.stringify({
      type: "worktable.space",
      version: 1,
      id,
      name: id,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
      createdBy: "test",
      settings: { docOrder: [], docSort: "custom" },
    })}\n`
  )
}

async function treeSnapshot(
  root: string
): Promise<
  Array<{ path: string; kind: "directory" | "file"; bytes?: string }>
> {
  const result: Array<{
    path: string
    kind: "directory" | "file"
    bytes?: string
  }> = []
  const walk = async (directory: string): Promise<void> => {
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const absolutePath = join(directory, entry.name)
      const path = relative(root, absolutePath).split("\\").join("/")
      if (entry.isDirectory()) {
        result.push({ path, kind: "directory" })
        await walk(absolutePath)
      } else {
        result.push({
          path,
          kind: "file",
          bytes: (await readFile(absolutePath)).toString("base64"),
        })
      }
    }
  }
  await walk(root)
  return result
}

describe("document ID materialization", () => {
  if (sep === "/") {
  }

  it("fails before writing when durable IDs collide across Spaces", async () => {
    const root = await mkdtemp(
      join(tmpdir(), "worktable-document-ids-blocked-")
    )
    try {
      await writeWorkspaceManifest(root)
      await writeSpace(root, "alpha")
      await writeSpace(root, "beta")
      await writeFile(join(root, "spaces", "alpha", "docs", "a.md"), "# A\n")
      await writeFile(join(root, "spaces", "beta", "docs", "b.md"), "# B\n")
      const duplicateId = mintDocumentId()
      for (const [spaceId, name] of [
        ["alpha", "a"],
        ["beta", "b"],
      ] as const) {
        await writeFile(
          join(root, "spaces", spaceId, "documents.meta.json"),
          `${JSON.stringify({
            type: "worktable.document-inventory",
            version: 1,
            documents: {
              [duplicateId]: {
                path: name,
                format: { id: "worktable.markdown", sourceVersion: 1 },
                source: { kind: "file", relativePath: `docs/${name}.md` },
              },
            },
          })}\n`
        )
      }
      const duplicate = await planDocumentIdMaterialization(root)
      expect(duplicate.clean).toBe(false)
      expect(duplicate.diagnostics).toContainEqual(
        expect.objectContaining({
          message: expect.stringContaining("durable document ID is also used"),
        })
      )
      const beforeDuplicate = await treeSnapshot(root)
      await expect(
        materializeDocumentIdsAt(root, {
          workspaceId: duplicate.workspaceId,
          workspaceContentCheckpoint: duplicate.workspaceContentCheckpoint,
        })
      ).rejects.toThrow("materialization census failed")
      expect(await treeSnapshot(root)).toEqual(beforeDuplicate)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
