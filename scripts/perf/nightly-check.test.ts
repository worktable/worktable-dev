import { describe, expect, test } from "bun:test"
import { mergeAllowed } from "./nightly-check.ts"

describe("speed nightly merge check", () => {
  const broken = { unmeasuredNights: 2, detail: "measure_failed" }

  test("holds merges after two unmeasured nights, except harness fixes", () => {
    expect(
      mergeAllowed({ unmeasuredNights: 1, detail: "measure_failed" }, [
        "apps/web/x.ts",
      ]).allowed
    ).toBe(true)
    expect(mergeAllowed(broken, ["apps/web/x.ts"])).toEqual({
      allowed: false,
      reason: expect.stringContaining("2 nights"),
    })
    expect(
      mergeAllowed(broken, ["apps/web/x.ts", "scripts/perf/click-trace.ts"])
        .allowed
    ).toBe(true)
  })

  test("lets merges through when the state can't be read", () => {
    expect(mergeAllowed(null, []).allowed).toBe(true)
  })
})
