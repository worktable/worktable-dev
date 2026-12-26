import { describe, expect, it } from "bun:test"
import { findPassage, passageSelector } from "./passage"

describe("findPassage", () => {
  it("follows a lightly reworded passage, and lets go of a rewritten one", () => {
    const selector = { quote: "the pilot starts with three design partners in March" }
    const reworded = "Plan: the pilot starts with four design partners in March. Then more."
    const found = findPassage(reworded, selector)
    expect(found?.match).toBe("fuzzy")
    expect(reworded.slice(found!.start, found!.end)).toBe(
      "the pilot starts with four design partners in March"
    )
    expect(findPassage("We will decide the rollout later.", selector)).toBeNull()
  })

  it("takes a copy of the words only where their surroundings agree, when strict", () => {
    const text =
      "Pricing\nWe charge per month. Billing is monthly.\nSupport\nWe charge per month. Refunds within 30 days."
    const second = text.lastIndexOf("We charge per month")
    const selector = passageSelector(text, second, second + "We charge per month".length)
    expect(findPassage(text, selector, undefined, { strict: true })?.start).toBe(second)
    const removed = text.replace("We charge per month. Refunds", "Refunds")
    expect(findPassage(removed, selector, undefined, { strict: true })).toBeNull()
    // Nor a copy that happens to end the same way.
    const dates = "Plan\nThe launch date moves to May.\nAlso: the launch date moves to May."
    const date = passageSelector(dates, dates.indexOf("launch"), dates.indexOf(" to May"))
    const rewritten = dates.replace("The launch date moves", "We ship")
    expect(findPassage(rewritten, date, undefined, { strict: true })).toBeNull()
    // While the passage itself agrees when only one side changes.
    const kept = dates.replace("Plan\n", "Plan, revised for Q3\n")
    expect(findPassage(kept, date, undefined, { strict: true })?.start).toBe(kept.indexOf("launch"))
  })

  it("matches across changed whitespace, line breaks and capitals", () => {
    const found = findPassage("one  two\n\nthree four", { quote: "two three" })
    expect(found).toEqual({ start: 5, end: 15, match: "exact" })
    const joined = "In short, they do not need it yet."
    expect(findPassage(joined, { quote: "They do not need" })).toEqual({
      start: joined.indexOf("they"),
      end: joined.indexOf("they") + "they do not need".length,
      match: "exact",
    })
  })
})
