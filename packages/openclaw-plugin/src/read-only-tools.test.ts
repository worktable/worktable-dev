import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { READ_ONLY_TOOLS } from "./read-only-tools.js"

// Kept out of the public source export, which has no catalog to compare with.
describe("read-only tools", () => {
  it("matches Worktable's catalog", () => {
    const catalog = JSON.parse(
      readFileSync(new URL("../../../mcp-tools.preview.json", import.meta.url), "utf8")
    ) as Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>
    expect([...READ_ONLY_TOOLS].sort()).toEqual(
      catalog.filter((tool) => tool.annotations?.readOnlyHint === true).map((tool) => tool.name).sort()
    )
  })
})
