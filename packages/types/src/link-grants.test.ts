import { describe, expect, it } from "bun:test"
import { LinkGrantSchema } from "./link-grants"

describe("LinkGrantSchema", () => {
  it("rejects unknown keys and a wildcard collection", () => {
    expect(
      LinkGrantSchema.safeParse({ version: 1, network: true }).success
    ).toBe(false)
    expect(
      LinkGrantSchema.safeParse({
        version: 1,
        collections: { "*": { fields: [] } },
      }).success
    ).toBe(false)
    // A flat filter map must fail rather than be ignored and show every row.
    for (const rows of [{ client: "acme" }, { and: [{ client: "acme" }] }])
      expect(
        LinkGrantSchema.safeParse({
          version: 1,
          collections: { deals: { rows, fields: [] } },
        }).success
      ).toBe(false)
  })
})
