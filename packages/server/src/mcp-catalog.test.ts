import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { updateRecord } from "./record-store.ts"
import { decodeCompanyKnowledgeId, encodeCompanyKnowledgeId } from "./mcp/company-knowledge.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { worktableLabel } from "./worktable-handle.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

describe("listed tools through MCP", () => {
  let root = ""
  let client: Client | null = null

  async function connect(): Promise<Client> {
    const server = createWorktableMcpServer({
      version: "test",
      scopes: ["*"],
      urlOrigin: "http://127.0.0.1:7480",
    })
    client = new Client({ name: "catalog-test", version: "1" })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    // Listing first lets the client check each result against its output schema.
    await client.listTools()
    return client
  }

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client!.callTool({ name, arguments: args })
    if (result.isError) {
      throw new Error(`${name} failed: ${JSON.stringify(result.content)}`)
    }
    return result.structuredContent as Record<string, unknown>
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "worktable-mcp-catalog-"))
    setWorkspaceRootOverride(root)
    ensureWorkspaceManifest()
    invalidateSearchIndex()
    await connect()
  })

  afterEach(async () => {
    await client?.close()
    client = null
    setWorkspaceRootOverride(null)
    invalidateSearchIndex()
    await rm(root, { recursive: true, force: true })
  })

  it("keeps Docs and comments accessible through file changes", async () => {
    const { spaceId } = await call("worktable_spaces_write", { name: "Plans" })
    expect(spaceId).toBeTruthy()

    await call("worktable_docs_write", { spaceId, docPath: "brief", content: "# Brief\n\nHello there", lifetime: "durable" })
    const read = await call("worktable_docs_read", { spaceId, docPath: "brief" })
    expect(read.content).toContain("Hello there")
    await call("worktable_docs_write", { spaceId, docPath: "brief", edits: [{ oldText: "Hello there", newText: "Hi there" }] })
    // A later write keeps the lifetime, so a durable Doc isn't archived in a week.
    expect(await call("worktable_docs_read", { spaceId, docPath: "brief" })).toMatchObject({
      content: expect.stringContaining("Hi there"),
      lifetime: "durable",
    })

    const listed = await call("worktable_files_read", { spaceId })
    expect(JSON.stringify(listed)).toContain("brief")
    expect(await call("worktable_files_read", { spaceId, path: "brief", versions: true })).toBeDefined()

    await call("worktable_files_update", { spaceId, path: "brief", newPath: "plans/brief" })
    await call("worktable_files_update", { spaceId, path: "plans/brief", archived: true })
    await call("worktable_files_update", { spaceId, path: "plans/brief", archived: false })
    await call("worktable_files_update", { spaceId, path: "plans/brief", lifetime: "temporary" })
    expect((await call("worktable_docs_read", { spaceId, docPath: "plans/brief" })).content).toContain("Hi there")

    await call("worktable_files_write", {
      spaceId,
      path: "notes.txt",
      format: { id: "worktable.file", sourceVersion: 1 },
      lifetime: "durable",
      source: "plain notes",
    })
    expect(await call("worktable_files_read", { spaceId, path: "notes.txt", source: true })).toMatchObject({ source: "plain notes" })

    expect(await call("worktable_search", { query: "Hi there", exact: true })).toBeDefined()
    expect(await call("worktable_state", {})).toBeDefined()
    expect(await call("worktable_state", { spaceId, index: true })).toHaveProperty("index")

    const created = await call("worktable_annotations_write", { spaceId, body: "Tighten this", target: { type: "doc", docPath: "plans/brief" } })
    const annotationId = (created.annotation as { id: string }).id
    await call("worktable_annotations_write", { spaceId, replyTo: annotationId, body: "Done" })
    expect(await call("worktable_annotations_read", { spaceId, annotationId, includeTargetContext: true })).toBeDefined()
    await call("worktable_annotations_write", { spaceId, annotationId, resolved: true })
    expect(await call("worktable_annotations_read", { spaceId, includeResolved: true })).toBeDefined()
    // A reply resolves the comment it answers in the same call.
    const second = await call("worktable_annotations_write", { spaceId, body: "And this", target: { type: "doc", docPath: "plans/brief" } })
    const secondId = (second.annotation as { id: string }).id
    await call("worktable_annotations_write", { spaceId, annotationId: secondId, replyTo: secondId, body: "Done", resolved: true })
    const answered = (await call("worktable_annotations_read", { spaceId, annotationId: secondId })) as { annotation: { status: string; thread: Array<{ body: string }> } }
    expect(answered.annotation.status).toBe("resolved")
    expect(answered.annotation.thread.at(-1)?.body).toBe("Done")

    expect(await call("worktable_guidance", { topic: "html" })).toHaveProperty("guide")
    expect(await call("worktable_mermaid", { source: "flowchart TD\nA-->B", preview: true })).toMatchObject({ ok: true })

    await call("worktable_delete", { spaceId, path: "notes.txt" })
    await call("worktable_spaces_write", { spaceId, archived: true })
    await call("worktable_spaces_write", { spaceId, archived: false })
  }, 20_000)

  it("creates, updates and deletes Records through the listed tools", async () => {
    const { spaceId } = await call("worktable_spaces_write", { name: "Plans" })
    await call("worktable_records_upsert_collection", { spaceId, collectionId: "tasks", name: "Tasks", fields: { title: { type: "string" }, done: { type: "boolean" } } })
    await call("worktable_records_create", { spaceId, collectionId: "tasks", recordId: "t1", data: { title: "First" } })
    await call("worktable_records_create", { spaceId, collectionId: "tasks", records: [{ recordId: "t2", data: { title: "Second" } }] })
    expect(JSON.stringify(await call("worktable_records_query", { spaceId }))).toContain("tasks")
    expect((await call("worktable_records_query", { spaceId, collectionId: "tasks" })).total).toBe(2)
    expect(await call("worktable_records_query", { spaceId, collectionId: "tasks", recordId: "t1" })).toBeDefined()
    await call("worktable_records_update", { spaceId, collectionId: "tasks", recordId: "t1", data: { done: true } })
    // A filter changes only the records it matches.
    const matched = await call("worktable_records_update", { spaceId, collectionId: "tasks", where: { title: "Second" }, data: { title: "Last" } })
    expect(matched.counts).toEqual({ updated: 1, failed: 0 })
    await call("worktable_delete", { spaceId, collectionId: "tasks", recordId: "t2" })
    expect((await call("worktable_records_query", { spaceId, collectionId: "tasks" })).total).toBe(1)
  })
})

describe("the preview tools", () => {
  let root = ""
  let client: Client | null = null

  async function call(name: string, args: Record<string, unknown>) {
    const result = await client!.callTool({ name, arguments: args })
    if (result.isError) {
      throw new Error(`${name} failed: ${JSON.stringify(result.content)}`)
    }
    return result.structuredContent as Record<string, unknown>
  }

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "worktable-mcp-preview-"))
    setWorkspaceRootOverride(root)
    ensureWorkspaceManifest()
    invalidateSearchIndex()
    const server = createWorktableMcpServer({
      version: "test",
      scopes: ["*"],
      urlOrigin: "http://127.0.0.1:7480",
      surface: "preview",
    })
    client = new Client({ name: "catalog-preview-test", version: "1" })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    await client.listTools()
  })

  afterEach(async () => {
    await client?.close()
    client = null
    setWorkspaceRootOverride(null)
    invalidateSearchIndex()
    await rm(root, { recursive: true, force: true })
  })

  it("refuse an agent's write over a field someone changed since it read the Record, and say who", async () => {
    const { spaceId } = await call("worktable_spaces_write", { name: "Queue" })
    const at = { spaceId, collectionId: "replies" }
    await call("worktable_records_upsert_collection", {
      ...at,
      name: "Replies",
      fields: { title: { type: "string" }, status: { type: "select", values: ["pending", "approved", "skipped"] } },
    })
    const created = await call("worktable_records_create", { ...at, recordId: "r1", data: { title: "Draft", status: "pending" } })
    const read = (created.record as { revision: string }).revision
    expect(read).toBeTruthy()

    // A person decides while the agent still holds what it read.
    await updateRecord(spaceId as string, "replies", "r1", { data: { status: "skipped" }, updatedBy: "user" })

    // The agent's write to that field is refused, and told who changed it and to what.
    const stale = call("worktable_records_update", { ...at, recordId: "r1", data: { status: "approved" }, revision: read })
    await expect(stale).rejects.toThrow(/status was changed by .* from \\"pending\\" to \\"skipped\\"/)
    expect(((await call("worktable_records_query", { ...at, recordId: "r1" })).record as { data: { status: string } }).data.status).toBe("skipped")
    // A field nobody changed since is written.
    expect(await call("worktable_records_update", { ...at, recordId: "r1", data: { title: "Final" }, revision: read })).toMatchObject({ changed: ["title"] })
    // Without the revision it read, nothing is written.
    await expect(call("worktable_records_update", { ...at, recordId: "r1", data: { title: "Again" } })).rejects.toThrow("pass its revision")
    // A revision this Record never had is refused too.
    await expect(call("worktable_records_update", { ...at, recordId: "r1", data: { title: "Again" }, revision: "r0" })).rejects.toThrow("changed since you read it")

    // A change made on disk keeps no history, so a write from before it is refused.
    const latest = ((await call("worktable_records_query", { ...at, recordId: "r1" })).record as { revision: string }).revision
    const file = join(root, "spaces", spaceId as string, "records", "replies", "r1.yaml")
    await writeFile(file, (await readFile(file, "utf8")).replace("skipped", "approved"))
    await expect(call("worktable_records_update", { ...at, recordId: "r1", data: { title: "Again" }, revision: latest })).rejects.toThrow("changed since you read it")
  })

  it("name the Worktable a result came from and take a Space by its handle", async () => {
    const here = worktableLabel()!
    const made = await client!.callTool({ name: "worktable_spaces_write", arguments: { name: "Plans" } })
    // In both forms: the result's worktable, and a line of its text.
    expect(made.structuredContent).toMatchObject({ worktable: here })
    const lines = (made.content as Array<{ text?: string }>).map((item) => item.text ?? "")
    expect(lines).toContain(`From the Worktable "${here.name}" (@${here.handle}).`)
    const { spaceId } = made.structuredContent as { spaceId: string }

    // Its own handle is this Worktable; another is refused before anything is written.
    await call("worktable_docs_write", { spaceId: `${spaceId}@${here.handle}`, docPath: "plan", content: "# Plan\n\nShip it.", lifetime: "durable" })
    expect(await call("worktable_docs_read", { spaceId, docPath: "plan" })).toMatchObject({ content: expect.stringContaining("Ship it.") })
    const other = here.handle === "k7q2m9xd" ? "k7q2m9xe" : "k7q2m9xd"
    const refused = await client!.callTool({
      name: "worktable_docs_write",
      arguments: { spaceId: `${spaceId}@${other}`, docPath: "elsewhere", content: "# Elsewhere", lifetime: "durable" },
    })
    expect(refused.isError).toBe(true)
    expect(JSON.parse((refused.content as Array<{ text: string }>)[0]!.text)).toMatchObject({ code: "wrong_worktable", worktable: here })
    await expect(call("worktable_docs_read", { spaceId, docPath: "elsewhere" })).rejects.toThrow()

    // The Worktable's own list, with its handle and Spaces. This test agent holds
    // "*", which is no level.
    const state = await call("worktable_state", {})
    expect(state.worktables).toEqual([
      { ...here, kind: "personal", isDefault: true, access: "custom", spaces: [{ id: spaceId, name: "Plans" }] },
    ])

    // search and fetch keep OpenAI's shapes: the handle rides in the id and fetch's metadata.
    const found = (await call("search", { query: "Ship" })).results as Array<{ id: string }>
    const target = decodeCompanyKnowledgeId(found[0]!.id)
    expect(target).toMatchObject({ spaceId, w: here.handle })
    expect(await call("fetch", { id: found[0]!.id })).toMatchObject({ metadata: { worktable: here } })
    const foreign = await client!.callTool({ name: "fetch", arguments: { id: encodeCompanyKnowledgeId({ ...target, w: other }) } })
    expect(foreign.isError).toBe(true)
    expect(JSON.stringify(foreign.content)).toContain("wrong_worktable")
  })
})
