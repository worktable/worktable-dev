import { writeWidget } from "./widget-store.ts"
import { writeWorkspaceManifest } from "./workspace.ts"
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { SpaceFile, WidgetFile } from "@worktable/types"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, open, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { FILE_VERSION_MAX_BYTES } from "./file-limits.ts"
import { FILE_READ_CHUNK_BYTES, OpenFileRevision } from "./file-revision.ts"
import { noteSpaceChanged } from "./workspace-read-model.ts"
import { recordSourceKinds } from "./source-kind-records.ts"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  mintDocumentId,
  updateDocumentInventory,
} from "./document-inventory.ts"
import { readDocument } from "./document-query.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { fileLinksRouter } from "./routes/file-links.ts"
import { stageUploadBody } from "./file-uploads.ts"
import { stagingDirectory } from "./staged-file.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { invalidateSearchIndex, search } from "./search-index.ts"
import { setDocArchived, writeDoc, writeSpace } from "./store.ts"
import { withWidgetWriteLock} from "./widget-store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { stringifyCanonicalYaml } from "./yaml.ts"
import sharp from "sharp"
import { withSyntheticPreview } from "./test-support/synthetic-preview.ts"
import { avifDeclaredSizes } from "./agent-image-conversion.ts"
import { derivedStore } from "./derived-store.ts"
import { smallPdf } from "./test-support/small-pdf.ts"
import {
  GETTING_STARTED_SETTING,
  GETTING_STARTED_SPACE_ID,
} from "@worktable/types"

let root = ""
let client: Client | null = null
const spaceId = "documents"

function space(): SpaceFile {
  return {
    type: "worktable.space",
    version: 1,
    id: spaceId,
    name: "Documents",
    createdAt: "2026-08-27T00:00:00.000Z",
    updatedAt: "2026-08-27T00:00:00.000Z",
    createdBy: "test",
    settings: {},
  }
}

function widget(id: string, name: string, archived = false): WidgetFile {
  return {
    version: 1,
    kind: "worktable.widget",
    id,
    name,
    createdAt: "2026-08-27T00:00:00.000Z",
    updatedAt: "2026-08-27T00:00:00.000Z",
    createdBy: "test",
    ...(archived
      ? {
          archive: {
            archivedAt: "2026-08-27T00:00:00.000Z",
            archivedBy: "test",
          },
        }
      : {}),
    metadata: {},
    runtime: { type: "html", entry: "index.html" },
    permissions: {
      network: false,
      records: {},
      state: { read: true, write: true },
    },
  }
}

async function connect(
  scopes = ["documents:read"],
  surface: "released" | "preview" = "released",
  urlOrigin?: string
): Promise<Client> {
  const server = createWorktableMcpServer({
    version: "test",
    scopes,
    surface,
    ...(urlOrigin ? { urlOrigin } : {}),
  })
  client = new Client({ name: "documents-test", version: "1" })
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ])
  return client
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-mcp-documents-"))
  setWorkspaceRootOverride(root)
  // This catalog fixture deliberately includes legacy bundles and alias shadows.
  writeWorkspaceManifest({ ...ensureWorkspaceManifest(), version: 1 })
  invalidateSearchIndex()
  await writeSpace(space())
})

afterEach(async () => {
  await client?.close()
  client = null
  setWorkspaceRootOverride(null)
  invalidateSearchIndex()
  await rm(root, { recursive: true, force: true })
})

describe("files for agents on the released surface", () => {
  it("creates, reads and replaces files through the file tools", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<
      string,
      unknown
    >
    await writeFile(
      manifestPath,
      `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`
    )
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const connected = await connect(
        ["documents:read", "documents:write"],
        "released"
      )
      const write = (request: Record<string, unknown>) =>
        connected.callTool({ name: "worktable_files_write", arguments: { request } })
      const read = (request: Record<string, unknown>) =>
        connected.callTool({ name: "worktable_files_read", arguments: { request } })
      const file = { id: "worktable.file", sourceVersion: 1 }

      const csv = await write({
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "data/feedback.csv",
        format: file,
        source: "id,score\n007,5\n008,4\n",
      })
      expect(csv.isError).not.toBe(true)
      const png = await write({
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "design/dot.png",
        format: file,
        source: Buffer.from("\x89PNG\r\n\x1a\nfake").toString("base64"),
        encoding: "base64",
      })
      expect(png.isError).not.toBe(true)

      // A text file reads as text, an image as an image the model can see.
      const text = await read({ action: "read_source", spaceId, path: "data/feedback.csv" })
      expect(text.isError).not.toBe(true)
      expect(text.structuredContent).toMatchObject({
        encoding: "utf8",
        source: "id,score\n007,5\n008,4\n",
      })
      const image = await read({ action: "read_source", spaceId, path: "design/dot.png" })
      expect(image.isError).not.toBe(true)
      expect(image.structuredContent).toMatchObject({
        encoding: "image",
        mediaType: "image/png",
      })
      expect(image.structuredContent).not.toHaveProperty("source")
      expect(
        (image.content as Array<{ type: string; mimeType?: string }>).some(
          (block) => block.type === "image" && block.mimeType === "image/png"
        )
      ).toBe(true)

      // A cached document-tool definition still receives its base64 contract.
      const legacyImage = await connected.callTool({
        name: "worktable_documents_read",
        arguments: { request: { action: "read_source", spaceId, path: "design/dot.png" } },
      })
      expect(legacyImage.isError).not.toBe(true)
      expect(legacyImage.structuredContent).toMatchObject({
        encoding: "base64",
        source: Buffer.from("\x89PNG\r\n\x1a\nfake").toString("base64"),
      })

      // A byte-order mark reads back as it is, so writing it back changes nothing.
      const marked = await write({
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "data/marked.csv",
        format: file,
        source: "\uFEFFid,score\n007,5\n",
      })
      expect(marked.isError).not.toBe(true)
      expect(
        (
          (await read({ action: "read_source", spaceId, path: "data/marked.csv" }))
            .structuredContent as { source: string }
        ).source
      ).toBe("\uFEFFid,score\n007,5\n")

      // Guidance names the tools this surface offers.
      const spec = JSON.stringify(
        (
          await connected.callTool({
            name: "worktable_guidance",
            arguments: { request: { action: "format_spec" } },
          })
        ).structuredContent
      )
      expect(spec).not.toContain("worktable_documents_read")
      expect(spec).not.toContain("worktable_documents_write")
      const descriptions = JSON.stringify(
        (await connected.listTools()).tools.map((tool) => tool.description)
      )
      expect(descriptions).not.toContain("worktable_documents_read")
      expect(descriptions).not.toContain("worktable_documents_write")
      // So do the workspace's orientation and the HTML authoring guide.
      const everything = await connect(["*"], "released")
      const instructions = JSON.stringify([
        (
          await everything.callTool({
            name: "worktable_discover",
            arguments: { request: { action: "state" } },
          })
        ).structuredContent,
        (
          await everything.callTool({
            name: "worktable_html_read",
            arguments: { request: { action: "guide" } },
          })
        ).structuredContent,
      ])
      expect(instructions).toContain("worktable_files_read")
      expect(instructions).not.toContain("worktable_documents_read")

      // Overwriting a CSV says what changed, row by row.
      const replaced = await write({
        action: "replace",
        spaceId,
        path: "data/feedback.csv",
        source: "id,score\n007,5\n009,3\n",
        expectedRevision: (text.structuredContent as { sourceRevision: string })
          .sourceRevision,
      })
      expect(replaced.isError).not.toBe(true)
      expect(replaced.structuredContent).toMatchObject({
        changes: {
          header: "unchanged",
          rowsBefore: 2,
          rowsAfter: 2,
          rowsKept: 1,
          rowsAdded: 1,
          rowsRemoved: 1,
        },
      })

      // A credential that can't read the file isn't told what was in it.
      const writeOnly = await connect(["documents:write"], "released")
      const blind = await writeOnly.callTool({
        name: "worktable_files_write",
        arguments: {
          request: {
            action: "replace",
            spaceId,
            path: "data/feedback.csv",
            source: "id,score\n010,1\n",
            expectedRevision: (replaced.structuredContent as { sourceRevision: string })
              .sourceRevision,
          },
        },
      })
      expect(blind.isError).not.toBe(true)
      expect(blind.structuredContent).not.toHaveProperty("changes")

      // Bytes that aren't UTF-8 get no summary rather than a wrong one.
      const latin1 = await write({
        action: "replace",
        spaceId,
        path: "data/feedback.csv",
        source: Buffer.from("id,score\ncaf\xE9,5\n", "latin1").toString("base64"),
        encoding: "base64",
        expectedRevision: (blind.structuredContent as { sourceRevision: string })
          .sourceRevision,
      })
      expect(latin1.isError).not.toBe(true)
      expect(latin1.structuredContent).not.toHaveProperty("changes")

      // A file is read once the Space's lock is released, at one revision:
      // another writer goes ahead while the read waits, and a file that
      // changes partway is read again from the start, never mixed.
      const before = "a".repeat(FILE_READ_CHUNK_BYTES * 2 + 10)
      const after = "b".repeat(before.length)
      expect(
        (
          await write({
            action: "create",
            lifetime: "durable",
            spaceId,
            path: "data/large.txt",
            format: file,
            source: before,
          })
        ).isError
      ).not.toBe(true)
      const readChunk = OpenFileRevision.prototype.read
      let chunks = 0
      let reachedSecondChunk!: () => void
      let resume!: () => void
      const atSecondChunk = new Promise<void>((done) => (reachedSecondChunk = done))
      const resumed = new Promise<void>((done) => (resume = done))
      const paused = spyOn(OpenFileRevision.prototype, "read").mockImplementation(
        async function (this: OpenFileRevision, position: number, length: number) {
          chunks += 1
          if (chunks === 2) {
            reachedSecondChunk()
            await resumed
          }
          return readChunk.call(this, position, length)
        }
      )
      try {
        const reading = read({ action: "read_source", spaceId, path: "data/large.txt" })
        await atSecondChunk
        const other = await Promise.race([
          write({
            action: "create",
            lifetime: "durable",
            spaceId,
            path: "data/other.txt",
            format: file,
            source: "other",
          }),
          Bun.sleep(10_000).then(() => "the write waited for the read" as const),
        ])
        expect(other).not.toBe("the write waited for the read")
        await writeFile(join(root, "spaces", spaceId, "docs", "data", "large.txt"), after)
        resume()
        const result = await reading
        expect(result.isError).not.toBe(true)
        const whole = result.structuredContent as { source: string; sourceRevision: string }
        expect(whole.source).toBe(after)
        // What was read is the revision a replace names.
        const replacedLarge = await write({
          action: "replace",
          spaceId,
          path: "data/large.txt",
          source: "c",
          expectedRevision: whole.sourceRevision,
        })
        expect(replacedLarge.isError).not.toBe(true)
      } finally {
        paused.mockRestore()
      }
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })
})

describe("files for agents", () => {
  it("reads code the type table doesn't list and a Dockerfile as text, and an AVIF as an image", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const docs = join(root, "spaces", spaceId, "docs")
      await mkdir(join(docs, "app"), { recursive: true })
      await writeFile(join(docs, "app", "main.py"), "print('hello')\n")
      await writeFile(join(docs, "app", "Dockerfile"), "FROM scratch\n")
      const avif = await sharp({
        create: { width: 3, height: 2, channels: 3, background: { r: 200, g: 40, b: 40 } },
      })
        .avif()
        .toBuffer()
      await writeFile(join(docs, "app", "shot.avif"), avif)
      // A few hundred bytes that declare a picture past the limits.
      const wide = await sharp({
        create: { width: 9000, height: 10, channels: 3, background: { r: 0, g: 0, b: 0 } },
      })
        .avif()
        .toBuffer()
      await writeFile(join(docs, "app", "wide.avif"), wide)
      noteSpaceChanged(spaceId)
      const readWith = async (path: string) => {
        const connected = await connect(["documents:read"])
        const result = await connected.callTool({
          name: "worktable_files_read",
          arguments: { request: { action: "read_source", spaceId, path } },
        })
        await connected.close()
        expect(result.isError).not.toBe(true)
        return result
      }

      expect((await readWith("app/main.py")).structuredContent).toMatchObject({
        encoding: "utf8",
        source: "print('hello')\n",
      })
      expect((await readWith("app/Dockerfile")).structuredContent).toMatchObject({
        encoding: "utf8",
        source: "FROM scratch\n",
      })
      // An AVIF comes as a PNG of the same picture, converted in the
      // sandboxed preview browser.
      const image = await withSyntheticPreview(() => readWith("app/shot.avif"))
      expect(image.structuredContent).toMatchObject({ encoding: "image", mediaType: "image/png" })
      const block = (image.content as Array<{ type: string; mimeType?: string; data?: string }>).find(
        (item) => item.type === "image"
      )
      expect(block?.mimeType).toBe("image/png")
      expect(
        await sharp(Buffer.from(block!.data!, "base64")).metadata()
      ).toMatchObject({ format: "png", width: 3, height: 2 })
      // One whose declared size is past the limits is never decoded: its
      // size is read from its box headers, and it comes as its bytes.
      expect(avifDeclaredSizes(new Uint8Array(wide))).toEqual([{ width: 9000, height: 10 }])
      expect(
        (await withSyntheticPreview(() => readWith("app/wide.avif"))).structuredContent
      ).toMatchObject({ encoding: "base64" })
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  }, 60_000)
})

describe("file contents for agents", () => {
  it("reads a text file of any size a page of lines at a time, on the preview surface", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const docs = join(root, "spaces", spaceId, "docs")
      // Past the 1 MiB a text file could come as before.
      const lines = Array.from({ length: 40_000 }, (_, index) => `line ${index + 1} ${"x".repeat(60)}\n`)
      await writeFile(join(docs, "server.log"), lines.join(""))
      noteSpaceChanged(spaceId)
      const read = async (surface: "released" | "preview", args: Record<string, unknown>) => {
        const connected = await connect(["documents:read"], surface)
        const result = await connected.callTool({
          name: "worktable_files_read",
          arguments: { spaceId, path: "server.log", source: true, ...args },
        })
        await connected.close()
        return result
      }

      const first = (await read("preview", {})).structuredContent as {
        encoding: string
        contents: { state: string; text: string; startLine: number; endLine: number; totalLines: number; nextOffset: number }
      }
      expect(first.encoding).toBe("contents")
      expect(first.contents).toMatchObject({ state: "ready", startLine: 1, totalLines: 40_000 })
      expect(first.contents.text.startsWith("line 1 x")).toBe(true)
      // The page stops at its byte limit, on a whole line.
      expect(first.contents.text).toBe(lines.slice(0, first.contents.endLine).join(""))

      const last = (await read("preview", { offset: 39_999, limit: 5 })).structuredContent as {
        contents: Record<string, unknown>
      }
      expect(last.contents).toMatchObject({
        text: lines.slice(39_998).join(""),
        startLine: 39_999,
        endLine: 40_000,
        totalLines: 40_000,
      })
      expect(last.contents["nextOffset"]).toBeUndefined()

      // Paging needs source, while limit still pages a listing; the
      // released surface reads as before.
      expect((await read("preview", { source: undefined, offset: 2 })).isError).toBe(true)
      const listing = await connect(["documents:read"], "preview")
      const listed = await listing.callTool({ name: "worktable_files_read", arguments: { spaceId, limit: 1 } })
      await listing.close()
      expect(listed.isError).not.toBe(true)
      expect((listed.structuredContent as { documents: unknown[] }).documents).toHaveLength(1)
      const released = (await read("released", {})).structuredContent as Record<string, unknown>
      expect(released["encoding"]).toBe("base64")
      expect(released["contents"]).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  }, 60_000)
})

describe("exact search in files", () => {
  it("finds a line in a large log by exact text or regex, on the preview surface", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const docs = join(root, "spaces", spaceId, "docs")
      // One ERROR line in a log of 45,000: the case paging can't solve.
      const lines = Array.from({ length: 45_000 }, (_, index) =>
        index === 31_416
          ? "2026-11-20T10:00:00Z ERROR disk full on /var/data\n"
          : `2026-11-20T10:00:00Z INFO request ${index + 1} ok\n`
      )
      await writeFile(join(docs, "server.log"), lines.join(""))
      // Text that isn't UTF-8, and a file past what one search reads.
      await writeFile(join(docs, "latin1.txt"), Buffer.from([0x45, 0x52, 0x52, 0x4f, 0x52, 0xe9, 0x0a]))
      await writeFile(join(docs, "huge.log"), "ERROR\n".repeat((9 * 1024 * 1024) / 6))
      // A byte-order mark stays part of the first line, as a read gives it.
      await writeFile(join(docs, "marked.txt"), "\uFEFFfirst ERROR line\n")
      // An archived log is left out unless archived work is asked for.
      await writeFile(join(docs, "old.log"), "2026-01-01 ERROR disk full on /old\n")
      noteSpaceChanged(spaceId)
      const archiver = await connect(["documents:read", "documents:write"], "preview")
      const archivedLog = await archiver.callTool({
        name: "worktable_files_update",
        arguments: { spaceId, path: "old.log", archived: true },
      })
      await archiver.close()
      expect(archivedLog.isError).not.toBe(true)
      const search = async (surface: "released" | "preview", args: Record<string, unknown>) => {
        const connected = await connect(["documents:read", "docs:read"], surface)
        const result = await connected.callTool({ name: "worktable_search", arguments: { spaceId, ...args } })
        await connected.close()
        return result.structuredContent as {
          matches: Array<{ docPath: string; line: number; text: string; type?: string; revision: string }>
          skipped: Array<{ docPath: string; reason: string }>
        }
      }

      const found = await search("preview", { query: "ERROR disk full", exact: true })
      expect(found.matches).toEqual([
        expect.objectContaining({
          docPath: "server.log",
          type: "file",
          line: 31_417,
          text: "2026-11-20T10:00:00Z ERROR disk full on /var/data",
        }),
      ])
      // The line number is the one a page of the file's contents starts at.
      const reader = await connect(["documents:read"], "preview")
      const page = (
        await reader.callTool({
          name: "worktable_files_read",
          arguments: { spaceId, path: "server.log", source: true, offset: 31_417, limit: 1 },
        })
      ).structuredContent as { contents: { text: string }; revision?: string }
      await reader.close()
      expect(page.contents.text).toBe("2026-11-20T10:00:00Z ERROR disk full on /var/data\n")

      const withArchived = await search("preview", { query: "ERROR disk full", exact: true, includeArchived: true })
      expect(withArchived.matches.map((match) => match.docPath).sort()).toEqual(["old.log", "server.log"])
      const marked = await search("preview", { query: "^\uFEFFfirst ERROR", regex: true })
      expect(marked.matches).toEqual([
        expect.objectContaining({ docPath: "marked.txt", line: 1, text: "\uFEFFfirst ERROR line" }),
      ])

      const byRegex = await search("preview", { query: "ERROR \\w+ full", regex: true })
      expect(byRegex.matches.map((match) => [match.docPath, match.line])).toEqual([["server.log", 31_417]])
      expect(byRegex.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ docPath: "huge.log", reason: "too-large" }),
          expect.objectContaining({ docPath: "latin1.txt", reason: "not-text" }),
        ])
      )

      // The released surface searches Docs as before.
      const released = await search("released", { query: "ERROR disk full", exact: true })
      expect(released.matches).toEqual([])
      expect(released.skipped).toEqual([])
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  }, 60_000)
})

describe("PDF contents for agents", () => {
  it("reads a PDF's pages as contents, parsed once, and says when one is password protected", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const docs = join(root, "spaces", spaceId, "docs")
      await writeFile(
        join(docs, "report.pdf"),
        smallPdf([{ text: "Quarterly report\nRevenue grew 12%" }, { text: "Appendix (a)" }])
      )
      await writeFile(join(docs, "locked.pdf"), smallPdf([{ text: "Secret" }], { encrypted: true }))
      noteSpaceChanged(spaceId)
      const read = async (surface: "released" | "preview", path: string, args: Record<string, unknown> = {}) => {
        const connected = await connect(["documents:read"], surface)
        const result = await connected.callTool({
          name: "worktable_files_read",
          arguments: { spaceId, path, source: true, ...args },
        })
        await connected.close()
        expect(result.isError).not.toBe(true)
        return result.structuredContent as Record<string, unknown> & {
          contents: {
            state: string
            text: string
            totalLines: number
            missing: { why: string }[]
            outline: { label: string; line: number }[]
            facts: Record<string, unknown>
          }
        }
      }

      const first = await read("preview", "report.pdf")
      expect(first.encoding).toBe("contents")
      expect(first.contents).toMatchObject({ state: "ready", facts: { pages: 2 } })
      expect(first.contents.outline.map((entry) => entry.label)).toEqual(["Page 1", "Page 2"])
      expect(first.contents.text).toStartWith("<!-- Page 1 -->\n")
      expect(first.contents.text).toContain("Revenue grew 12%")
      // A page reads from its mark in the outline, from what was kept.
      const second = await read("preview", "report.pdf", { offset: first.contents.outline[1]!.line })
      expect(second.contents.text).toStartWith("<!-- Page 2 -->\n")
      expect(second.contents.text).toContain("Appendix (a)")
      expect(derivedStore().listing(spaceId).filter((row) => row.kind === "contents")).toHaveLength(1)

      const locked = await read("preview", "locked.pdf")
      expect(locked.contents.state).toBe("encrypted")
      expect(locked.contents.missing[0]!.why).toContain("password protected")

      // The released surface reads a PDF as before.
      const released = await read("released", "report.pdf")
      expect(released.encoding).toBe("base64")
      expect(released["contents"]).toBeUndefined()
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  }, 60_000)
})

describe("file links for agents", () => {
  it("asks for the revision a replace is based on, on the preview surface too", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const connected = await connect(
        ["documents:read", "documents:write"],
        "preview",
        "http://127.0.0.1:7480"
      )
      const listed = (await connected.listTools()).tools.find(
        (tool) => tool.name === "worktable_files_write"
      )
      const ifExists = (listed?.inputSchema.properties as Record<string, { description?: string }>)[
        "ifExists"
      ]
      expect(ifExists?.description).toContain("needs expectedRevision")
      const write = (args: Record<string, unknown>) =>
        connected.callTool({ name: "worktable_files_write", arguments: { spaceId, path: "design/shot.png", ...args } })
      const unnamed = await write({ ifExists: "replace" })
      expect(unnamed.isError).toBe(true)
      expect(JSON.stringify(unnamed.content)).toContain("worktable_files_read")
      const named = await write({ ifExists: "replace", expectedRevision: "rev_read" })
      expect(named.structuredContent).toHaveProperty("uploadUrl")
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })

  it("sends a file to a one-time upload link and reads it back from a download link", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      // The tools run in this Worktable's HTTP server, reached directly.
      const connected = await connect(
        ["documents:read", "documents:write"],
        "released",
        "http://127.0.0.1:7480"
      )
      const write = (request: Record<string, unknown>) =>
        connected.callTool({ name: "worktable_files_write", arguments: { request } })
      const read = (request: Record<string, unknown>) =>
        connected.callTool({ name: "worktable_files_read", arguments: { request } })
      const token = (url: string) => url.split("/api/file-links/")[1] ?? ""
      const send = (url: string, body: Uint8Array) =>
        fileLinksRouter.request(`/${token(url)}`, { method: "PUT", body: Buffer.from(body) })

      const shot = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])
      const upload = await write({ action: "upload", spaceId, path: "design/shot.png" })
      expect(upload.isError).not.toBe(true)
      const { uploadUrl, command } = upload.structuredContent as { uploadUrl: string; command: string }
      expect(command).toContain(`curl --fail-with-body -T`)
      const sent = await send(uploadUrl, shot)
      expect(sent.status).toBe(201)
      expect(await sent.json()).toMatchObject({ path: "design/shot.png", byteLength: shot.byteLength })
      // A link works once.
      expect((await send(uploadUrl, shot)).status).toBe(410)

      // Every read of a file links to its bytes.
      const image = await read({ action: "read_source", spaceId, path: "design/shot.png" })
      const { downloadUrl } = image.structuredContent as { downloadUrl: string }
      const fetched = await fileLinksRouter.request(`/${token(downloadUrl)}`)
      expect(fetched.status).toBe(200)
      expect(new Uint8Array(await fetched.arrayBuffer())).toEqual(shot)
      // A link to replace a file names the revision read; without one, no
      // link is made.
      const unnamed = await write({ action: "upload", spaceId, path: "design/shot.png", ifExists: "replace" })
      expect(unnamed.isError).toBe(true)
      expect(JSON.stringify(unnamed.content)).toContain("REVISION_REQUIRED")
      const { sourceRevision } = image.structuredContent as { sourceRevision: string }
      const replace = () =>
        write({ action: "upload", spaceId, path: "design/shot.png", ifExists: "replace", expectedRevision: sourceRevision })
      const [replaced, stale] = [await replace(), await replace()]
      const saved = await send((replaced.structuredContent as { uploadUrl: string }).uploadUrl, shot.slice(0, 9))
      expect(saved.status).toBe(200)
      // The link gives the bytes that read saw, or none once they change.
      expect((await fileLinksRouter.request(`/${token(downloadUrl)}`)).status).toBe(409)
      // A link based on a revision the file is no longer at is refused, and
      // the newer version stays.
      const refused = await send((stale.structuredContent as { uploadUrl: string }).uploadUrl, shot)
      expect(refused.status).toBe(409)
      expect(await refused.json()).toMatchObject({
        code: "REVISION_CHANGED",
        revision: ((await saved.json()) as { sourceRevision: string }).sourceRevision,
      })
      const now = await read({ action: "read_source", spaceId, path: "design/shot.png" })
      expect(now.structuredContent).toMatchObject({ byteLength: 9 })

      // A taken name is refused, numbered, or replaced, as asked.
      const again = await write({ action: "upload", spaceId, path: "design/shot.png" })
      expect(
        (await send((again.structuredContent as { uploadUrl: string }).uploadUrl, shot)).status
      ).toBe(409)
      const both = await write({ action: "upload", spaceId, path: "design/shot.png", ifExists: "keep_both" })
      expect(
        await (await send((both.structuredContent as { uploadUrl: string }).uploadUrl, shot)).json()
      ).toMatchObject({ path: "design/shot-2.png" })

      // A binary file past 1 MiB comes by link alone, not as base64.
      const big = await write({ action: "upload", spaceId, path: "data/archive.bin" })
      await send((big.structuredContent as { uploadUrl: string }).uploadUrl, new Uint8Array(1_500_000))
      const bigRead = await read({ action: "read_source", spaceId, path: "data/archive.bin" })
      expect(bigRead.structuredContent).toMatchObject({ encoding: "download", byteLength: 1_500_000 })
      expect(bigRead.structuredContent).not.toHaveProperty("source")
      // It names the revision a replace is based on, and its link gives the
      // bytes it described.
      const bigLink = bigRead.structuredContent as { downloadUrl: string; sourceRevision: string }
      expect(
        (await (await fileLinksRouter.request(`/${token(bigLink.downloadUrl)}`)).arrayBuffer())
          .byteLength
      ).toBe(1_500_000)
      const bigAgain = await write({
        action: "upload",
        spaceId,
        path: "data/archive.bin",
        ifExists: "replace",
        expectedRevision: bigLink.sourceRevision,
      })
      expect(
        (await send((bigAgain.structuredContent as { uploadUrl: string }).uploadUrl, new Uint8Array(8))).status
      ).toBe(200)

      // A file written on disk past what a version holds is described by its
      // size and linked, never read into the result, and says why it has no
      // history.
      const hugePath = join(root, "spaces", spaceId, "docs", "data", "huge.bin")
      const hugeSize = FILE_VERSION_MAX_BYTES + 5
      await writeFile(hugePath, "")
      await truncate(hugePath, hugeSize)
      const marker = await open(hugePath, "r+")
      await marker.write(new Uint8Array([1, 2, 3, 4, 5]), 0, 5, FILE_VERSION_MAX_BYTES)
      await marker.close()
      noteSpaceChanged(spaceId)
      const noHistory = {
        reason: "too-large",
        maxBytes: FILE_VERSION_MAX_BYTES,
        message: "No history while this file is larger than 64 MiB.",
      }
      const hugeRead = await read({ action: "read_source", spaceId, path: "data/huge.bin" })
      expect(hugeRead.isError).not.toBe(true)
      expect(hugeRead.structuredContent).toMatchObject({
        path: "data/huge.bin",
        encoding: "download",
        byteLength: hugeSize,
        noHistory,
      })
      expect(hugeRead.structuredContent).not.toHaveProperty("source")
      const hugeLink = (hugeRead.structuredContent as { downloadUrl: string }).downloadUrl
      const hugeBytes = await fileLinksRouter.request(`/${token(hugeLink)}`)
      expect(hugeBytes.status).toBe(200)
      const sha256 = (bytes: ArrayBuffer | Uint8Array) =>
        createHash("sha256").update(new Uint8Array(bytes)).digest("hex")
      expect(sha256(await hugeBytes.arrayBuffer())).toBe(sha256(await readFile(hugePath)))
      expect(
        (await read({ action: "read", spaceId, path: "data/huge.bin" })).structuredContent
      ).toMatchObject({ byteLength: hugeSize, noHistory })

      // A body is counted as it arrives, so one without Content-Length can't
      // run past the limit, and nothing of it is kept.
      const chunked = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < 3; i++) controller.enqueue(new Uint8Array(4))
          controller.close()
        },
      })
      expect(
        await stageUploadBody(new Request("http://x", { method: "PUT", body: chunked }), 10)
      ).toBeNull()
      expect(await readdir(stagingDirectory())).toEqual([])

      // Replaced content ends every link made before it.
      const before = await read({ action: "read_source", spaceId, path: "design/shot.png" })
      notifyWorkspaceChange({ type: "workspaceReset" })
      expect(
        (await fileLinksRouter.request(`/${token((before.structuredContent as { downloadUrl: string }).downloadUrl)}`))
          .status
      ).toBe(410)

      // Docs aren't uploaded, and an unknown token reads as an expired link.
      expect((await write({ action: "upload", spaceId, path: "notes/plan.md" })).isError).toBe(true)
      expect((await fileLinksRouter.request(`/${"x".repeat(43)}`)).status).toBe(410)

      // Through Worktable Link, links are made at the device's own file-link
      // address, which the gateway relays in pieces.
      const linked = createWorktableMcpServer({
        version: "test",
        scopes: ["documents:read", "documents:write"],
        surface: "released",
        urlOrigin: `https://cloud.example/api/mcp/d/${"a".repeat(32)}`,
      })
      const linkedClient = new Client({ name: "linked-test", version: "1" })
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
      await Promise.all([linked.connect(serverTransport), linkedClient.connect(clientTransport)])
      const linkedUpload = await linkedClient.callTool({
        name: "worktable_files_write",
        arguments: { request: { action: "upload", spaceId, path: "design/other.png" } },
      })
      expect(
        (linkedUpload.structuredContent as { uploadUrl: string }).uploadUrl.startsWith(
          `https://cloud.example/d/${"a".repeat(32)}/api/file-links/`
        )
      ).toBe(true)
      const linkedRead = await linkedClient.callTool({
        name: "worktable_files_read",
        arguments: { request: { action: "read_source", spaceId, path: "design/shot.png" } },
      })
      expect(linkedRead.structuredContent).toHaveProperty("downloadUrl")
      await linkedClient.close()

      // On Cloud, links are made on the address the gateway forwards them
      // from, and none without it.
      process.env["WORKTABLE_HOSTED"] = "1"
      try {
        const cloud = async (fileLinkBase?: string) => {
          const hosted = createWorktableMcpServer({
            version: "test",
            scopes: ["documents:read", "documents:write"],
            surface: "released",
            urlOrigin: "https://app.example/api/mcp",
            fileLinkBase,
          })
          const client = new Client({ name: "cloud-test", version: "1" })
          const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
          await Promise.all([hosted.connect(serverSide), client.connect(clientSide)])
          const result = await client.callTool({
            name: "worktable_files_write",
            arguments: { request: { action: "upload", spaceId, path: "design/cloud.png" } },
          })
          await client.close()
          return result
        }
        const forwarded = await cloud("https://app.example/w/ws_123")
        const { uploadUrl: cloudUrl } = forwarded.structuredContent as { uploadUrl: string }
        expect(cloudUrl.startsWith("https://app.example/w/ws_123/api/file-links/")).toBe(true)
        expect((await send(cloudUrl, shot)).status).toBe(201)
        expect((await cloud()).isError).toBe(true)
      } finally {
        delete process.env["WORKTABLE_HOSTED"]
      }

      // Nor from tools running in an agent's own process over stdio, which
      // keeps no links a server could redeem: large files still come inline.
      const stdio = await connect(["documents:read", "documents:write"], "released")
      const local = await stdio.callTool({
        name: "worktable_files_read",
        arguments: { request: { action: "read_source", spaceId, path: "data/archive.bin" } },
      })
      expect(local.structuredContent).toMatchObject({ encoding: "base64" })
      expect(local.structuredContent).not.toHaveProperty("downloadUrl")
      // A file past what a version holds says where to read it instead.
      const localHuge = await stdio.callTool({
        name: "worktable_files_read",
        arguments: { request: { action: "read_source", spaceId, path: "data/huge.bin" } },
      })
      expect(localHuge.isError).toBe(true)
      expect(JSON.stringify(localHuge.content)).toContain("larger than 64 MiB")
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })

  it("saves a file attached in ChatGPT, fetching it only from ChatGPT's file hosts", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    const csv = new TextEncoder().encode("name,stage\nAcme,won\n")
    const fetched: string[] = []
    const realFetch = globalThis.fetch
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async (
      input: string | URL | Request,
      init?: RequestInit
    ) => {
      const url = String(input instanceof Request ? input.url : input)
      if (!url.includes("oaiusercontent.com")) return realFetch(input, init)
      fetched.push(url)
      return url.includes("expired")
        ? new Response("gone", { status: 403 })
        : new Response(csv)
    }) as typeof fetch)
    try {
      // ChatGPT reads which inputs are files from the tool's _meta.
      const connected = await connect(["documents:read", "documents:write"], "released")
      const { tools } = await connected.listTools()
      const filesWrite = tools.find((tool) => tool.name === "worktable_files_write")
      expect(filesWrite?._meta?.["openai/fileParams"]).toEqual(["file"])
      expect(
        Object.keys(
          (filesWrite?.inputSchema.properties?.["file"] as { properties: object }).properties
        ).sort()
      ).toEqual(["download_url", "file_id", "file_name", "mime_type"])

      const upload = (file: Record<string, unknown>, path = "imports/leads.csv") =>
        connected.callTool({
          name: "worktable_files_write",
          arguments: { request: { action: "upload", spaceId, path }, file },
        })
      // Saved straight away, with no link to send it to, over any connection.
      const saved = await upload({
        download_url: "https://sdmntprwestus.oaiusercontent.com/files/abc?sig=1",
        file_id: "file-abc",
        file_name: "leads.csv",
      })
      expect(saved.isError).not.toBe(true)
      expect(saved.structuredContent).toMatchObject({
        ok: true,
        path: "imports/leads.csv",
        byteLength: csv.byteLength,
      })
      const read = await connected.callTool({
        name: "worktable_files_read",
        arguments: { request: { action: "read_source", spaceId, path: "imports/leads.csv" } },
      })
      expect(read.structuredContent).toMatchObject({ source: "name,stage\nAcme,won\n" })

      // Any other address is refused without being fetched: the link comes
      // from the caller.
      for (const download_url of [
        "http://127.0.0.1:7480/api/spaces",
        "https://files.oaiusercontent.com.example.com/x",
        "http://files.oaiusercontent.com/x",
        "https://user@files.oaiusercontent.com/x",
      ]) {
        const refused = await upload({ download_url, file_id: "file-x" }, "imports/other.csv")
        expect(refused.isError).toBe(true)
        expect(JSON.stringify(refused.content)).toContain("ChatGPT file link")
      }
      expect(fetched).toHaveLength(1)

      // An expired link says to attach the file again, and saves nothing.
      const expired = await upload(
        { download_url: "https://files.oaiusercontent.com/expired", file_id: "file-y" },
        "imports/late.csv"
      )
      expect(expired.isError).toBe(true)
      expect(JSON.stringify(expired.content)).toContain("Attach the file again")

      // file goes only with upload, and the released surface has no such input.
      const misplaced = await connected.callTool({
        name: "worktable_files_write",
        arguments: {
          request: { action: "archive", spaceId, path: "imports/leads.csv" },
          file: { download_url: "https://files.oaiusercontent.com/x", file_id: "file-z" },
        },
      })
      expect(misplaced.isError).toBe(true)
      const released = await connect(["documents:read", "documents:write"])
      const releasedTools = (await released.listTools()).tools
      const documentsWrite = releasedTools.find((tool) => tool.name === "worktable_documents_write")
      expect(documentsWrite?._meta?.["openai/fileParams"]).toBeUndefined()
      expect(documentsWrite?.inputSchema.properties).not.toHaveProperty("file")
    } finally {
      fetchSpy.mockRestore()
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })
})

describe("importing a file into Records", () => {
  it("proposes fields, imports chosen columns once, and writes nothing when a row is wrong", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    const previous = process.env["WORKTABLE_FILES"]
    process.env["WORKTABLE_FILES"] = "1"
    try {
      const connected = await connect(
        ["documents:read", "documents:write", "records:read", "records:write"],
        "released"
      )
      const write = (name: string, request: Record<string, unknown>) =>
        connected.callTool({ name, arguments: { request } })
      const file = { id: "worktable.file", sourceVersion: 1 }
      expect(
        (
          await write("worktable_files_write", {
            action: "create",
            lifetime: "durable",
            spaceId,
            path: "research/feedback.csv",
            format: file,
            source: "id,code,score,note\nfb-1,007,5,Loved it\nfb-2,012,3,\n",
          })
        ).isError
      ).not.toBe(true)

      const proposal = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "feedback",
        path: "research/feedback.csv",
        dryRun: true,
      })
      expect(proposal.isError).not.toBe(true)
      expect(proposal.structuredContent).toMatchObject({
        proposal: {
          rowCount: 2,
          idColumn: "id",
          idColumns: ["id", "code", "score"],
          // The text column with the most different values names a record.
          titleColumn: "code",
          columns: [
            // Records use id for themselves, so the field takes another key.
            { column: "id", field: "id_2", type: "text" },
            // A leading zero would be lost as a number.
            { column: "code", field: "code", type: "text" },
            { column: "score", field: "score", type: "number" },
            { column: "note", field: "note", type: "text" },
          ],
        },
      })

      const columns = [
        { column: "code", field: "code", type: "text" },
        { column: "score", field: "score", type: "number" },
      ]
      const imported = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "feedback",
        path: "research/feedback.csv",
        columns,
        idColumn: "id",
      })
      expect(imported.isError).not.toBe(true)
      expect(imported.structuredContent).toMatchObject({
        counts: { rows: 2, created: 2, skipped: 0, failed: 0 },
        columnsLeftOut: ["note"],
      })
      // Both name the one revision of the file they read, as a read does.
      const csvRead = await connected.callTool({
        name: "worktable_files_read",
        arguments: { request: { action: "read_source", spaceId, path: "research/feedback.csv" } },
      })
      const csvRevision = (csvRead.structuredContent as { sourceRevision: string }).sourceRevision
      expect(
        (proposal.structuredContent as { proposal: { sourceRevision: string } }).proposal
          .sourceRevision
      ).toBe(csvRevision)
      expect((imported.structuredContent as { sourceRevision: string }).sourceRevision).toBe(
        csvRevision
      )
      const again = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "feedback",
        path: "research/feedback.csv",
        columns,
        idColumn: "id",
      })
      expect(again.structuredContent).toMatchObject({
        counts: { created: 0, skipped: 2 },
      })

      // A value that can't be a number stops the whole import.
      await write("worktable_files_write", {
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "research/bad.csv",
        format: file,
        source: "id,score,extra\nfb-3,4,x\nfb-4,high,y\n",
      })
      const refused = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "feedback",
        path: "research/bad.csv",
        columns: [
          { column: "score", field: "score", type: "number" },
          { column: "extra", field: "extra", type: "text" },
        ],
        idColumn: "id",
      })
      expect(refused.isError).toBe(true)
      expect(JSON.stringify(refused.content)).toContain("Nothing was imported")
      const schema = await readFile(
        join(root, "spaces", spaceId, "records", "feedback", "schema.yaml"),
        "utf8"
      )
      expect(schema).not.toContain("extra")
      // A new collection's records are named by the proposed column.
      expect(schema).toContain(`titleField: "code"`)

      // Names that make one key get distinct fields; a number too long to
      // hold exactly stays text; two columns can't fill one field; and a
      // row without its id is refused, so a second import can't duplicate it.
      await write("worktable_files_write", {
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "research/people.csv",
        format: file,
        source: "id,First Name,first_name,account\np-1,Ada,ada,9007199254740993\n,Bo,bo,1\n",
      })
      const people = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "people",
        path: "research/people.csv",
        dryRun: true,
      })
      expect(people.structuredContent).toMatchObject({
        proposal: {
          columns: [
            { column: "id", field: "id_2" },
            { column: "First Name", field: "first_name" },
            { column: "first_name", field: "first_name_2" },
            { column: "account", type: "text" },
          ],
        },
      })
      const clash = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "people",
        path: "research/people.csv",
        columns: [
          { column: "First Name", field: "name", type: "text" },
          { column: "first_name", field: "name", type: "text" },
        ],
      })
      expect(JSON.stringify(clash.content)).toContain("both fill the field name")
      const noId = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "people",
        path: "research/people.csv",
        columns: [{ column: "First Name", field: "name", type: "text" }],
        idColumn: "id",
      })
      expect(JSON.stringify(noId.content)).toContain("row 2: no id in id")
      const reserved = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "people",
        path: "research/people.csv",
        columns: [{ column: "account", field: "kind", type: "text" }],
      })
      expect(reserved.isError).toBe(true)
      expect(JSON.stringify(reserved.content)).toContain('Field key \\"kind\\" is a name records use for themselves.')

      // A blank line is no row; a row longer than its header, an empty
      // column choice and a file past the row limit are refused.
      await write("worktable_files_write", {
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "research/ragged.csv",
        format: file,
        source: "a,b\n1,2\n\n,\n3\n",
      })
      const ragged = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "ragged",
        path: "research/ragged.csv",
        dryRun: true,
      })
      expect(ragged.structuredContent).toMatchObject({ proposal: { rowCount: 2 } })
      expect(
        (
          await write("worktable_records_write", {
            action: "import",
            spaceId,
            collectionId: "ragged",
            path: "research/ragged.csv",
            columns: [],
          })
        ).isError
      ).toBe(true)
      await write("worktable_files_write", {
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "research/wide.csv",
        format: file,
        source: "a,b\n1,2,3\n",
      })
      const wide = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "wide",
        path: "research/wide.csv",
        dryRun: true,
      })
      expect(JSON.stringify(wide.content)).toContain("Row 1 has 3 values for 2 columns")
      await write("worktable_files_write", {
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "research/long.csv",
        format: file,
        source: `n\n${"1\n".repeat(5001)}`,
      })
      const long = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "long",
        path: "research/long.csv",
        dryRun: true,
      })
      expect(JSON.stringify(long.content)).toContain("import up to 5,000 at a time")

      // A repeated column name is refused; a JSONL number keeps every digit.
      await write("worktable_files_write", {
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "research/twice.csv",
        format: file,
        source: "name,name\nAlice,Bob\n",
      })
      const twice = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "twice",
        path: "research/twice.csv",
        dryRun: true,
      })
      expect(JSON.stringify(twice.content)).toContain('two columns named \\"name\\"')
      await write("worktable_files_write", {
        action: "create",
        lifetime: "durable",
        spaceId,
        path: "research/accounts.jsonl",
        format: file,
        source: '{"account":9007199254740993,"meta":{"n":9007199254740993}}\n',
      })
      const accounts = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "accounts",
        path: "research/accounts.jsonl",
        dryRun: true,
      })
      expect(accounts.structuredContent).toMatchObject({
        proposal: {
          columns: [
            { column: "account", type: "text" },
            { column: "meta", type: "text" },
          ],
          sample: [{ account: "9007199254740993", meta: '{"n":9007199254740993}' }],
        },
      })

      // Reading a file to import it needs documents:read as well.
      const recordsOnly = await connect(["records:read", "records:write"], "released")
      const unscoped = await recordsOnly.callTool({
        name: "worktable_records_write",
        arguments: {
          request: {
            action: "import",
            spaceId,
            collectionId: "people",
            path: "research/people.csv",
            dryRun: true,
          },
        },
      })
      expect(unscoped.isError).toBe(true)
      expect(JSON.stringify(unscoped.content)).toContain("needs Read workspace access")
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })
})

describe("format-neutral document access", () => {
  // The real-I/O authoring journey shares the bounded allowance below.
  it("authors a directly added V2 HTML file through the existing agent tools", async () => {
    const manifestPath = join(root, "worktable.workspace.json")

    const manifest = JSON.parse(
      await readFile(manifestPath, "utf8")
    ) as Record<string, unknown>
    await writeFile(
      manifestPath,
      `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`
    )
    const docs = join(root, "spaces", spaceId, "docs", "Team Board")
    await mkdir(docs, { recursive: true })
    await writeFile(
      join(docs, "state.html"),
      "<!doctype html><title>Direct state</title><p>Before agent edit</p>"
    )

    const connected = await connect([
      "documents:read",
      "documents:write",
      "widgets:read",
      "widgets:write",
    ])
    const read = await connected.callTool({
      name: "worktable_html_read",
      arguments: {
        request: {
          action: "read",
          spaceId,
          htmlId: "Team Board/state",
          includeHtml: true,
        },
      },
    })
    expect(read.isError).not.toBe(true)
    expect(read.structuredContent).toMatchObject({
      htmlDoc: {
        id: "Team Board/state",
        permissions: { network: false, records: {} },
      },
      html: expect.stringContaining("Before agent edit"),
    })

    const updated = await connected.callTool({
      name: "worktable_html_write",
      arguments: {
        request: {
          action: "update",
          spaceId,
          htmlId: "Team Board/state",
          name: "Team state",
          html: "<!doctype html><title>Team state</title><p>After agent edit</p>",
          // A replace names the revision it is based on.
          expectedRevision: (read.structuredContent as { revision: string }).revision,
        },
      },
    })
    expect(updated.isError).not.toBe(true)
    expect(updated.structuredContent).toMatchObject({
      htmlId: "Team Board/state",
      htmlDoc: { id: "Team Board/state", name: "Team state" },
    })
    expect(await readFile(join(docs, "state.html"), "utf8")).toContain(
      "After agent edit"
    )

    // A read names the revision a replace of its html is based on, and a
    // write the revision it saved. A stale one is refused.
    const readRevision = (read.structuredContent as { revision: string }).revision
    const savedRevision = (updated.structuredContent as { revision: string }).revision
    expect(readRevision).toMatch(/^html:sha256:/)
    expect(savedRevision).not.toBe(readRevision)
    const staleOnReleased = await connected.callTool({
      name: "worktable_html_write",
      arguments: {
        request: {
          action: "update",
          spaceId,
          htmlId: "Team Board/state",
          html: "<p>Based on the first read</p>",
          expectedRevision: readRevision,
        },
      },
    })
    expect(staleOnReleased.isError).toBe(true)
    expect(JSON.stringify(staleOnReleased.content)).toContain("revision_conflict")

    // The preview surface says a replace needs it, and refuses one without.
    const preview = await connect(
      ["documents:read", "documents:write", "widgets:read", "widgets:write"],
      "preview"
    )
    const listed = (await preview.listTools()).tools.find(
      (tool) => tool.name === "worktable_html_write"
    )
    expect(listed?.description).toContain("needs expectedRevision")
    expect(listed?.inputSchema.properties).toHaveProperty("expectedRevision")
    const replace = (extra: Record<string, unknown>) =>
      preview.callTool({
        name: "worktable_html_write",
        arguments: {
          spaceId,
          htmlId: "Team Board/state",
          html: "<!doctype html><title>Team state</title><p>Preview edit</p>",
          ...extra,
        },
      })
    const unnamed = await replace({})
    expect(unnamed.isError).toBe(true)
    expect(JSON.stringify(unnamed.content)).toContain("revision_required")
    const stale = await replace({ expectedRevision: readRevision })
    expect(stale.isError).toBe(true)
    expect(JSON.stringify(stale.content)).toContain("revision_conflict")
    expect(JSON.stringify(stale.content)).toContain(savedRevision)
    expect(await readFile(join(docs, "state.html"), "utf8")).toContain(
      "After agent edit"
    )
    const named = await replace({ expectedRevision: savedRevision })
    expect(named.isError).not.toBe(true)
    expect(await readFile(join(docs, "state.html"), "utf8")).toContain(
      "Preview edit"
    )

    const created = await connected.callTool({
      name: "worktable_html_write",
      arguments: {
        request: {
          action: "create",
          lifetime: "durable",
          spaceId,
          id: "Team Board/Agent View",
          name: "Agent View",
          html: "<!doctype html><title>Agent View</title><p>Created by agent</p>",
        },
      },
    })
    expect(created.isError).not.toBe(true)
    expect(created.structuredContent).toMatchObject({
      htmlId: "Team Board/Agent View",
      htmlDoc: { id: "Team Board/Agent View" },
    })
    expect(
      await readFile(join(docs, "Agent View.html"), "utf8")
    ).toContain("Created by agent")
    for (const action of ["archive", "restore"] as const) {
      const lifecycle = await connected.callTool({
        name: "worktable_html_write",
        arguments: { request: { action, spaceId, htmlId: "Team Board/Agent View" } },
      })
      expect(lifecycle.isError).not.toBe(true)
      expect(lifecycle.structuredContent).toMatchObject({ ok: true })
    }
    await expect(
      readFile(
        join(
          root,
          "spaces",
          spaceId,
          "widgets",
          "Team Board",
          "state",
          "index.html"
        ),
        "utf8"
      )
    ).rejects.toThrow()

    // Once the Space records its HTML Docs, HTML written on disk is a file
    // the agent reads as one, and its HTML Docs stay as they were.
    await recordSourceKinds(spaceId)
    await writeFile(join(docs, "outside.html"), "<p>Written on disk</p>")
    noteSpaceChanged(spaceId)
    const asHtml = await connected.callTool({
      name: "worktable_html_read",
      arguments: {
        request: { action: "read", spaceId, htmlId: "Team Board/outside" },
      },
    })
    expect(asHtml.isError).toBe(true)
    expect(JSON.stringify(asHtml.content)).toContain("worktable_files_read")
    const asFile = await connected.callTool({
      name: "worktable_files_read",
      arguments: {
        request: { action: "read_source", spaceId, path: "Team Board/outside.html" },
      },
    })
    expect(asFile.isError).not.toBe(true)
    expect(JSON.stringify(asFile.structuredContent)).toContain("Written on disk")
    const kept = await connected.callTool({
      name: "worktable_html_read",
      arguments: {
        request: { action: "read", spaceId, htmlId: "Team Board/state" },
      },
    })
    expect(kept.isError).not.toBe(true)
  }, 15_000)

  // Use the same bounded real-I/O allowance as the projection journey below.
  it("keeps authorized common search canonical across mixed folder lifecycle", async () => {
    const html = await writeWidget(
      spaceId,
      widget("dashboards/searchable", "Searchable board"),
      "<main><h1>Operations</h1><p>The heliograph signal is ready.</p></main>"
    )
    html.release?.()
    await writeDoc(
      spaceId,
      "dashboards/notes",
      "# Notes\n\nThe chronometer report is ready."
    )

    const legacy = await connect(["search:read"])
    const hidden = await legacy.callTool({
      name: "worktable_discover",
      arguments: {
        request: { action: "search", query: "heliograph" },
      },
    })
    expect(hidden.structuredContent).toMatchObject({ results: [] })
    await legacy.close()
    client = null

    const connected = await connect([
      "search:read",
      "documents:read",
      "documents:write",
      "widgets:read",
      "widgets:write",
    ])
    const initialResult = await connected.callTool({
      name: "worktable_discover",
      arguments: {
        request: { action: "search", query: "heliograph" },
      },
    })

    expect(initialResult.isError).not.toBe(true)
    expect(initialResult.structuredContent).toMatchObject({
      results: [
        {
          path: "dashboards/searchable",
          documentKind: "document",
          documentView: "html",
          format: { id: "worktable.html", sourceVersion: 1 },
          health: "supported",
          excerpt: expect.stringContaining("heliograph"),
        },
      ],
    })

    const exactMove = await connected.callTool({
      name: "worktable_html_write",
      arguments: {
        request: {
          action: "move",
          spaceId,
          htmlId: "dashboards/searchable",
          newPath: "dashboards/searchable-moved",
        },
      },
    })
    expect(exactMove.isError).not.toBe(true)
    expect(exactMove.structuredContent).toMatchObject({
      htmlId: "dashboards/searchable-moved",
      oldPath: "dashboards/searchable",
      newPath: "dashboards/searchable-moved",
    })

    const moved = await connected.callTool({
      name: "worktable_documents_write",
      arguments: {
        request: {
          action: "move_folder",
          spaceId,
          oldPath: "dashboards",
          newPath: "boards",
        },
      },
    })
    expect(moved.isError).not.toBe(true)
    expect(
      (
        moved.structuredContent as {
          renamed: Array<{ from: string; to: string }>
        }
      ).renamed
    ).toHaveLength(2)
    expect(moved.structuredContent).toMatchObject({
      ok: true,
      oldPath: "dashboards",
      newPath: "boards",
      count: 2,
      renamed: expect.arrayContaining([
        { from: "dashboards/notes", to: "boards/notes" },
        {
          from: "dashboards/searchable-moved",
          to: "boards/searchable-moved",
        },
      ]),
    })

    const archivedFolder = await connected.callTool({
      name: "worktable_documents_write",
      arguments: {
        request: {
          action: "archive_folder",
          spaceId,
          path: "boards",
          reason: "Superseded dashboard",
        },
      },
    })
    expect(archivedFolder.isError).not.toBe(true)
    expect(archivedFolder.structuredContent).toMatchObject({
      ok: true,
      path: "boards",
      archived: true,
    })

    const archivedSearch = await connected.callTool({
      name: "worktable_discover",
      arguments: {
        request: { action: "search", query: "heliograph" },
      },
    })
    expect(archivedSearch.structuredContent).toMatchObject({ results: [] })

    const restoredFolder = await connected.callTool({
      name: "worktable_documents_write",
      arguments: {
        request: {
          action: "restore_folder",
          spaceId,
          path: "boards",
        },
      },
    })
    expect(restoredFolder.isError).not.toBe(true)
    expect(restoredFolder.structuredContent).toMatchObject({
      ok: true,
      path: "boards",
      archived: false,
    })

    const recreated = await writeWidget(
      spaceId,
      widget("dashboards/searchable", "Hidden recreation"),
      "<p>shadow copy</p>"
    )
    if (recreated.error) throw new Error(recreated.error)
    recreated.release?.()

    const htmlList = await connected.callTool({
      name: "worktable_html_read",
      arguments: { request: { action: "list", spaceId } },
    })
    expect(htmlList.isError).not.toBe(true)
    expect(
      (
        htmlList.structuredContent as {
          htmlDocs: Array<{ id: string }>
        }
      ).htmlDocs.map((document) => document.id)
    ).toEqual(["boards/searchable-moved"])

    const aliasRead = await connected.callTool({
      name: "worktable_html_read",
      arguments: {
        request: {
          action: "read",
          spaceId,
          htmlId: "dashboards/searchable",
        },
      },
    })
    expect(aliasRead.isError).not.toBe(true)
    expect(aliasRead.structuredContent).toMatchObject({
      htmlDoc: { id: "boards/searchable-moved" },
      html: expect.stringContaining("heliograph"),
    })

    const rejectedAliasMutation = await connected.callTool({
      name: "worktable_html_write",
      arguments: {
        request: {
          action: "rename",
          spaceId,
          htmlId: "dashboards/searchable",
          name: "Must not mutate the hidden recreation",
        },
      },
    })
    expect(rejectedAliasMutation.isError).toBe(true)

    const rejectedShadowDelete = await connected.callTool({
      name: "worktable_delete",
      arguments: {
        request: {
          action: "html",
          spaceId,
          htmlId: "boards/searchable-moved",
        },
      },
    })
    expect(rejectedShadowDelete.isError).toBe(true)

    const aliasReadAfterRejectedDelete = await connected.callTool({
      name: "worktable_html_read",
      arguments: {
        request: {
          action: "read",
          spaceId,
          htmlId: "dashboards/searchable",
        },
      },
    })
    expect(aliasReadAfterRejectedDelete.isError).not.toBe(true)
    expect(aliasReadAfterRejectedDelete.structuredContent).toMatchObject({
      htmlDoc: { id: "boards/searchable-moved" },
      html: expect.stringContaining("heliograph"),
    })

    const afterMove = await connected.callTool({
      name: "worktable_discover",
      arguments: {
        request: { action: "search", query: "heliograph" },
      },
    })
    expect(afterMove.isError).not.toBe(true)
    const canonicalResults = (
      afterMove.structuredContent as {
        results: Array<Record<string, unknown>>
      }
    ).results
    expect(canonicalResults.map((result) => result["path"])).toEqual([
      "boards/searchable-moved",
    ])
    const movedDocSearch = await connected.callTool({
      name: "worktable_discover",
      arguments: {
        request: { action: "search", query: "chronometer" },
      },
    })
    expect(movedDocSearch.structuredContent).toMatchObject({
      results: [expect.objectContaining({ path: "boards/notes" })],
    })

    const deletedFolder = await connected.callTool({
      name: "worktable_delete",
      arguments: {
        request: {
          action: "document_folder",
          spaceId,
          path: "boards",
        },
      },
    })
    expect(deletedFolder.isError).not.toBe(true)
    expect(deletedFolder.structuredContent).toMatchObject({
      ok: true,
      path: "boards",
      count: 2,
      paths: expect.arrayContaining([
        "boards/notes",
        "boards/searchable-moved",
      ]),
    })
    await expect(
      readDocument({ spaceId, path: "boards/notes" })
    ).rejects.toThrow("Document not found")
    expect(
      await connected.callTool({
        name: "worktable_discover",
        arguments: {
          request: { action: "search", query: "chronometer" },
        },
      })
    ).toMatchObject({ structuredContent: { results: [] } })
    expect(
      await connected.callTool({
        name: "worktable_discover",
        arguments: {
          request: { action: "search", query: "heliograph" },
        },
      })
    ).toMatchObject({ structuredContent: { results: [] } })
  }, 15_000)

  it("keeps HTML reads and common search coherent with widget writes", async () => {
    const initial = await writeWidget(
      spaceId,
      widget("dashboard", "Dashboard"),
      "<h1>Original heading</h1><p>Original HTML content</p>"
    )
    initial.release?.()

    let metadataWritten!: () => void
    let finishUpdate!: () => void
    const metadataReady = new Promise<void>((resolve) => {
      metadataWritten = resolve
    })
    const updateGate = new Promise<void>((resolve) => {
      finishUpdate = resolve
    })
    const updatedWidget = widget("dashboard", "Updated dashboard")
    const update = withWidgetWriteLock(spaceId, "dashboard", async () => {
      await writeFile(
        join(root, "spaces", spaceId, "widgets", "dashboard", "widget.yaml"),
        stringifyCanonicalYaml(updatedWidget)
      )
      metadataWritten()
      await updateGate
      await writeFile(
        join(root, "spaces", spaceId, "widgets", "dashboard", "index.html"),
        "<h1>Updated heading</h1><p>Updated HTML content</p>"
      )
    })
    await metadataReady

    const readDuringUpdate = readDocument({ spaceId, path: "dashboard" })
    const searchDuringUpdate = search("dashboard", {
      documentAccess: "common",
    })
    let readReturnedBeforeCommit: boolean
    let searchReturnedBeforeCommit: boolean
    try {
      ;[readReturnedBeforeCommit, searchReturnedBeforeCommit] =
        await Promise.all([
          Promise.race([
            readDuringUpdate.then(() => true),
            new Promise<false>((resolve) => {
              setTimeout(() => resolve(false), 250)
            }),
          ]),
          Promise.race([
            searchDuringUpdate.then(() => true),
            new Promise<false>((resolve) => {
              setTimeout(() => resolve(false), 250)
            }),
          ]),
        ])
    } finally {
      finishUpdate()
      await update
    }

    expect(readReturnedBeforeCommit).toBe(false)
    expect(searchReturnedBeforeCommit).toBe(false)
    expect(await readDuringUpdate).toMatchObject({
      document: { title: "Updated dashboard" },
      projection: {
        kind: "text",
        headings: ["Updated heading"],
        text: "Updated heading\nUpdated HTML content",
      },
    })
    expect(await searchDuringUpdate).toEqual([
      expect.objectContaining({
        path: "dashboard",
        title: "Updated dashboard",
        documentKind: "document",
        documentView: "html",
        excerpt: expect.stringContaining("Updated HTML content"),
      }),
    ])
  })

  it("lists every format without exposing private identity or source details", async () => {
    const docs = join(root, "spaces", spaceId, "docs")
    await mkdir(join(docs, "notes"), { recursive: true })
    await writeFile(join(docs, "notes", "brief.md"), "# Brief")
    await writeFile(join(docs, "same.md"), "# Markdown")
    await writeFile(join(docs, "same.json"), "[]")
    await writeFile(join(docs, "mixed.md"), "# Active")
    await writeFile(join(docs, "archived.md"), "# Archived")
    await writeFile(join(docs, "canvas.bin"), "opaque")
    await mkdir(join(docs, "future"), { recursive: true })
    await writeFile(join(docs, "future", "canvas.md"), "# Old canvas")
    // Hidden Docs stay on disk, out of every list, read and search.
    await mkdir(join(docs, ".notes"), { recursive: true })
    await writeFile(join(docs, ".notes", "plan.md"), "# Plan\n\nQuarterly secret\n")
    await writeFile(join(docs, ".hidden.md"), "# Hidden\n\nQuarterly secret\n")

    const activeWidget = await writeWidget(
      spaceId,
      widget("dashboards/status", "Status board"),
      "<h1>Status</h1>"
    )
    activeWidget.release?.()
    const archivedWidget = await writeWidget(
      spaceId,
      widget("dashboards/old", "Old board", true),
      "<h1>Old</h1>"
    )
    archivedWidget.release?.()
    const mixedWidget = await writeWidget(
      spaceId,
      widget("mixed", "Archived mixed", true),
      "<h1>Archived mixed</h1>"
    )
    mixedWidget.release?.()
    const aliasedWidget = await writeWidget(
      spaceId,
      widget("legacy/brief", "HTML at aliased path"),
      "<h1>Aliased address</h1>"
    )
    aliasedWidget.release?.()
    await writeFile(
      join(root, "spaces", spaceId, "doc-aliases.json"),
      JSON.stringify({
        type: "worktable.doc-aliases",
        version: 1,
        exact: { "legacy/brief": "notes/brief" },
        prefixes: {},
      })
    )
    await setDocArchived(spaceId, "archived", true, "test")
    await setDocArchived(spaceId, "future/canvas", true, "test")
    await rm(join(docs, "future", "canvas.md"))
    await updateDocumentInventory(spaceId, {
      upsert: [
        {
          documentId: mintDocumentId(),
          path: "future/canvas",
          format: { id: "future.canvas", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/canvas.bin" },
        },
      ],
    })

    const connected = await connect()
    const visible = await connected.callTool({
      name: "worktable_documents_read",
      arguments: {
        request: { action: "list", spaceId },
      },
    })
    expect(visible.isError).not.toBe(true)
    const documents = (
      visible.structuredContent as { documents: Array<Record<string, unknown>> }
    ).documents
    const byPath = Object.fromEntries(
      documents.map((entry) => [
        entry.kind === "conflict" ? entry.pathKey : entry.path,
        entry,
      ])
    )
    expect(Object.keys(byPath).sort()).toEqual([
      "dashboards/status",
      "future/canvas",
      "legacy/brief",
      "mixed",
      "notes/brief",
      "same",
    ])
    expect(byPath["dashboards/status"]).toMatchObject({
      kind: "document",
      title: "Status board",
      format: { id: "worktable.html" },
      health: "supported",
    })
    expect(byPath["future/canvas"]).toMatchObject({
      kind: "document",
      format: { id: "future.canvas" },
      health: "unsupported-format",
      updatedAt: expect.any(String),
    })
    expect(byPath["mixed"]).toMatchObject({
      kind: "document",
      format: { id: "worktable.markdown" },
    })
    expect(byPath["legacy/brief"]).toMatchObject({
      kind: "conflict",
      claims: [
        { kind: "document", format: { id: "worktable.html" } },
        {
          kind: "alias",
          path: "legacy/brief",
          targetPath: "notes/brief",
        },
      ],
    })
    const same = byPath["same"] as {
      kind: "conflict"
      claims: Array<
        { kind: "document"; format: { id: string } } | { kind: "alias" }
      >
    }
    expect(same.kind).toBe("conflict")
    expect(
      same.claims
        .flatMap((claim) =>
          claim.kind === "document" ? [claim.format.id] : []
        )
        .sort()
    ).toEqual(["worktable.markdown", "worktable.rich-text"])
    expect(JSON.stringify(documents)).not.toMatch(
      /"(?:documentId|identity|source|diagnostics)"|"doc_[A-Za-z0-9_-]{22}"/
    )

    const includingArchived = await connected.callTool({
      name: "worktable_documents_read",
      arguments: {
        request: { action: "list", spaceId, includeArchived: true },
      },
    })
    const allDocuments = (
      includingArchived.structuredContent as {
        documents: Array<{ path?: string; archived?: true }>
      }
    ).documents
    expect(
      allDocuments
        .filter((entry) => entry.archived)
        .map((entry) => entry.path)
        .sort()
    ).toEqual(["archived", "dashboards/old"])
    const mixed = allDocuments.find(
      (entry) => (entry as { pathKey?: string }).pathKey === "mixed"
    ) as {
      kind: "conflict"
      claims: Array<{ archived?: true }>
    }
    expect(mixed.kind).toBe("conflict")
    expect(mixed.claims.filter((claim) => claim.archived)).toHaveLength(1)
    expect(JSON.stringify(allDocuments)).not.toContain("hidden")

    const agent = await connect([
      "documents:read",
      "docs:read",
      "docs:write",
      "search:read",
    ])
    for (const docPath of [".notes/plan", ".hidden"]) {
      const read = await agent.callTool({
        name: "worktable_docs_read",
        arguments: { spaceId, docPath },
      })
      expect(read.isError).toBe(true)
      expect(JSON.stringify(read.content)).toContain("not found")
    }
    for (const exact of [false, true]) {
      const found = await agent.callTool({
        name: "worktable_search",
        arguments: { spaceId, query: "Quarterly secret", exact },
      })
      expect(found.isError).not.toBe(true)
      expect(JSON.stringify(found.structuredContent)).not.toMatch(/plan|hidden/i)
    }
    // Making or replacing one is refused for its reason, and changes nothing.
    for (const docPath of [".notes/plan", ".notes/new"]) {
      const write = await agent.callTool({
        name: "worktable_docs_write",
        arguments: { spaceId, docPath, content: "# Replaced", lifetime: "durable" },
      })
      expect(write.isError).toBe(true)
      expect(JSON.stringify(write.content)).toContain("start with a dot are hidden")
    }
    expect(await readFile(join(docs, ".notes", "plan.md"), "utf8")).toBe(
      "# Plan\n\nQuarterly secret\n"
    )
    expect(existsSync(join(docs, ".notes", "new.md"))).toBe(false)
  })

  it("reads supported formats through one bounded inert projection", async () => {
    const docs = join(root, "spaces", spaceId, "docs")
    await mkdir(docs, { recursive: true })
    await writeFile(join(docs, "guide.md"), "# Guide\n\nVisible markdown")
    await writeFile(
      join(docs, "rich.json"),
      JSON.stringify([
        {
          type: "heading",
          content: [{ type: "text", text: "Rich heading", styles: {} }],
          children: [],
        },
        {
          type: "paragraph",
          content: [{ type: "text", text: "Rich paragraph", styles: {} }],
          children: [],
        },
        {
          type: "table",
          content: {
            type: "tableContent",
            rows: [
              {
                cells: [
                  [{ type: "text", text: "Status", styles: {} }],
                  [{ type: "text", text: "Ready", styles: {} }],
                ],
              },
            ],
          },
          children: [],
        },
        {
          type: "image",
          props: { name: "photo.png", caption: "Visible caption" },
          content: undefined,
          children: [],
        },
      ])
    )
    await writeFile(join(docs, "same.md"), "# Markdown conflict")
    await writeFile(join(docs, "same.json"), "[]")
    await writeFile(join(docs, "malformed.json"), "{")
    await writeFile(join(docs, "invalid-utf8.md"), Buffer.from([0xff]))
    await writeFile(join(docs, "archived.md"), "# Archived\n\nArchived text")
    await writeFile(join(docs, "oversized.md"), "x".repeat(600 * 1024))
    await writeFile(join(docs, "future.bin"), Buffer.alloc(600 * 1024, 0xff))
    await setDocArchived(spaceId, "archived", true, "test")

    const html = await writeWidget(
      spaceId,
      widget("dashboard", "Dashboard"),
      `<!doctype html><html><head><title>Dashboard title</title><style>STYLE_SECRET</style></head><body><h1>Visible heading</h1><p>Visible HTML</p><template>TEMPLATE_SECRET</template><noscript>NOSCRIPT_SECRET</noscript><script>globalThis.__worktableProjectionExecuted = "SCRIPT_SECRET"</script></body></html>`
    )
    html.release?.()
    const aliasCollision = await writeWidget(
      spaceId,
      widget("legacy-guide", "HTML at aliased path"),
      "<h1>Must remain inert</h1>"
    )
    aliasCollision.release?.()

    const bundleId = mintDocumentId()
    const bundle = join(docs, "bundled.wtdoc")
    await mkdir(bundle)
    await writeFile(join(bundle, "content.md"), "# Bundled\n\nBundle text")
    await writeFile(
      join(bundle, "manifest.json"),
      JSON.stringify({
        type: "worktable.document-bundle",
        version: 1,
        documentId: bundleId,
        format: { id: "worktable.markdown", sourceVersion: 1 },
        content: "content.md",
      })
    )
    await writeFile(
      join(root, "spaces", spaceId, "doc-aliases.json"),
      JSON.stringify({
        type: "worktable.doc-aliases",
        version: 1,
        exact: { "old-guide": "guide", "legacy-guide": "guide" },
        prefixes: {},
      })
    )
    await updateDocumentInventory(spaceId, {
      upsert: [
        {
          documentId: bundleId,
          path: "bundled",
          format: { id: "worktable.markdown", sourceVersion: 1 },
          source: {
            kind: "bundle",
            relativePath: "docs/bundled.wtdoc",
            manifestPath: "docs/bundled.wtdoc/manifest.json",
          },
        },
        {
          documentId: mintDocumentId(),
          path: "future",
          format: { id: "future.canvas", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/future.bin" },
        },
      ],
    })

    const connected = await connect(["documents:read", "search:read"])
    const read = async (
      path: string,
      includeArchived = false
    ): Promise<Record<string, unknown>> => {
      const response = await connected.callTool({
        name: "worktable_documents_read",
        arguments: {
          request: {
            action: "read",
            spaceId,
            path,
            ...(includeArchived ? { includeArchived: true } : {}),
          },
        },
      })
      expect(response.isError).not.toBe(true)
      return (response.structuredContent as { result: Record<string, unknown> })
        .result
    }

    expect(await read("guide")).toMatchObject({
      kind: "document",
      document: { path: "guide", format: { id: "worktable.markdown" } },
      projection: {
        kind: "text",
        text: "# Guide\n\nVisible markdown",
        headings: ["Guide"],
        truncated: false,
      },
    })
    expect(await read("old-guide")).toMatchObject({
      kind: "document",
      resolvedFrom: "old-guide",
      document: { path: "guide" },
    })
    const rich = await read("rich")
    expect(rich).toMatchObject({
      projection: {
        kind: "text",
        headings: ["Rich heading"],
      },
    })
    const richText = (rich.projection as { text: string }).text
    expect(richText).toContain("Rich heading")
    expect(richText).toContain("Rich paragraph")
    expect(richText).toContain("Status")
    expect(richText).toContain("Ready")
    expect(richText).toContain("photo.png")
    expect(richText).toContain("Visible caption")
    const htmlRead = await read("dashboard")
    expect(htmlRead).toMatchObject({
      document: { format: { id: "worktable.html" } },
      projection: {
        kind: "text",
        headings: ["Visible heading"],
        truncated: false,
      },
    })
    const htmlText = (htmlRead.projection as { text: string }).text
    expect(htmlText).toContain("Dashboard title")
    expect(htmlText).toContain("Visible HTML")
    expect(htmlText).not.toMatch(
      /STYLE_SECRET|TEMPLATE_SECRET|NOSCRIPT_SECRET|SCRIPT_SECRET|<[^>]+>/
    )
    expect(
      (globalThis as Record<string, unknown>)["__worktableProjectionExecuted"]
    ).toBeUndefined()

    expect(await read("bundled")).toMatchObject({
      projection: { kind: "text", text: "# Bundled\n\nBundle text" },
    })
    const bundledSearch = await connected.callTool({
      name: "worktable_discover",
      arguments: {
        request: { action: "search", query: "Bundle text" },
      },
    })
    expect(bundledSearch.isError).not.toBe(true)
    const bundledHit = (
      bundledSearch.structuredContent as {
        results: Array<Record<string, unknown>>
      }
    ).results.find((result) => result.path === "bundled")
    expect(bundledHit).toMatchObject({
      documentKind: "document",
      format: { id: "worktable.markdown", sourceVersion: 1 },
      health: "supported",
    })
    expect(bundledHit).not.toHaveProperty("documentView")
    const conflict = await read("same")
    expect(conflict).toMatchObject({
      kind: "conflict",
      conflict: { pathKey: "same", health: "ambiguous" },
    })
    const aliasPathConflict = await read("legacy-guide")
    expect(aliasPathConflict).toMatchObject({
      kind: "conflict",
      conflict: {
        pathKey: "legacy-guide",
        claims: [
          { kind: "document", format: { id: "worktable.html" } },
          {
            kind: "alias",
            path: "legacy-guide",
            targetPath: "guide",
          },
        ],
      },
    })
    expect(await read("future")).toMatchObject({
      projection: { kind: "metadata-only", reason: "unsupported-format" },
    })
    expect(await read("oversized")).toMatchObject({
      projection: { kind: "metadata-only", reason: "too-large" },
    })
    // JSON that isn't Doc blocks is a plain file under its whole name.
    expect(await read("malformed.json")).toMatchObject({
      document: {
        path: "malformed.json",
        format: { id: "worktable.file" },
        health: "supported",
      },
    })
    expect(await read("invalid-utf8")).toMatchObject({
      document: { health: "invalid" },
      projection: { kind: "metadata-only", reason: "invalid" },
    })
    const hiddenArchived = await connected.callTool({
      name: "worktable_documents_read",
      arguments: {
        request: { action: "read", spaceId, path: "archived" },
      },
    })
    expect(hiddenArchived.isError).toBe(true)
    expect(await read("archived", true)).toMatchObject({
      document: { path: "archived", archived: true },
      projection: { kind: "text", text: "# Archived\n\nArchived text" },
    })
    expect(JSON.stringify([htmlRead, conflict, aliasPathConflict])).not.toMatch(
      /"(?:documentId|identity|source|diagnostics)"/
    )
  }, 15_000)
})

describe("moving a file to another Space, on the preview surface", () => {
  it("moves a Doc with toSpaceId, says what stays behind, and points an old-path read at it", async () => {
    const manifestPath = join(root, "worktable.workspace.json")
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>
    await writeFile(manifestPath, `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`)
    await writeSpace({ ...space(), id: "elsewhere", name: "Elsewhere" })
    await writeDoc(spaceId, "plans/launch", "# Launch\n\nSee [the brief](/brief)", {
      managedIdentity: true,
    })
    await writeDoc(spaceId, "brief", "# Brief", { managedIdentity: true })
    const scopes = ["documents:read", "documents:write", "docs:read"]
    const update = async (surface: "released" | "preview") => {
      const connected = await connect(scopes, surface)
      const result = await connected.callTool({
        name: "worktable_files_update",
        arguments: { spaceId, path: "plans/launch", toSpaceId: "elsewhere" },
      })
      await connected.close()
      return result
    }

    // The released surface doesn't know toSpaceId yet.
    expect((await update("released")).isError).toBe(true)
    const moved = await update("preview")
    expect(moved.isError).not.toBe(true)
    expect(moved.structuredContent).toMatchObject({
      ok: true,
      fromSpaceId: spaceId,
      spaceId: "elsewhere",
      path: "plans/launch",
      leftBehind: { ownLinks: { count: 1, items: ["brief"] } },
      shareLinks: { kept: 0, ended: 0 },
    })

    const reader = await connect(scopes, "preview")
    const there = await reader.callTool({
      name: "worktable_docs_read",
      arguments: { spaceId: "elsewhere", docPath: "plans/launch" },
    })
    expect(there.isError).not.toBe(true)
    const old = await reader.callTool({
      name: "worktable_docs_read",
      arguments: { spaceId, docPath: "plans/launch" },
    })
    expect(old.isError).toBe(true)
    expect(JSON.stringify(old.content)).toContain('spaceId \\"elsewhere\\"')

    // Nothing moves into Getting Started, as nothing is added there.
    await writeSpace({
      ...space(),
      id: GETTING_STARTED_SPACE_ID,
      name: "Getting Started",
      settings: { [GETTING_STARTED_SETTING]: true },
    })
    const intoGuides = await reader.callTool({
      name: "worktable_files_update",
      arguments: { spaceId: "elsewhere", path: "plans/launch", toSpaceId: "welcome" },
    })
    expect(intoGuides.isError).toBe(true)
    expect(JSON.stringify(intoGuides.content)).toContain("worktable_spaces_write")
  })
})
