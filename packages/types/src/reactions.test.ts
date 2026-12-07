import { describe, expect, it } from "bun:test"
import { reactionEmoji, withReaction } from "./reactions"

describe("reactions", () => {
  it("takes exactly one emoji, in one form", () => {
    // The app's quick picks are kept as they are.
    for (const emoji of ["👍", "❤️", "😂", "🎉", "👀", "✅"]) expect(reactionEmoji(emoji)).toBe(emoji)
    expect(reactionEmoji("❤")).toBe("❤️")
    expect(reactionEmoji(" 👍🏽 ")).toBe("👍🏽")
    expect(reactionEmoji("🇩🇪")).toBe("🇩🇪")
    expect(reactionEmoji("👨‍👩‍👧")).toBe("👨‍👩‍👧")
    for (const value of ["", "ok", "1", "#", "👍👍", "👍 thanks"]) {
      expect(reactionEmoji(value)).toBeNull()
    }
  })

  it("keeps one entry per reactor and emoji, removable by its reactor", () => {
    const sam = { id: "ptc_sam000000000", kind: "human" as const, name: "Sam" }
    const finn = { id: "ptc_finn00000000", kind: "agent" as const, name: "Finn" }
    const once = withReaction(undefined, sam, "👍", false, "t1")
    expect(withReaction(once, sam, "👍", false, "t2")).toBe(once)
    const both = withReaction(once, finn, "👍", false, "t2")
    expect(both?.map((reaction) => reaction.by)).toEqual([sam.id, finn.id])
    expect(withReaction(both, finn, "👍", true, "t3")).toEqual(once)
    expect(withReaction(once, sam, "👍", true, "t3")).toBeUndefined()
  })
})
