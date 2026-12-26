import { describe, expect, it } from "bun:test"
import { ORIENT_FOLDER_LIMIT, orientItems } from "./mcp/space-orientation.ts"

const at = (day: number) => `2026-11-${String(day).padStart(2, "0")}T10:00:00.000Z`

describe("what an agent is told about a Space's files", () => {
  it("stays small however much the Space holds", () => {
    // Shaped like a large real Space: long dated folder names, and far more
    // top-level folders than anyone keeps.
    const items = Array.from({ length: 5000 }, (_, index) => ({
      path: `research-2026-11-${String(index % 300).padStart(3, "0")}-interviews-and-synthesis/${index}-notes-from-the-customer-call`,
      title: `Notes from the customer call, with what we decided and what is still open (${index})`,
      changedAt: at((index % 28) + 1),
    }))
    const told = orientItems(items)
    expect(told.items).toBe(5000)
    expect(told.folders).toHaveLength(ORIENT_FOLDER_LIMIT)
    expect(told.moreFolders).toBe(300 - ORIENT_FOLDER_LIMIT)
    expect(told.recent).toHaveLength(10)
    // An agent's app refuses a result somewhere past 40,000 characters, and
    // cuts one at about 10,000 tokens. This leaves room for pins and skills.
    expect(JSON.stringify(told).length).toBeLessThan(8000)
  })
})
