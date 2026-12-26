import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import { readWidgetHtml } from "./widget-store.ts"
import { readWidgetState, writeWidgetState } from "./record-store.ts"
import {
  beginPreparedWorkspaceReplacement,
  prepareWorkspaceReplacement,
} from "./workspace-replacement.ts"
import {
  calculateWorkspaceContentCheckpoint,
  writeWorkspaceExportV2,
} from "./workspace-transfer-v2.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

let root: string
let active: string
let source: string

async function seedDoc(workspace: string, body: string): Promise<void> {
  await mkdir(join(workspace, "spaces", "notes", "docs"), { recursive: true })
  const timestamp = new Date().toISOString()
  await writeFile(join(workspace, "spaces", "notes", "space.json"), JSON.stringify({
    type: "worktable.space", version: 1, id: "notes", name: "Notes",
    createdAt: timestamp, updatedAt: timestamp, createdBy: "test", settings: {},
  }))
  await writeFile(join(workspace, "spaces", "notes", "docs", "note.md"), body)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-replacement-"))
  active = join(root, "active")
  source = join(root, "source")
  setAppDirOverride(join(root, "app"))

  setWorkspaceRootOverride(active)
  ensureWorkspaceManifest()
  await seedDoc(active, "# Destination\n")

  setWorkspaceRootOverride(source)
  ensureWorkspaceManifest()
  await seedDoc(source, "# Imported\n")

  setWorkspaceRootOverride(active)
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

describe("workspace replacement transaction", () => {
  it("imports storage V1 into V2 while preserving destination identity", async () => {
    const manifestPath = join(source, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"))
    await writeFile(manifestPath, JSON.stringify({ ...manifest, version: 1 }))
    setWorkspaceRootOverride(source)
    try {
      expect(await createHtmlDocument({
        spaceId: "notes", explicitId: "panel", name: "Panel",
        html: "<h1>Imported HTML</h1>",
        versionSource: "test", versionUpdatedBy: "test",
      })).toMatchObject({ data: { id: "panel" } })
      await writeWidgetState("notes", "panel", { count: 7 })
    } finally { setWorkspaceRootOverride(active) }
    const destinationManifest = await readFile(
      join(active, "worktable.workspace.json")
    )
    const archive = await writeWorkspaceExportV2(join(root, "source-export"), {
      workspaceRoot: source,
    })
    const prepared = await prepareWorkspaceReplacement(archive.destination)
    const latestManifestValue = JSON.parse(
      destinationManifest.toString("utf8")
    ) as { name: string }
    latestManifestValue.name = "Renamed during review"
    const latestDestinationManifest = Buffer.from(
      `${JSON.stringify(latestManifestValue, null, 2)}\n`
    )
    await writeFile(
      join(active, "worktable.workspace.json"),
      latestDestinationManifest
    )
    expect(latestDestinationManifest).not.toEqual(destinationManifest)
    const transaction = await beginPreparedWorkspaceReplacement(
      prepared.stagingPath,
      undefined,
      prepared.contentCheckpoint,
      await calculateWorkspaceContentCheckpoint(active)
    )
    await transaction.commit()

    expect(await readFile(join(active, "worktable.workspace.json"))).toEqual(
      latestDestinationManifest
    )
    expect(
      await readFile(join(active, "spaces", "notes", "docs", "note.md"), "utf8")
    ).toBe("# Imported\n")
    expect(await readWidgetHtml("notes", "panel")).toEqual({ data: "<h1>Imported HTML</h1>", error: null })
    expect(await readWidgetState("notes", "panel")).toEqual({ count: 7 })
    expect(await readFile(join(active, "spaces", "notes", "docs", "panel.html"), "utf8"))
      .toBe("<h1>Imported HTML</h1>")
  }, 30_000)

  it("refuses prepared content changed after the review checkpoint", async () => {
    const archive = await writeWorkspaceExportV2(join(root, "source-export"), {
      workspaceRoot: source,
    })
    const prepared = await prepareWorkspaceReplacement(archive.destination)
    await writeFile(
      join(prepared.stagingPath, "spaces", "notes", "docs", "injected.md"),
      "not reviewed\n"
    )

    await expect(
      beginPreparedWorkspaceReplacement(
        prepared.stagingPath,
        prepared.backupPath,
        prepared.contentCheckpoint,
        await calculateWorkspaceContentCheckpoint(active)
      )
    ).rejects.toThrow(/changed after review/)
    expect(
      await readFile(join(active, "spaces", "notes", "docs", "note.md"), "utf8")
    ).toBe("# Destination\n")
  })
})
