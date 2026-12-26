import { describe, expect, it } from "bun:test"
import { describeAbilities, type AbilityCollection } from "./abilities"
import { LinkGrantSchema, type LinkGrantInput } from "./link-grants"

const collections: Record<string, AbilityCollection> = {
  opportunities: {
    name: "Opportunities",
    fields: {
      name: { name: "Name", type: "text" },
      client: { name: "Client", type: "relation" },
      stage: { name: "Stage", type: "select" },
      amount: { name: "Amount", type: "number" },
      closes: { name: "Close date", type: "date" },
      owner: { name: "Owner", type: "person" },
      email: { name: "Email", type: "email" },
      notes: { name: "Notes", type: "text" },
    },
  },
}

function linkText(
  grant: LinkGrantInput["collections"],
  counts?: Record<string, number>
): string {
  return describeAbilities({
    audience: "link",
    grant: LinkGrantSchema.parse({ version: 1, collections: grant }),
    collections,
    counts,
    describeValue: (_collection, _field, value) =>
      value === "rec-7f3a" ? "Acme" : String(value),
  }).text
}

describe("describeAbilities for links", () => {
  it("names the rows, the fields shown and the fields hidden", () => {
    expect(
      linkText(
        {
          opportunities: {
            rows: { field: "client", op: "eq", value: "rec-7f3a" },
            fields: ["name", "client", "stage", "amount"],
          },
        },
        { opportunities: 42 }
      )
    ).toBe(
      "Anyone with this link can see 42 Opportunities where Client is Acme: Name, Client, Stage, Amount, Created, Updated. Hidden: Close date, Owner, Email, Notes."
    )
  })
})
