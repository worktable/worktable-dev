import { describe, expect, test } from "bun:test"
import { unmatchedTestFilters } from "./run-policy.ts"

describe("canonical runner policy", () => {
  test("reports every explicit filter that selects no owned test", () => {
    expect(
      unmatchedTestFilters(
        ["scripts/one.test.ts", "scripts/group/two.test.ts"],
        ["scripts/missing.test.ts"],
        ["scripts/group/", "apps/missing/"]
      )
    ).toEqual([
      "test file scripts/missing.test.ts",
      "test path prefix apps/missing/",
    ])
  })
})
