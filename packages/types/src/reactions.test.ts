import { describe, expect, it } from "bun:test"
import { reactionEmoji } from "./reactions"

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
})
