import { describe, expect, it } from "bun:test"
import { aroundChanges, diffWords, type WordPart } from "./word-diff"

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

  it("gives the new text back from what is kept and added", () => {
    const before = "One two three. Four five six."
    const after = "One three. Four five six seven."
    const parts = diffWords(before, after)
    expect(parts.filter((part) => part.kind !== "removed").map((part) => part.text).join("")).toBe(after)
    expect(parts.filter((part) => part.kind !== "added").map((part) => part.text).join("")).toBe(before)
  })
})

describe("aroundChanges", () => {
  it("keeps a few words beside each change and folds the rest", () => {
    const shared = "one two three four five six seven eight nine ten eleven twelve"
    const parts = diffWords(`${shared} old ${shared}`, `${shared} new ${shared}`)
    expect(text(aroundChanges(parts, 2))).toBe("… eleven twelve [-old][+new] one two …")
  })

  it("shows a text with nothing changed in it whole", () => {
    expect(text(aroundChanges([{ kind: "same", text: "A new final text." }]))).toBe("A new final text.")
  })
})

describe("a rewritten text", () => {
  it("reads as one text replaced by the other when they share little", () => {
    expect(text(diffWords("Faithful to his idea, but long", "Shorter, and it answers the question"))).toBe(
      "[-Faithful to his idea, but long][+Shorter, and it answers the question]"
    )
  })

  it("shows a rewritten phrase whole, not word by word", () => {
    expect(text(diffWords("We should ship it on the first of May this year", "We should ship it in the middle of June this year"))).toBe(
      "We should ship it [-on the first of May][+in the middle of June] this year"
    )
  })
})
