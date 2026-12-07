import { describe, expect, it } from "bun:test"
import { findPassage, passageSelector } from "./passage"

describe("findPassage", () => {
  it("tells a repeated quote apart by the text around it", () => {
    const text = "Ship it on Monday. Review it on Monday. Ship it on Friday."
    const second = text.indexOf("it on Monday", 10)
    const selector = passageSelector(text, second, second + "it on Monday".length)
    const rewritten = `Intro.\n\n${text}`
    expect(findPassage(rewritten, selector)).toEqual({
      start: rewritten.indexOf("it on Monday", 18),
      end: rewritten.indexOf("it on Monday", 18) + "it on Monday".length,
      match: "exact",
    })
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

  it("follows a sentence reworded in place under a renamed heading", () => {
    const selector = {
      quote: "build client-facing decks for Acme account managers",
      prefix: "Skill\nBuilding slides (v2)\nYou ",
      suffix: ". The slide tools describe the parts.",
    }
    const text =
      "Skill\nBuilding decks\nYou build client-facing slides for an Acme account manager with four tools."
    const found = findPassage(text, selector)
    expect(found?.match).toBe("fuzzy")
    expect(text.slice(found!.start, found!.end)).toBe(
      "build client-facing slides for an Acme account"
    )
  })

  it("never takes a reworded stretch that runs into the sentence beside it", () => {
    const steps =
      "Step one: send the invoice to the customer by email. Step two: send the receipt to the customer by email."
    const first = passageSelector(steps, 0, steps.indexOf(" Step two"))
    expect(
      findPassage(steps.replace(/^.*?email\./, "Step one: post the invoice."), first)
    ).toBeNull()
  })

  it("follows a lightly reworded passage past a similar sentence before it", () => {
    const earlier = "Last year the pilot starts with four design partners in March."
    const text = `${earlier}\nThis year the pilot starts with three design partners in March, then grows.`
    const at = text.indexOf("the pilot starts with three")
    const selector = passageSelector(text, at, text.indexOf(", then grows"))
    const reworded = text.replace("three design", "four design")
    const found = findPassage(reworded, selector)
    expect(found?.match).toBe("fuzzy")
    expect(found?.start).toBe(reworded.indexOf("the pilot", earlier.length))

    // A selection that ends with its sentence's period still has it.
    const opening = "The pilot starts with three design partners in March. Then we expand."
    const sentence = passageSelector(opening, 0, opening.indexOf(" Then"))
    const lightly = opening.replace("three", "four")
    expect(findPassage(lightly, sentence)).toEqual({
      start: 0,
      end: lightly.indexOf(" Then"),
      match: "fuzzy",
    })
  })

  it("finds a passage within one part of the text, by the context around it", () => {
    const text = "Notes.\nShip it on Monday or ship it on Friday.\nShip it on Monday."
    const block = { start: text.indexOf("Ship"), end: text.indexOf(".\nShip it on Monday.") + 1 }
    const later = text.indexOf("it on Friday")
    const selector = passageSelector(text, later, later + "it on".length)
    expect(findPassage(text, selector, block)).toEqual({
      start: later,
      end: later + "it on".length,
      match: "exact",
    })
    expect(findPassage(text, { quote: "Monday" }, block)?.start).toBe(text.indexOf("Monday"))
    expect(
      findPassage(text, { quote: "Monday" }, { start: block.end, end: text.length })?.start
    ).toBe(text.lastIndexOf("Monday"))
  })
})
