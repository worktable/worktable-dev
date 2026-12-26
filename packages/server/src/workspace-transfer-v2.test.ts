import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
  rename,
} from "node:fs/promises"
import { createWriteStream } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { spawnSync } from "node:child_process"
import { pipeline } from "node:stream/promises"
import * as yazl from "yazl"
import type { DocumentId } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import { buildDocumentCatalog } from "./document-catalog.ts"
import { BUILTIN_DOCUMENT_FORMATS } from "./document-format-registry.ts"
import { writeDocumentGenerationV2 } from "./document-version-store-v2.ts"
import {
  calculateLocalWorkspaceContentCheckpoints,
  importWorkspaceExportV2,
  inspectWorkspaceExportV2,
  isWorkspaceExportV2,
  writeWorkspaceExportV2,
  type WorkspaceExportV2Manifest,
  WORKSPACE_EXPORT_V2_MAX_EXPANDED_BYTES,
  WORKSPACE_EXPORT_V2_MAX_ARCHIVE_BYTES,
  WORKSPACE_EXPORT_V2_MAX_ARCHIVE_ENTRIES,
} from "./workspace-transfer-v2.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { storageLimitBytes, storageTotalLimitBytes, storageGraceBytes } from "./storage-limit.ts"
import { WorkspaceExportPathError } from "./workspace-package-path.ts"

async function addV2Generation(
  createdAt: string,
  suffix: string,
  meaningful = false,
  documentId = "doc_VVVVVVVVVVVVVVVVVVVVVV" as DocumentId
): Promise<string> {
  const generationId = `${createdAt.replace(
    /[:.]/g,
    "-"
  )}-000000-${suffix.padEnd(8, "0").slice(0, 8)}`
  await writeDocumentGenerationV2({
    workspaceRoot: source,
    spaceId: "notes",
    documentId,
    generationId,
    logicalPath: "welcome-v2",
    format: { id: BUILTIN_DOCUMENT_FORMATS.markdown, sourceVersion: 1 },
    operation: meaningful ? "checkpoint" : "update",
    createdAt,
    createdBy: "test",
    source: "history-policy",
    ...(meaningful
      ? { checkpoint: { meaningful: true, kind: "manual" as const } }
      : {}),
    authoredSource: {
      kind: "file",
      entries: [{ path: "document.md", bytes: Buffer.from(suffix) }],
    },
  })
  return `versions/notes/documents/${documentId}/${generationId}`
}

async function addVersion(
  createdAt: string,
  suffix: string,
  meaningful = false
): Promise<string> {
  const id = `${createdAt.replace(
    /[:.]/g,
    "-"
  )}-000000-${suffix.padEnd(8, "0").slice(0, 8)}`
  const path = join(
    source,
    "versions",
    "notes",
    "docs",
    "welcome",
    `${id}.json`
  )
  await mkdir(join(path, ".."), { recursive: true })
  await writeFile(
    path,
    `${JSON.stringify({
      createdAt,
      checkpoint: { meaningful },
      content: `Version ${suffix}`,
    })}\n`
  )
  return `versions/notes/docs/welcome/${id}.json`
}

let root: string
let source: string
let appDir: string

async function replaceArchiveEntry(
  sourceArchive: string,
  destinationArchive: string,
  targetPath: string,
  replacement: Buffer
): Promise<void> {
  const listing = spawnSync("unzip", ["-Z1", sourceArchive], {
    encoding: "utf8",
  })
  if (listing.status !== 0) {
    throw new Error(`could not list test archive: ${listing.stderr}`)
  }
  const zip = new yazl.ZipFile()
  const writing = pipeline(
    zip.outputStream,
    createWriteStream(destinationArchive)
  )
  for (const path of listing.stdout.trim().split("\n")) {
    if (path.endsWith("/")) {
      zip.addEmptyDirectory(path.slice(0, -1))
      continue
    }
    const extracted = spawnSync("unzip", ["-p", sourceArchive, path], {
      encoding: "buffer",
      maxBuffer: 32 * 1024 * 1024,
    })
    if (extracted.status !== 0) {
      throw new Error(`could not read test archive entry: ${path}`)
    }
    zip.addBuffer(path === targetPath ? replacement : extracted.stdout, path)
  }
  zip.end()
  await writing
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "worktable-transfer-v2-")))
  source = join(root, "source")
  appDir = join(root, "app")
  setWorkspaceRootOverride(source)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  await mkdir(join(source, "spaces", "notes", "docs"), { recursive: true })
  await mkdir(join(source, "spaces", "notes", "widgets", "clock"), {
    recursive: true,
  })
  await writeFile(
    join(source, "spaces", "notes", "docs", "welcome.md"),
    "# Welcome\n\nPortable content.\n"
  )
  await writeFile(
    join(source, "spaces", "notes", "widgets", "clock", "index.html"),
    '<meta http-equiv="refresh" content="0;url=https://example.test/leak"><h1>Offline HTML doc</h1><a href="https://example.test/click">leave</a><script>window.evil = true</script>'
  )
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

describe("workspace export v2", () => {
  it("creates a standard, independently browsable ZIP and round-trips content", async () => {
    const sourceManifest = ensureWorkspaceManifest()
    const transactionArtifacts = [
      "spaces/notes/annotations/.store.lock",
      "spaces/notes/annotations/.store.lock.candidate-1-test",
      "spaces/notes/document-data/doc_0000000000000000000000/annotations.json.lock",
      "spaces/notes/document-data/doc_0000000000000000000000/state/.write-lock.stale-1-test",
      "spaces/notes/document-data/doc_0000000000000000000000/state/.worktable-write-1-0123456789abcdef0123456789abcdef.tmp",
      "spaces/notes/document-data/doc_0000000000000000000000/state/revisions/.pending-state/manifest.json",
      "versions/notes/documents/doc_0000000000000000000000/.write-lock.candidate-1-test",
      "versions/notes/documents/doc_0000000000000000000000/.pending-version/manifest.json",
    ]
    for (const path of transactionArtifacts) {
      const absolute = join(source, path)
      await mkdir(dirname(absolute), { recursive: true })
      await writeFile(absolute, '{"pid":1}\n')
    }
    await writeFile(
      join(source, "spaces", "notes", "docs", ".pending-guide.md"),
      "# Authored pending guide\n"
    )
    await writeFile(
      join(source, "spaces", "notes", "docs", ".worktable-write-1-a.tmp"),
      "authored lookalike\n"
    )
    // The current version of welcome.md kept in its history: the same bytes.
    const historyCopy =
      "versions/notes/documents/doc_WWWWWWWWWWWWWWWWWWWWWW/2026-01-01T00-00-00-000Z-000000-aaaaaaaa"
    await writeDocumentGenerationV2({
      workspaceRoot: source,
      spaceId: "notes",
      documentId: "doc_WWWWWWWWWWWWWWWWWWWWWW" as DocumentId,
      generationId: "2026-01-01T00-00-00-000Z-000000-aaaaaaaa",
      logicalPath: "welcome",
      format: { id: BUILTIN_DOCUMENT_FORMATS.markdown, sourceVersion: 1 },
      operation: "update",
      createdAt: "2026-01-01T00:00:00.000Z",
      createdBy: "test",
      source: "test",
      authoredSource: {
        kind: "file",
        entries: [
          { path: "document.md", bytes: Buffer.from("# Welcome\n\nPortable content.\n") },
        ],
      },
    })
    const result = await writeWorkspaceExportV2(join(root, "portable"))

    expect(result.destination).toBe(join(root, "portable.wtb"))
    expect(await isWorkspaceExportV2(result.destination)).toBe(true)
    expect((await stat(result.destination)).mode & 0o777).toBe(0o600)

    const listing = spawnSync("unzip", ["-Z1", result.destination], {
      encoding: "utf8",
    })
    expect(listing.status).toBe(0)
    expect(listing.stdout).toContain("/Open Worktable Export.html")
    expect(listing.stdout).toContain("/README.txt")
    expect(listing.stdout).toContain("/workspace/worktable.workspace.json")
    for (const path of transactionArtifacts) {
      expect(listing.stdout).not.toContain(path)
    }
    // A history copy with the bytes of a live file is stored once, under the
    // live file's path, and listed with sameAs.
    expect(result.manifest.version).toBe(3)
    expect(listing.stdout).not.toContain(`${historyCopy}/source/document.md`)
    expect(listing.stdout).toContain(`${historyCopy}/manifest.json`)
    expect(
      result.manifest.integrity.files.find(
        (file) => file.path === `${historyCopy}/source/document.md`
      )?.sameAs
    ).toBe("spaces/notes/docs/welcome.md")
    // Authored hidden names are a complete copy's, though no list shows them.
    expect(listing.stdout).toContain("docs/.pending-guide.md")
    expect(listing.stdout).toContain("docs/.worktable-write-1-a.tmp")
    const previewPath = listing.stdout
      .split("\n")
      .find((path) => /\/browse\/content\/preview-\d+\.html$/.test(path))
    expect(previewPath).toBeDefined()
    const preview = spawnSync(
      "unzip",
      ["-p", result.destination, previewPath!],
      {
        encoding: "utf8",
      }
    )
    expect(preview.status).toBe(0)
    expect(
      preview.stdout.indexOf("Content-Security-Policy")
    ).toBeGreaterThanOrEqual(0)
    expect(preview.stdout.indexOf("Content-Security-Policy")).toBeLessThan(
      preview.stdout.indexOf("<h1>Offline HTML doc</h1>")
    )
    expect(preview.stdout).not.toContain("example.test")
    expect(preview.stdout).not.toContain("<script")
    const itemPaths = listing.stdout
      .split("\n")
      .filter((path) => /\/browse\/content\/item-\d+\.html$/.test(path))
    const htmlItem = itemPaths
      .map(
        (path) =>
          spawnSync("unzip", ["-p", result.destination, path], {
            encoding: "utf8",
          }).stdout
      )
      .find((contents) => contents.includes("Sandboxed preview"))
    expect(htmlItem).toContain("<iframe sandbox")
    expect(htmlItem).not.toContain("Open raw HTML")
    expect(htmlItem).not.toMatch(/href="[^"]*workspace\/[^"]*\/index\.html"/)

    const inspected = await inspectWorkspaceExportV2(result.destination)
    expect(inspected.manifest.source.workspaceId).toBe(sourceManifest.id)
    expect(inspected.manifest.viewer.status).toBe("complete")
    expect(inspected.archiveSha256).toBe(result.sha256)

    const destination = join(root, "restored")
    const imported = await importWorkspaceExportV2(
      result.destination,
      destination
    )
    expect(imported.id).not.toBe(sourceManifest.id)
    expect(imported.cloud.status).toBe("unlinked")
    expect(imported.provenance).toMatchObject({
      source: { workspaceId: sourceManifest.id },
      snapshotAt: result.manifest.exportedAt,
      oneWay: true,
    })
    expect(
      await readFile(
        join(destination, "spaces", "notes", "docs", "welcome.md"),
        "utf8"
      )
    ).toBe("# Welcome\n\nPortable content.\n")
    // A folder that already holds a workspace is never replaced.
    await expect(
      importWorkspaceExportV2(result.destination, destination)
    ).rejects.toThrow("existing workspaces are never replaced")
    expect(
      JSON.parse(await readFile(join(destination, "worktable.workspace.json"), "utf8")).id
    ).toBe(imported.id)
    // The copy stored once is restored, byte for byte, where it was.
    expect(
      await readFile(join(destination, ...historyCopy.split("/"), "source", "document.md"), "utf8")
    ).toBe("# Welcome\n\nPortable content.\n")
    for (const path of transactionArtifacts) {
      await expect(stat(join(destination, path))).rejects.toThrow()
    }

    // A version 2 package, which stores every file, still imports.
    const older = await writeWorkspaceExportV2(join(root, "older"), {
      formatVersionForTests: 2,
    })
    expect(older.manifest.version).toBe(2)
    expect(older.manifest.integrity.files.some((file) => file.sameAs)).toBe(false)
    const olderRestored = join(root, "older-restored")
    await importWorkspaceExportV2(older.destination, olderRestored)
    expect(
      await readFile(join(olderRestored, ...historyCopy.split("/"), "source", "document.md"), "utf8")
    ).toBe("# Welcome\n\nPortable content.\n")

    // A package whose sameAs names bytes that differ is refused.
    const forged = JSON.parse(
      spawnSync("unzip", ["-p", result.destination, `${result.manifest.archive.root}/worktable-export.json`], {
        encoding: "utf8",
      }).stdout
    ) as WorkspaceExportV2Manifest
    const forgedFile = forged.integrity.files.find((file) => file.sameAs)!
    // An earlier file with different bytes.
    forgedFile.sameAs = "spaces/notes/docs/.pending-guide.md"
    const forgedArchive = join(root, "forged.wtb")
    await replaceArchiveEntry(
      result.destination,
      forgedArchive,
      `${result.manifest.archive.root}/worktable-export.json`,
      Buffer.from(JSON.stringify(forged))
    )
    await expect(inspectWorkspaceExportV2(forgedArchive)).rejects.toThrow(
      "invalid workspace package file"
    )
    expect(
      await readFile(
        join(destination, "spaces", "notes", "docs", ".pending-guide.md"),
        "utf8"
      )
    ).toBe("# Authored pending guide\n")
    // Restored to disk, and still hidden there.
    const restoredPaths = (
      await buildDocumentCatalog({ workspaceRoot: destination, spaceId: "notes" })
    ).entries.map((entry) =>
      entry.kind === "document" ? entry.descriptor.path : entry.pathKey
    )
    expect(restoredPaths).toContain("welcome")
    expect(restoredPaths.filter((path) => path.includes(".pending"))).toEqual([])
  })

  it("supports all, none, age, and per-item history policies", async () => {
    const oldMeaningful = await addVersion(
      "2020-01-01T00:00:00.000Z",
      "old",
      true
    )
    await addVersion("2020-01-02T00:00:00.000Z", "old2")
    const recent = await addVersion(new Date().toISOString(), "new")
    const oldMeaningfulV2 = await addV2Generation(
      "2020-01-01T00:00:00.000Z",
      "old-v2",
      true
    )
    await addV2Generation("2020-01-02T00:00:00.000Z", "old2-v2")
    const recentV2 = await addV2Generation(new Date().toISOString(), "new-v2")
    const retiredDocumentId = "doc_RRRRRRRRRRRRRRRRRRRRRR" as DocumentId
    const oldMeaningfulRetired = await addV2Generation(
      "2020-01-01T00:00:00.000Z",
      "old-retired",
      true,
      retiredDocumentId
    )
    await addV2Generation(
      "2020-01-02T00:00:00.000Z",
      "old2-retired",
      false,
      retiredDocumentId
    )
    const recentRetired = await addV2Generation(
      new Date().toISOString(),
      "new-retired",
      false,
      retiredDocumentId
    )
    const retirementId = "dsv2_delete-retired-history"
    const activeRetiredRoot = join(
      source,
      "versions",
      "notes",
      "documents",
      retiredDocumentId
    )
    const retiredRoot = join(
      source,
      "versions",
      "notes",
      ".retired",
      "documents",
      retiredDocumentId,
      retirementId
    )
    await mkdir(dirname(retiredRoot), { recursive: true })
    await rename(activeRetiredRoot, retiredRoot)
    const retiredPath = (path: string) =>
      path.replace(
        `versions/notes/documents/${retiredDocumentId}`,
        `versions/notes/.retired/documents/${retiredDocumentId}/${retirementId}`
      )

    const all = await writeWorkspaceExportV2(join(root, "all"), {
      history: { mode: "all" },
    })
    expect(all.manifest.history).toMatchObject({
      complete: true,
      includedFiles: 15,
      omittedFiles: 0,
      meaningfulCheckpoints: 3,
    })

    const none = await writeWorkspaceExportV2(join(root, "none"), {
      history: { mode: "none" },
    })
    expect(none.manifest.history).toMatchObject({
      complete: false,
      includedFiles: 0,
      omittedFiles: 15,
    })

    const age = await writeWorkspaceExportV2(join(root, "age"), {
      history: { mode: "age", maxAgeDays: 30 },
    })
    const agePaths = age.manifest.integrity.files.map((file) => file.path)
    expect(agePaths).toContain(oldMeaningful)
    expect(agePaths).toContain(recent)
    expect(
      agePaths.filter((path) => path.startsWith(oldMeaningfulV2))
    ).toHaveLength(2)
    expect(agePaths.filter((path) => path.startsWith(recentV2))).toHaveLength(2)
    expect(
      agePaths.filter((path) =>
        path.startsWith(retiredPath(oldMeaningfulRetired))
      )
    ).toHaveLength(2)
    expect(
      agePaths.filter((path) => path.startsWith(retiredPath(recentRetired)))
    ).toHaveLength(2)
    expect(age.manifest.history.includedFiles).toBe(10)

    const count = await writeWorkspaceExportV2(join(root, "count"), {
      history: { mode: "count", maxPerItem: 1 },
    })
    const countPaths = count.manifest.integrity.files.map((file) => file.path)
    expect(countPaths).toContain(oldMeaningful)
    expect(countPaths).toContain(recent)
    expect(
      countPaths.filter((path) => path.startsWith(oldMeaningfulV2))
    ).toHaveLength(2)
    expect(countPaths.filter((path) => path.startsWith(recentV2))).toHaveLength(
      2
    )
    expect(
      countPaths.filter((path) =>
        path.startsWith(retiredPath(oldMeaningfulRetired))
      )
    ).toHaveLength(2)
    expect(
      countPaths.filter((path) => path.startsWith(retiredPath(recentRetired)))
    ).toHaveLength(2)
    expect(count.manifest.history.includedFiles).toBe(10)
  }, 15_000)

  it("carries every Record's history whole under a bounded history policy", async () => {
    // Two Records of one collection: each history is its own item, so
    // keeping one per item keeps both, and neither is a file it can't place.
    const histories = ["reply-1", "reply-2"].map(
      (id) => `versions/notes/records/queue/${id}.jsonl`
    )
    for (const path of histories) {
      await mkdir(join(source, path, ".."), { recursive: true })
      await writeFile(
        join(source, path),
        `${JSON.stringify({ id: "rch_1", at: "2020-01-01T00:00:00.000Z", by: { kind: "agent", id: "a" }, kind: "added" })}\n`
      )
    }

    const result = await writeWorkspaceExportV2(join(root, "record-history"), {
      history: { mode: "count", maxPerItem: 1 },
    })

    const exported = result.manifest.integrity.files.map((file) => file.path)
    for (const path of histories) expect(exported).toContain(path)
    expect(result.manifest.history.warnings).toEqual([])
  })

  it("leaves links and special files out of a person's export, keeps hidden items, and refuses unsafe destinations", async () => {
    await symlink(
      join(source, "worktable.workspace.json"),
      join(source, "spaces", "manifest-link")
    )
    const docs = join(source, "spaces", "notes", "docs")
    expect(spawnSync("mkfifo", [join(docs, "pipe")]).status).toBe(0)
    await mkdir(join(docs, ".notes"), { recursive: true })
    await writeFile(join(docs, ".notes", "plan.md"), "# Hidden plan\n")
    await symlink(join(docs, "welcome.md"), join(docs, ".notes", "link.md"))
    // Any other export, such as an operator's, is complete or fails.
    await expect(writeWorkspaceExportV2(join(root, "unsafe"))).rejects.toThrow(
      /refuses symlink/
    )
    const exported = await writeWorkspaceExportV2(join(root, "left-out"), {
      leaveOutLinks: true,
    })
    expect(exported.manifest.leftOut).toEqual([
      { path: "spaces/manifest-link", reason: "link" },
      { path: "spaces/notes/docs/.notes/link.md", reason: "link" },
      { path: "spaces/notes/docs/pipe", reason: "special-file" },
    ])
    expect(
      exported.manifest.integrity.files
        .filter((file) => file.path.includes("/docs/.notes/"))
        .map((file) => file.path)
    ).toEqual(["spaces/notes/docs/.notes/plan.md"])
    expect(
      (await inspectWorkspaceExportV2(exported.destination)).manifest.leftOut
    ).toEqual(exported.manifest.leftOut)
    // Only an export leaves them out: replacing a workspace still refuses one.
    await expect(
      calculateLocalWorkspaceContentCheckpoints(source)
    ).rejects.toThrow(/refuses symlink/)
    await rm(join(source, "spaces", "manifest-link"))
    await rm(join(docs, "pipe"))
    await rm(join(docs, ".notes", "link.md"))

    const existing = join(root, "existing.wtb")
    await writeFile(existing, "unchanged")
    await expect(writeWorkspaceExportV2(existing)).rejects.toThrow(
      /already exists/
    )
    expect(await readFile(existing, "utf8")).toBe("unchanged")

    await chmod(existing, 0o644)
    await writeWorkspaceExportV2(existing, { force: true })
    expect((await stat(existing)).mode & 0o777).toBe(0o600)

    const nested = join(source, "must-not-be-created", "inside")
    await expect(writeWorkspaceExportV2(nested)).rejects.toThrow(
      /outside the workspace/
    )
    await expect(stat(join(source, "must-not-be-created"))).rejects.toThrow()
  })

  it("orders portable checkpoint paths by UTF-8 bytes instead of host locale", async () => {
    const docs = join(source, "spaces", "notes", "docs")
    await writeFile(join(docs, "z-last-in-many-locales.md"), "# Z\n")
    await writeFile(join(docs, "ä-first-in-many-locales.md"), "# Umlaut\n")

    const result = await writeWorkspaceExportV2(join(root, "stable-order"))
    const paths = result.manifest.integrity.files.map((file) => file.path)
    const ascii = paths.indexOf("spaces/notes/docs/z-last-in-many-locales.md")
    const umlaut = paths.indexOf("spaces/notes/docs/ä-first-in-many-locales.md")

    expect(ascii).toBeGreaterThanOrEqual(0)
    expect(umlaut).toBeGreaterThan(ascii)
    await expect(
      inspectWorkspaceExportV2(result.destination)
    ).resolves.toBeDefined()
  })

  it("rejects traversal paths from an untrusted ZIP before extraction", async () => {
    const ordinary = join(root, "ordinary.zip")
    const zip = new yazl.ZipFile()
    const writing = pipeline(zip.outputStream, createWriteStream(ordinary))
    zip.addBuffer(
      Buffer.from("must not escape"),
      "Root/workspace/aa/escape.txt"
    )
    zip.end()
    await writing

    const bytes = await readFile(ordinary)
    const safeName = Buffer.from("Root/workspace/aa/escape.txt")
    const unsafeName = Buffer.from("Root/workspace/../escape.txt")
    let replacements = 0
    for (
      let offset = bytes.indexOf(safeName);
      offset >= 0;
      offset = bytes.indexOf(safeName, offset + unsafeName.byteLength)
    ) {
      unsafeName.copy(bytes, offset)
      replacements += 1
    }
    expect(replacements).toBeGreaterThanOrEqual(2)
    const malicious = join(root, "malicious.wtb")
    await writeFile(malicious, bytes)

    await expect(inspectWorkspaceExportV2(malicious)).rejects.toThrow(
      /(?:unsafe|relative) path/
    )
  })

  it("requires reviewed history recovery, retains whole V2 generations, and rejects expanded consent", async () => {
    const unit = await addV2Generation("2026-01-01T00:00:00.000Z", "bad")
    await writeFile(join(source, unit, "trailing "), "legacy companion")
    await addVersion("2026-01-02T00:00:00.000Z", "good", true)
    let failure: WorkspaceExportPathError | undefined
    try {
      await writeWorkspaceExportV2(join(root, "strict"))
    } catch (error) {
      expect(error).toBeInstanceOf(WorkspaceExportPathError)
      failure = error as WorkspaceExportPathError
    }
    expect(failure?.diagnostics.code).toBe("NON_PORTABLE_HISTORY")
    const fingerprint = failure!.diagnostics.recoveryFingerprint!
    const result = await writeWorkspaceExportV2(join(root, "recovered"), {
      recoveryFingerprint: fingerprint,
    })
    const inspected = await inspectWorkspaceExportV2(result.destination)
    expect(
      inspected.manifest.integrity.files.some((file) =>
        file.path.startsWith(unit)
      )
    ).toBe(false)
    expect(inspected.manifest.history.includedFiles).toBe(1)
    expect(inspected.manifest.history.recovery?.omittedFiles).toBe(3)
    expect(inspected.manifest.history.meaningfulCheckpoints).toBe(1)
    await importWorkspaceExportV2(result.destination, join(root, "restored"))
    await writeFile(join(source, unit, "second bad "), "new")
    await expect(
      writeWorkspaceExportV2(join(root, "changed"), {
        recoveryFingerprint: fingerprint,
      })
    ).rejects.toBeInstanceOf(WorkspaceExportPathError)
  })

  it("holds a Worktable at its storage limit in one package, history included", () => {
    // A Worktable at its limits fits in a package with all its history:
    // everything the total limit keeps (history included, since a Worktable
    // of small files may hold nearly all of it as old versions), what a
    // person's drawing saves may add past the limit, the offline viewer, and
    // ZIP headers for every entry an archive holds. Everything it takes on
    // disk stays within what an import expands.
    const limit = storageLimitBytes()
    expect(storageTotalLimitBytes(limit)).toBeLessThanOrEqual(
      WORKSPACE_EXPORT_V2_MAX_EXPANDED_BYTES
    )
    expect(WORKSPACE_EXPORT_V2_MAX_ARCHIVE_BYTES).toBeGreaterThanOrEqual(
      storageTotalLimitBytes(limit) +
        storageGraceBytes(limit) +
        64 * 1024 ** 2 +
        WORKSPACE_EXPORT_V2_MAX_ARCHIVE_ENTRIES * 200
    )
  })
})
