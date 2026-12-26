import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import type { SpaceFile } from "@worktable/types"
import {
  createAnnotation,
  listAnnotations,
  readAnnotation,
} from "./annotation-store.ts"
import { renameDocAndSync, renameDocsByPrefixAndSync } from "./doc-rename.ts"
import { moveDocumentFolder } from "./document-folder-move.ts"
import { buildDocumentCatalog } from "./document-catalog.ts"
import {
  mintDocumentId,
  updateDocumentInventory,
} from "./document-inventory.ts"
import { resolveDocAlias } from "./doc-aliases.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import { onDocContentChanged } from "./content-events.ts"
import { docExists, readDoc, setDocArchived, writeDoc, writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { onWorkspaceChange } from "./workspace-events.ts"
import { yjsManager } from "./yjs-manager.ts"

const testDir = join(tmpdir(), `worktable-doc-rename-lifecycle-${Date.now()}`)

function makeSpace(id: string): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: id,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

async function claimMarkdown(path: string): Promise<string> {
  const documentId = mintDocumentId()
  await updateDocumentInventory("space", {
    upsert: [
      {
        documentId,
        path,
        format: { id: "worktable.markdown", sourceVersion: 1 },
        source: { kind: "file", relativePath: `docs/${path}.md` },
      },
    ],
  })
  return documentId
}

beforeEach(async () => {
  mkdirSync(testDir, { recursive: true })
  setWorkspaceRootOverride(testDir)
  ensureWorkspaceManifest()
  await writeSpace(makeSpace("space"))
})

afterEach(() => {
  setWorkspaceRootOverride(null)
  if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true })
})

describe("document rename lifecycle", () => {
  it("gives MCP the same annotation-aware rename lifecycle as REST", async () => {
    await writeDoc("space", "old", "# Old")
    const documentId = mintDocumentId()
    await updateDocumentInventory("space", {
      upsert: [
        {
          documentId,
          path: "old",
          format: { id: "worktable.markdown", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/old.md" },
        },
      ],
    })
    const created = await createAnnotation("space", {
      target: { type: "doc", docPath: "old" },
      category: "comment",
      body: "Move with the document.",
    })

    const contentSignals: string[] = []
    const workspaceSignals: string[] = []
    const stopContent = onDocContentChanged((_spaceId, path) => {
      contentSignals.push(path)
    })
    const stopWorkspace = onWorkspaceChange((event) => {
      workspaceSignals.push(event.type)
    })

    let result: { ok: boolean; oldPath: string; newPath: string }
    try {
      result = (await dispatchOperation("docs.rename", {
        spaceId: "space",
        oldPath: "/old",
        newPath: "/folder/new",
      })) as { ok: boolean; oldPath: string; newPath: string }
    } finally {
      stopContent()
      stopWorkspace()
    }

    expect(result).toEqual({ ok: true, oldPath: "old", newPath: "folder/new" })
    expect(contentSignals).toHaveLength(2)
    expect(contentSignals).toContain("old")
    expect(contentSignals).toContain("folder/new")
    expect(workspaceSignals).toContain("documentCorpus")
    expect(await docExists("space", "old")).toBe(false)
    expect(await docExists("space", "folder/new")).toBe(true)
    expect((await resolveDocAlias("space", "old")).path).toBe("folder/new")
    const oldPathRead = (await dispatchOperation("docs.read", {
      spaceId: "space",
      docPath: "/old",
    })) as { docPath: string; content: string }
    expect(oldPathRead.docPath).toBe("folder/new")
    expect(oldPathRead.content).toContain("Old")
    await expect(
      dispatchOperation("docs.write", { lifetime: "durable",
        spaceId: "space",
        docPath: "old",
        content: "# Replacement",
      })
    ).rejects.toThrow("reserved")
    expect(
      (await listAnnotations("space", { target: { docPath: "old" } })).total
    ).toBe(0)

    const moved = await readAnnotation("space", created.annotation.id)
    expect("docPath" in moved.target && moved.target.docPath).toBe("folder/new")
    const catalog = await buildDocumentCatalog({
      workspaceRoot: testDir,
      spaceId: "space",
    })
    const stable = catalog.entries.find(
      (entry) =>
        entry.kind === "document" && entry.descriptor.path === "folder/new"
    )
    expect(stable?.kind).toBe("document")
    if (stable?.kind === "document") {
      expect(stable.descriptor.documentId).toBe(documentId)
      expect(stable.handle).toMatchObject({
        identity: "durable",
        source: {
          kind: "file",
          relativePath: "docs/folder/new.md",
        },
      })
    }
  })

  it("surfaces missing, ambiguous, and colliding MCP renames instead of reporting success", async () => {
    await writeDoc("space", "occupied", "# Occupied")
    await writeDoc("space", "source", "# Source")
    await claimMarkdown("source")
    await writeDoc("space", "ambiguous", "# Markdown source")
    const ambiguousJson = join(
      testDir,
      "spaces",
      "space",
      "docs",
      "ambiguous.json"
    )
    writeFileSync(ambiguousJson, "[]\n")

    await expect(
      dispatchOperation("docs.rename", {
        spaceId: "space",
        oldPath: "missing",
        newPath: "somewhere",
      })
    ).rejects.toThrow("Doc not found")
    await expect(
      dispatchOperation("docs.rename", {
        spaceId: "space",
        oldPath: "ambiguous",
        newPath: "ambiguous-target",
      })
    ).rejects.toThrow("Document sources are ambiguous at their source path")
    // Someone has the destination open: still a taken name, not a failure.
    const paragraph = [{ type: "paragraph", content: [] }] as never
    await writeDoc("space", "open", paragraph)
    await writeDoc("space", "folder/one", "# Folder one")
    await writeDoc("space", "moved/one", paragraph)
    await yjsManager.getOrCreateDoc("space", "open")
    await yjsManager.getOrCreateDoc("space", "moved/one")
    try {
      await expect(
        dispatchOperation("docs.rename", {
          spaceId: "space",
          oldPath: "source",
          newPath: "open",
        })
      ).rejects.toThrow("Target path already exists: open")
      expect(await moveDocumentFolder("space", "folder", "moved")).toMatchObject(
        { ok: false, error: "Target path already exists: moved/one" }
      )
      expect(
        (await renameDocsByPrefixAndSync("space", "folder", "moved")).error
      ).toBe("Target path already exists: moved/one")
      // An archived Doc is out of sight, so a rename onto it says it's there.
      await writeDoc("space", "shelved", "# Shelved")
      await setDocArchived("space", "shelved", true, "test")
      expect((await renameDocAndSync("space", "source", "shelved")).error).toBe(
        "Target path already exists: shelved. An archived document has it; restore or delete that one first."
      )
      // A document busy with another change refuses the move as a conflict.
      await yjsManager.withDocGenerationTransitions(
        "space",
        ["source"],
        async () =>
          expect(
            (await renameDocAndSync("space", "source", "elsewhere")).error
          ).toBe("Another change to source is in progress. Try again."),
        () => false
      )
    } finally {
      await yjsManager.shutdown()
    }
    expect((await readDoc("space", "source")).data).toBe("# Source")
    expect((await readDoc("space", "occupied")).data).toBe("# Occupied")
    expect((await readDoc("space", "folder/one")).data).toBe("# Folder one")
    expect(await docExists("space", "elsewhere")).toBe(false)
    expect(existsSync(ambiguousJson)).toBe(true)
    expect(await docExists("space", "ambiguous-target")).toBe(false)
  })
})
