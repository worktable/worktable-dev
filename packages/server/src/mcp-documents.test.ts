import { writeWorkspaceManifest } from "./workspace.ts"
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { SpaceFile } from "@worktable/types"
import { existsSync } from "node:fs"
import { mkdir, mkdtemp, open, readdir, readFile, rm, truncate, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { FILE_VERSION_MAX_BYTES } from "./file-limits.ts"
import { noteSpaceChanged } from "./workspace-read-model.ts"
import { recordSourceKinds } from "./source-kind-records.ts"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { fileLinksRouter } from "./routes/file-links.ts"
import { stageUploadBody } from "./file-uploads.ts"
import { stagingDirectory } from "./staged-file.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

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

describe("file links for agents", () => {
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
      // hold exactly stays text, in JSONL too; and a row without its id is
      // refused, so a second import can't duplicate it.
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
      const noId = await write("worktable_records_write", {
        action: "import",
        spaceId,
        collectionId: "people",
        path: "research/people.csv",
        columns: [{ column: "First Name", field: "name", type: "text" }],
        idColumn: "id",
      })
      expect(JSON.stringify(noId.content)).toContain("row 2: no id in id")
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
      expect(JSON.stringify(unscoped.content)).toContain("needs Read Only access")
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

    // The preview surface refuses a replace without it.
    const preview = await connect(
      ["documents:read", "documents:write", "widgets:read", "widgets:write"],
      "preview"
    )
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

  it("keeps hidden Docs out of an agent's lists, reads, searches and writes", async () => {
    const docs = join(root, "spaces", spaceId, "docs")
    await mkdir(join(docs, ".notes"), { recursive: true })
    await writeFile(join(docs, ".notes", "plan.md"), "# Plan\n\nQuarterly secret\n")
    await writeFile(join(docs, ".hidden.md"), "# Hidden\n\nQuarterly secret\n")
    await writeFile(join(docs, "brief.md"), "# Brief")

    const agent = await connect([
      "documents:read",
      "docs:read",
      "docs:write",
      "search:read",
    ])
    const listed = await agent.callTool({
      name: "worktable_files_read",
      arguments: { spaceId, includeArchived: true },
    })
    expect(listed.structuredContent).toMatchObject({ documents: [{ path: "brief" }] })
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
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })
})
