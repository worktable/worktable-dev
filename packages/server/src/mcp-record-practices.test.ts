import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import { writeRecord, buildRecordFile } from "./record-store.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"

async function createSpace(): Promise<void> {
  await dispatchOperation("spaces.create", { name: "Product" })
}

let workspaceDir: string

beforeEach(() => {
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-record-practices-"))
  mkdirSync(join(workspaceDir, "spaces"), { recursive: true })
  setWorkspaceRootOverride(workspaceDir)
})

afterEach(() => {
  setWorkspaceRootOverride(null)
  if (existsSync(workspaceDir))
    rmSync(workspaceDir, { recursive: true, force: true })
})

describe("MCP record writes keep stored data", () => {
  async function seedCollection(): Promise<void> {
    await dispatchOperation("spaces.create", { name: "Product" })
    await dispatchOperation("records.upsert_collection", {
      spaceId: "product",
      collectionId: "signals",
      name: "Signals",
      fields: {
        title: { type: "string", required: true },
        url: { type: "url" },
        platform: { type: "select", values: ["Reddit", "X"] },
      },
    })
  }

  it("adds a field without dropping the fields it was not sent", async () => {
    await seedCollection()
    const result = (await dispatchOperation("records.upsert_collection", {
      spaceId: "product",
      collectionId: "signals",
      fields: { review: { type: "select", values: ["Verified", "Excluded"] } },
    })) as {
      collection: { fields: Record<string, unknown> }
      fieldChanges: { added: string[]; changed: string[]; kept: string[] }
    }
    expect(Object.keys(result.collection.fields).sort()).toEqual([
      "platform",
      "review",
      "title",
      "url",
    ])
    expect(result.fieldChanges).toEqual({
      added: ["review"],
      changed: [],
      kept: ["title", "url", "platform"],
    })

    const widened = (await dispatchOperation("records.upsert_collection", {
      spaceId: "product",
      collectionId: "signals",
      fields: {
        title: { type: "string", required: true },
        platform: { type: "select", values: ["Reddit", "X", "LinkedIn"] },
      },
    })) as { fieldChanges: { changed: string[]; kept: string[] } }
    // A field sent again unchanged is reported as kept, like one left out.
    expect(widened.fieldChanges.changed).toEqual(["platform"])
    expect(widened.fieldChanges.kept).toEqual(["title", "url", "review"])

    // So does an update to a record, its metadata included.
    const address = { spaceId: "product", collectionId: "signals", recordId: "ds-2" }
    await dispatchOperation("records.create", {
      ...address,
      data: { title: "Two", platform: "X" },
      metadata: { source: "round-1" },
    })
    const updated = (await dispatchOperation("records.update", {
      ...address,
      data: { review: "Verified" },
      metadata: { checkedBy: "verifier" },
    })) as { record: { data: Record<string, unknown>; metadata: Record<string, unknown> } }
    expect(updated.record.data).toEqual({ title: "Two", platform: "X", review: "Verified" })
    expect(updated.record.metadata).toEqual({ source: "round-1", checkedBy: "verifier" })
  })
})

describe("MCP record queries", () => {
  async function seedSignals(count: number): Promise<void> {
    await createSpace()
    await dispatchOperation("records.upsert_collection", {
      spaceId: "product",
      collectionId: "signals",
      name: "Signals",
      fields: {
        title: { type: "string", required: true },
        tags: { type: "multi_select", values: ["team", "sharing", "tools"] },
      },
    })
    for (let i = 0; i < count; i++) {
      await writeRecord(
        "product",
        buildRecordFile({
          id: `s-${String(i).padStart(3, "0")}`,
          collectionId: "signals",
          data: {
            title: `Signal ${i}`,
            tags: i % 2 === 0 ? ["team", "sharing"] : ["team"],
          },
        })
      )
    }
  }

  it("counts each value of a multi-select field", async () => {
    await seedSignals(10)
    const result = (await dispatchOperation("records.query", {
      spaceId: "product",
      collectionId: "signals",
      aggregate: { groupBy: "tags", select: { n: { fn: "count" } } },
    })) as { groups: Array<{ key: unknown; n: number }> }
    expect(
      Object.fromEntries(result.groups.map((group) => [group.key, group.n]))
    ).toEqual({ team: 10, sharing: 5 })
  })


  it("returns one page and a cursor when the agent sets no limit", async () => {
    await seedSignals(130)
    const first = (await dispatchOperation("records.query", {
      spaceId: "product",
      collectionId: "signals",
    })) as { records: unknown[]; nextCursor?: string; warnings?: string[] }
    expect(first.records).toHaveLength(100)
    expect((first as { total?: number }).total).toBe(130)
    expect(first.nextCursor).toBeDefined()
    expect(first.warnings?.join(" ")).toContain("nextCursor")

    const rest = (await dispatchOperation("records.query", {
      spaceId: "product",
      collectionId: "signals",
      cursor: first.nextCursor,
    })) as { records: unknown[]; nextCursor?: string; warnings?: string[] }
    expect(rest.records).toHaveLength(30)
    expect(rest.nextCursor).toBeUndefined()
    expect(rest.warnings).toBeUndefined()
  })
})

describe("MCP record batches", () => {
  const released = { surface: "released" as const }

  async function seedTeam(): Promise<void> {
    await createSpace()
    await dispatchOperation("records.upsert_collection", {
      spaceId: "product",
      collectionId: "posts",
      name: "Posts",
      fields: {
        title: { type: "string", required: true },
        review: { type: "select", values: ["Verified", "Excluded"] },
      },
    })
  }

  it("writes nothing when any row is invalid, and lists every bad row", async () => {
    await seedTeam()
    await expect(
      dispatchOperation(
        "records.create_many",
        {
          spaceId: "product",
          collectionId: "posts",
          records: [
            { recordId: "ok", data: { title: "Fine" } },
            { recordId: "bad-1", data: { title: "X", reveiw: "Verified" } },
            { recordId: "bad-2", data: { title: "Y", review: "Maybe" } },
            { recordId: "https://x.test/a", data: { title: "Z" } },
          ],
        },
        released
      )
    ).rejects.toThrow(/Nothing was written: 3 of 4 rows.*row 2 \(bad-1\).*reveiw.*row 3 \(bad-2\).*review must be one of.*row 4 .*recordId must use/)
    const all = (await dispatchOperation("records.query", {
      spaceId: "product",
      collectionId: "posts",
    })) as { records: unknown[] }
    expect(all.records).toHaveLength(0)
  })

  it("returns results that match the listed output schema for every write", async () => {
    await seedTeam()
    const server = createWorktableMcpServer({ version: "test", surface: "released" })
    const client = new Client({ name: "batch-test", version: "1" })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    try {
      const write = async (request: Record<string, unknown>) => {
        // The client validates structuredContent against the advertised
        // outputSchema, as agents' clients do; a mismatch throws here.
        const result = await client.callTool({
          name: "worktable_records_write",
          arguments: { request: { spaceId: "product", collectionId: "posts", ...request } },
        })
        expect(result.isError).toBeFalsy()
        return result.structuredContent as Record<string, unknown>
      }
      expect((await write({ action: "create", recordId: "one", data: { title: "One" } })).created).toBe(true)
      expect((await write({ action: "create", recordId: "one", data: { title: "Again" } })).created).toBe(false)
      expect((await write({ action: "create_many", records: [{ recordId: "two", data: { title: "Two" } }] })).counts).toEqual({ created: 1, skipped: 0, failed: 0 })
      expect((await write({ action: "update", recordId: "two", data: { review: "Verified" } })).record).toBeDefined()
      expect((await write({ action: "update_many", recordIds: ["one", "two"], data: { review: "Excluded" } })).counts).toEqual({ updated: 2, failed: 0 })
      expect((await write({ action: "upsert_collection", titleField: "title", fields: { note: { type: "text", unique: true } } })).fieldChanges).toBeDefined()
      await write({ action: "update", recordId: "one", data: { note: "same" } })
      const matched = await write({ action: "create", recordId: "three", data: { title: "Three", note: "same" } })
      expect([matched.created, matched.matchedBy]).toEqual([false, "note"])
    } finally {
      await client.close()
      await server.close()
    }
  })
})
