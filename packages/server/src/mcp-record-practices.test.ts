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
