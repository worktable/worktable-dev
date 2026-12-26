import { describe, expect, it } from "bun:test"
import { compareGroupLabels, coerceFieldInput, fieldEditorSeed } from "./records"

describe("record document fields and portable column order", () => {
  it("normalizes friendly scalar and many document input", () => {
    expect(coerceFieldInput({ type: "document", field: { type: "document" } }, "/Notes/Caf%C3%A9.md")).toEqual({ value: "Notes/Café" })
    expect(coerceFieldInput({ type: "document", field: { type: "document", many: true } }, ["/one.md", "two.json"])).toEqual({ value: ["one", "two"] })
    // Files keep their extension: the path is the file's whole name.
    expect(coerceFieldInput({ type: "file", field: { type: "file" } }, " /spec/shot.png ")).toEqual({ value: "spec/shot.png" })
    expect(coerceFieldInput({ type: "file", field: { type: "file", many: true } }, "a.csv, spec/b.png")).toEqual({ value: ["a.csv", "spec/b.png"] })
    // A name with a comma round-trips through the editor, quoted.
    const many = { type: "file" as const, field: { type: "file", many: true } }
    const seed = fieldEditorSeed(many, ["design/logo,final.png", "a.csv"])
    expect(seed).toBe('"design/logo,final.png", a.csv')
    expect(coerceFieldInput(many, seed)).toEqual({ value: ["design/logo,final.png", "a.csv"] })
  })

  it("orders groups by schema options, value, and puts empty groups last", () => {
    const order = (column: Parameters<typeof compareGroupLabels>[0], labels: unknown[]) => [...labels].sort((a, b) => compareGroupLabels(column, a, b))
    const stage = { type: "select", field: { type: "select", values: ["sourcing", "screening", "offer"] } }
    expect(order(stage, [null, "offer", "unknown", "sourcing", "screening"])).toEqual(["sourcing", "screening", "offer", "unknown", null])
    const tags = { type: "multi_select", field: { type: "multi_select", values: ["design", "product", "ops"] } }
    expect(order(tags, [["ops"], ["ops", "design"], ["product"]])).toEqual([["ops", "design"], ["product"], ["ops"]])
    expect(order({ type: "number", field: { type: "number" } }, [12, null, 9, 100])).toEqual([9, 12, 100, null])
    expect(order({ type: "boolean", field: { type: "boolean" } }, [false, null, true])).toEqual([true, false, null])
    expect(order({ type: "datetime", field: { type: "datetime" } }, ["2025-12-31T20:00:00Z", "2026-01-01T00:00:00+10:00"])).toEqual(["2026-01-01T00:00:00+10:00", "2025-12-31T20:00:00Z"])
    expect(order({ type: "string", field: { type: "string" } }, ["beta", "", "Alpha", "item 10", "item 9"])).toEqual(["Alpha", "beta", "item 9", "item 10", ""])
  })
})
