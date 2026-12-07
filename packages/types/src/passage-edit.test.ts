import { describe, expect, it } from "bun:test"
import { textEdit } from "./passage-edit"

/** The passage after the edit, as text, "removed", or what rewrote it. */
function follow(
  before: string,
  after: string,
  quote: string,
  copy = 0
): string {
  let start = -1
  for (let n = 0; n <= copy; n++) start = before.indexOf(quote, start + 1)
  const found = textEdit(before, after).passage(start, start + quote.length)
  if (found.state === "removed") return "removed"
  const text = after.slice(found.start, found.end)
  return found.state === "rewritten" ? `rewritten: ${text}` : text
}

describe("textEdit", () => {
  const prices =
    "Pricing\nWe charge per month. Billing is monthly.\nSupport\nWe charge per month. Refunds within 30 days."

  it("follows the copy that was edited, whatever else reads the same", () => {
    expect(
      follow(
        prices,
        prices.replace("per month. Refunds", "per year. Refunds"),
        "We charge per month",
        1
      )
    ).toBe("We charge per year")
    expect(
      follow(
        prices,
        prices.replace(
          "We charge per month. Billing",
          "We bill yearly. Billing"
        ),
        "We charge per month",
        1
      )
    ).toBe("We charge per month")
    expect(
      follow(
        prices,
        prices.replace("We charge per month. Refunds", "Refunds"),
        "We charge per month",
        1
      )
    ).toBe("removed")
  })

  it("keeps up with edit after edit, and with text added around it", () => {
    const first =
      "Intro. The launch happens in early March for all customers in Europe. Closing."
    const second = first.replace("early March", "late April")
    const third = second.replace(
      "for all customers in Europe",
      "for every customer worldwide"
    )
    const quote =
      "The launch happens in early March for all customers in Europe."
    expect(follow(first, second, quote)).toBe(
      "The launch happens in late April for all customers in Europe."
    )
    expect(
      follow(
        second,
        third,
        "The launch happens in late April for all customers in Europe."
      )
    ).toBe("The launch happens in late April for every customer worldwide.")
    expect(follow(first, `A new opening.\n${first} Then more.`, quote)).toBe(
      quote
    )
  })

  it("stays on a sentence rewritten in place, and lets go of words lost in a larger rewrite", () => {
    const steps =
      "Step one: send the invoice to the customer by email. Step two: send the receipt to the customer by email."
    expect(
      follow(
        steps,
        steps.replace(
          "send the invoice to the customer by email",
          "post the invoice"
        ),
        "Step one: send the invoice to the customer by email."
      )
    ).toBe("Step one: post the invoice.")
    expect(
      follow(
        "Ship it on Monday after the review.",
        "Ship it after we hear back from legal.",
        "Monday"
      )
    ).toBe("removed")
    expect(
      follow("The deadline is Monday.", "The deadline is Friday.", "Monday")
    ).toBe("Friday")
  })
  it("leaves a passage in a much larger rewrite to be looked for in what replaced it", () => {
    // Past the comparison's bound, as when an agent rewrites a long Doc.
    const prose = (word: string) =>
      Array.from({ length: 700 }, (_, n) => `${word}${n}`).join(" ")
    const before = `Intro.\n${prose("old")} Tool descriptions come first. ${prose("was")}\nEnd.`
    const after = `Intro.\n${prose("new")} Tool descriptions stay short. ${prose("now")}\nEnd.`
    const found = follow(before, after, "Tool descriptions")
    expect(found.startsWith("rewritten: new0 ")).toBe(true)
    expect(found).toContain("Tool descriptions stay short.")
  })

  it("never calls a passage removed where the comparison gave up", () => {
    const quote = "steady ".repeat(143).trim()
    const before = "a ".repeat(251) + quote + " a".repeat(251)
    const after = "b ".repeat(251) + quote + " b".repeat(251)
    expect(follow(before, after, quote).startsWith("rewritten: ")).toBe(true)
  })
})
