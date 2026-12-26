import { describe, expect, it } from "bun:test"
import { diffWords, type WordPart } from "./word-diff"

const text = (parts: WordPart[]) =>
  parts
    .map((part) =>
      part.kind === "added" ? `[+${part.text}]` : part.kind === "removed" ? `[-${part.text}]` : part.text
    )
    .join("")

describe("diffWords", () => {
  it("marks the words that changed, in place", () => {
    expect(text(diffWords("ready to actually take it in", "ready to take it in"))).toBe(
      "ready to [-actually ]take it in"
    )
    expect(text(diffWords("Status was pending", "Status was approved"))).toBe(
      "Status was [-pending][+approved]"
    )
  })

  it("gives each text back from what is kept, added and removed", () => {
    for (const [before, after] of [
      ["One two three. Four five six.", "One three. Four five six seven."],
      // Spacing alone changed.
      ["const x = 1;", "const  x = 1;"],
      ["First line. Second line.", "First line.\nSecond line."],
    ] as const) {
      const parts = diffWords(before, after)
      expect(parts.filter((part) => part.kind !== "removed").map((part) => part.text).join("")).toBe(after)
      expect(parts.filter((part) => part.kind !== "added").map((part) => part.text).join("")).toBe(before)
      expect(parts.some((part) => part.kind !== "same")).toBe(true)
    }
  })
})
