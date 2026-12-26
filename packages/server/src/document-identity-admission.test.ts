import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SpaceFile } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { recordDocAlias } from "./doc-aliases.ts"
import { buildDocumentCatalog } from "./document-catalog.ts"
import { setDocumentLifecycleStepHookForTests } from "./document-lifecycle-journal.ts"
import { createHtmlDocument } from "./html-document-create.ts"
import { admitManagedDocumentWrite } from "./document-identity-admission.ts"
import { BUILTIN_DOCUMENT_FORMATS } from "./document-format-registry.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import {
  listDocumentGenerationsV2,
  readDocumentGenerationV2,
} from "./document-version-store-v2.ts"
import {
  convertDocToMarkdownStorage,
  getDocVersion,
  listDocVersions,
  readDoc,
  recordExternalDocChange,
  writeDoc,
  writeSpace,
} from "./store.ts"
import { buildWidgetFile } from "./widget-authoring.ts"
import {
  readWidget,
  withWidgetWriteLock,
  writeWidget,
} from "./widget-store.ts"
import {
  getWidgetVersion,
  listWidgetVersions,
  recordExternalWidgetChange,
} from "./widget-version-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { resetWorkspaceSafetyForTests } from "./workspace-safety.ts"

let root = ""
const spaceId = "identity-admission"

function space(): SpaceFile {
  const now = "2026-08-28T00:00:00.000Z"
  return {
    type: "worktable.space",
    version: 1,
    id: spaceId,
    name: "Identity admission",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

async function catalogDocument(path: string) {
  const catalog = await buildDocumentCatalog({ workspaceRoot: root, spaceId })
  const entry = catalog.entries.find(
    (candidate) =>
      candidate.kind === "document" && candidate.descriptor.path === path
  )
  if (!entry || entry.kind !== "document") {
    throw new Error(`Expected catalog document: ${path}`)
  }
  return entry
}

function admitManagedHtmlTransaction<
  T extends {
    data: unknown | null
    error: string | null
    release?: () => void
  },
>(path: string, transaction: () => Promise<T>): Promise<T> {
  return admitManagedDocumentWrite({
    spaceId,
    path,
    family: "html",
    transaction,
    committedClaim: (result) =>
      result.data && !result.error
        ? {
            format: {
              id: BUILTIN_DOCUMENT_FORMATS.html,
              sourceVersion: 1,
            },
            source: {
              kind: "bundle",
              relativePath: `widgets/${path}`,
            },
          }
        : null,
    onAdmissionFailure: (result) => result.release?.(),
  })
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-identity-admission-"))
  setAppDirOverride(join(root, "app"))
  setWorkspaceRootOverride(root)
  ensureWorkspaceManifest()
  await writeSpace(space())
})

afterEach(async () => {
  setDocumentLifecycleStepHookForTests(null)
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  resetWorkspaceSafetyForTests()
  await rm(root, { recursive: true, force: true })
})

describe("managed document identity admission", () => {

  it("makes new managed Markdown and HTML documents durable across updates", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<
      string,
      unknown
    >
    await writeFile(
      manifestPath,
      `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`
    )

    expect(
      (
        await writeDoc(spaceId, "new-note", "# First\n", {
          managedIdentity: true,
        })
      ).ok
    ).toBe(true)
    const markdown = await catalogDocument("new-note")
    expect(markdown.handle.identity).toBe("durable")
    const markdownId = markdown.handle.documentId
    expect(
      (
        await writeDoc(spaceId, "new-note", "# Updated\n", {
          managedIdentity: true,
        })
      ).ok
    ).toBe(true)
    expect((await catalogDocument("new-note")).handle.documentId).toBe(
      markdownId
    )
    const markdownGenerations = await listDocumentGenerationsV2({
      workspaceRoot: root,
      spaceId,
      documentId: markdownId,
    })
    expect(markdownGenerations).toHaveLength(2)
    const markdownVersions = await listDocVersions("identity-admission", "new-note")
    expect(
      (await getDocVersion(spaceId, "new-note", markdownVersions.at(-1)!.id))
        ?.after.content
    ).toBe("# First\n")

    const richPath = "exact-rich"
    expect(
      (
        await writeDoc(
          spaceId,
          richPath,
          [{ type: "paragraph", content: [] }],
          {
            managedIdentity: true,
            updatedBy: "agent",
            source: "mcp",
          }
        )
      ).ok
    ).toBe(true)
    const rich = await catalogDocument(richPath)
    const externalRich =
      '[ { "type": "paragraph", "content": [{"type":"text","text":"External","styles":{}}] } ]\n'
    await writeFile(
      join(root, "spaces", spaceId, "docs", `${richPath}.json`),
      externalRich
    )
    const externalRichProvenance = await recordExternalDocChange(
      spaceId,
      richPath
    )
    const externalRichGeneration = await readDocumentGenerationV2({
      workspaceRoot: root,
      spaceId,
      documentId: rich.handle.documentId,
      generationId: externalRichProvenance!.versionId,
    })
    expect(
      new TextDecoder().decode(
        externalRichGeneration!.authoredSource.entries[0]!.bytes
      )
    ).toBe(externalRich)
    expect(
      (
        await writeDoc(
          spaceId,
          richPath,
          [{ type: "paragraph", content: [] }],
          {
            managedIdentity: true,
            updatedBy: "user",
            source: "browser-yjs",
          }
        )
      ).ok
    ).toBe(true)
    expect(
      (
        await readDocumentGenerationV2({
          workspaceRoot: root,
          spaceId,
          documentId: rich.handle.documentId,
          generationId: externalRichProvenance!.versionId,
        })
      )?.manifest.checkpoint
    ).toMatchObject({
      meaningful: true,
      kind: "source-transition",
      transition: { from: "external", to: "human" },
    })

    expect((await writeDoc(spaceId, "pre-tracking", "# Original\n")).ok).toBe(
      true
    )
    expect(
      (
        await writeDoc(spaceId, "pre-tracking", "# Replacement\n", {
          managedIdentity: true,
        })
      ).ok
    ).toBe(true)
    const preTrackingVersions = await listDocVersions(spaceId, "pre-tracking")
    expect(preTrackingVersions).toHaveLength(2)
    expect(
      (
        await getDocVersion(
          spaceId,
          "pre-tracking",
          preTrackingVersions.at(-1)!.id
        )
      )?.after.content
    ).toBe("# Original\n")

    expect(
      (await writeDoc(spaceId, "edited-provisional", "# Draft\n")).ok
    ).toBe(true)
    expect((await catalogDocument("edited-provisional")).handle.identity).toBe(
      "provisional"
    )
    await dispatchOperation("docs.edit", {
      spaceId,
      docPath: "edited-provisional",
      edits: [{ oldText: "# Draft\n", newText: "# Draft\n\nAgent update\n" }],
    })
    const edited = await catalogDocument("edited-provisional")
    expect(edited.handle.identity).toBe("durable")
    expect(
      await listDocumentGenerationsV2({
        workspaceRoot: root,
        spaceId,
        documentId: edited.handle.documentId,
      })
    ).toHaveLength(2)

    const htmlPath = "boards/status"
    const createdWidget = await createHtmlDocument({
      spaceId,
      explicitId: htmlPath,
      name: "Status",
      metadata: { purpose: "acceptance" },
      permissions: { network: true, records: {}, state: { read: true, write: true } },
      html: "<h1>First</h1>",
      createdBy: "test",
      versionSource: "rest-api",
      versionUpdatedBy: "user",
    })
    expect(createdWidget.error).toBeUndefined()
    const durableHtml = await catalogDocument(htmlPath)
    expect(durableHtml.handle.identity).toBe("durable")
    const htmlDocumentId = durableHtml.handle.documentId

    const htmlUpdate = await createHtmlDocument({
      spaceId,
      explicitId: htmlPath,
      name: "Current status",
      html: "<h1>Updated</h1>",
      createdBy: "test",
      versionSource: "rest-api",
      versionUpdatedBy: "user",
    })
    expect(htmlUpdate.error).toBeUndefined()
    expect((await catalogDocument(htmlPath)).handle.documentId).toBe(
      htmlDocumentId
    )
    expect(
      await listDocumentGenerationsV2({
        workspaceRoot: root,
        spaceId,
        documentId: htmlDocumentId,
      })
    ).toHaveLength(2)
    const htmlVersions = await listWidgetVersions(spaceId, htmlPath)
    expect(
      (await getWidgetVersion(spaceId, htmlPath, htmlVersions.at(-1)!.id))
        ?.after.content
    ).toMatchObject({
      html: "<h1>First</h1>",
      widget: {
        name: "Status",
        metadata: { purpose: "acceptance" },
        permissions: { network: true, records: {} },
      },
    })

    const sourcePath = join(root, "spaces", spaceId, "docs", `${htmlPath}.html`)
    const externalHtml = "<h1>Filesystem status</h1><!-- exact source marker -->\n"
    await writeFile(sourcePath, externalHtml)
    const externalHtmlProvenance = await recordExternalWidgetChange(
      spaceId,
      htmlPath
    )
    const externalHtmlGeneration = await readDocumentGenerationV2({
      workspaceRoot: root,
      spaceId,
      documentId: htmlDocumentId,
      generationId: externalHtmlProvenance!.versionId,
    })
    expect(
      new TextDecoder().decode(
        externalHtmlGeneration!.authoredSource.entries.find(
          (entry) => entry.path === "document.html"
        )!.bytes
      )
    ).toBe(externalHtml)
    const afterExternal = await createHtmlDocument({
      spaceId,
      explicitId: htmlPath,
      name: "Human status",
      html: "<h1>Human update</h1>",
      createdBy: "test",
      versionSource: "browser-yjs",
      versionUpdatedBy: "user",
    })
    expect(afterExternal.error).toBeUndefined()
    expect(
      (
        await readDocumentGenerationV2({
          workspaceRoot: root,
          spaceId,
          documentId: htmlDocumentId,
          generationId: externalHtmlProvenance!.versionId,
        })
      )?.manifest.checkpoint
    ).toMatchObject({
      meaningful: true,
      kind: "source-transition",
      transition: { from: "external", to: "human" },
    })
  }, 15_000)

  it("refuses managed writes when another format, an alias, or a conflict owns the path", async () => {
    expect((await writeDoc(spaceId, "shared", "# Markdown\n")).ok).toBe(true)
    await expect(
      admitManagedHtmlTransaction("shared", () =>
        withWidgetWriteLock(spaceId, "shared", () =>
          writeWidget(
            spaceId,
            buildWidgetFile({
              id: "shared",
              name: "HTML",
              createdBy: "test",
            }),
            "<h1>HTML</h1>"
          )
        )
      )
    ).rejects.toThrow("Another document")
    expect((await readWidget(spaceId, "shared")).data).toBeNull()
    expect((await readDoc(spaceId, "shared")).data).toBe("# Markdown\n")

    await recordDocAlias(spaceId, "reserved", "current", "exact")
    const aliasWrite = await writeDoc(spaceId, "reserved", "# Hidden\n", {
      managedIdentity: true,
    })
    expect(aliasWrite.ok).toBe(false)
    expect(aliasWrite.error).toContain("reserved")
    expect((await readDoc(spaceId, "reserved")).data).toBeNull()

    const sourceSuffixWrite = await writeDoc(
      spaceId,
      "new-document.md",
      "# Hidden\n",
      { managedIdentity: true }
    )
    expect(sourceSuffixWrite.ok).toBe(false)
    expect((await readDoc(spaceId, "new-document.md")).data).toBeNull()

    const docs = join(root, "spaces", spaceId, "docs")
    expect((await writeDoc(spaceId, "protected", "# Original\n")).ok).toBe(
      true
    )
    const sanitizedWrite = await writeDoc(
      spaceId,
      "pro..tected",
      "# Replacement\n",
      { managedIdentity: true }
    )
    expect(sanitizedWrite.ok).toBe(false)
    expect((await readDoc(spaceId, "protected")).data).toBe("# Original\n")

    expect(
      (
        await writeDoc(spaceId, "richdoc", [
          {
            type: "paragraph",
            content: [{ type: "text", text: "Original", styles: {} }],
          },
        ])
      ).ok
    ).toBe(true)
    const sanitizedConversion = await convertDocToMarkdownStorage(
      spaceId,
      "rich..doc",
      { managedIdentity: true }
    )
    expect(sanitizedConversion.ok).toBe(false)
    expect((await readDoc(spaceId, "richdoc")).storedAs).toBe("json")

    await mkdir(docs, { recursive: true })
    await writeFile(join(docs, "conflicted.md"), "# Markdown\n")
    await writeFile(join(docs, "conflicted.json"), "[]")
    const conflictWrite = await writeDoc(
      spaceId,
      "conflicted",
      "# Replacement\n",
      { managedIdentity: true }
    )
    expect(conflictWrite.ok).toBe(false)
    expect(conflictWrite.error).toContain("conflicting documents")
    expect(await readFile(join(docs, "conflicted.md"), "utf8")).toBe(
      "# Markdown\n"
    )
    expect(await readFile(join(docs, "conflicted.json"), "utf8")).toBe("[]")
  })
})
