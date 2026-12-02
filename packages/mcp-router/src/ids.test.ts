import { describe, expect, it } from "bun:test"
import { handleOfId, isWorktableHandle, splitSpaceId } from "./ids.ts"

describe("ids that carry their Worktable", () => {
  it("reads the handle from each kind of new id", () => {
    expect(handleOfId(`thr_k7q2m9xd_${"a".repeat(16)}`)).toBe("k7q2m9xd")
    expect(handleOfId(`msg_k7q2m9xd_${"a".repeat(16)}`)).toBe("k7q2m9xd")
    expect(handleOfId(`ann_k7q2m9xd_${"a".repeat(12)}`)).toBe("k7q2m9xd")
    expect(handleOfId(`lease_p3x8w2ra_${"b".repeat(24)}`)).toBe("p3x8w2ra")
  })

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

  it("accepts only 8 characters of the handle alphabet", () => {
    expect(isWorktableHandle("k7q2m9xd")).toBe(true)
    expect(isWorktableHandle("K7Q2M9XD")).toBe(false)
    expect(isWorktableHandle("k7q2m9x")).toBe(false)
    expect(isWorktableHandle("k7q2m9xdz")).toBe(false)
    expect(isWorktableHandle("k7q2m9xu")).toBe(false)
  })

  it("splits a Space id at its first @ and leaves the handle unchecked", () => {
    expect(splitSpaceId("general")).toEqual({ spaceId: "general", handle: null })
    expect(splitSpaceId("general@k7q2m9xd")).toEqual({ spaceId: "general", handle: "k7q2m9xd" })
    // A malformed handle comes back as given, for the caller to refuse.
    expect(splitSpaceId("general@Acme")).toEqual({ spaceId: "general", handle: "Acme" })
    expect(splitSpaceId("general@")).toEqual({ spaceId: "general", handle: "" })
    expect(splitSpaceId("a@b@c")).toEqual({ spaceId: "a", handle: "b@c" })
  })
})
