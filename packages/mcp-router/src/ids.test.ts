import { describe, expect, it } from "bun:test"
import { handleOfId } from "./ids.ts"

describe("ids that carry their Worktable", () => {
  it("tells old ids apart by length, even when their random part has an underscore", () => {
    for (const old of [
      "thr_abcdefgh_1234567",
      `thr_${"x".repeat(16)}`,
      `msg_${"x".repeat(16)}`,
      "msg_abcdefgh_123",
      `ann_${"x".repeat(12)}`,
      `lease_${"b".repeat(24)}`,
      "doc_k7q2m9xd_0123456789abcdef",
      // Right length, but i, l, o and u are never in a handle.
      `thr_k7q2m9xi_${"a".repeat(16)}`,
      "nounderscore",
    ]) {
      expect(handleOfId(old)).toBeNull()
    }
  })
})
