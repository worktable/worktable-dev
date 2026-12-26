import { describe, expect, it } from "bun:test"
import { UpdateShareLinkInputSchema } from "./sharing"

describe("sharing inputs never reset what they omit", () => {
  it("changes only the comment setting a link update names, and nothing else", () => {
    expect(
      UpdateShareLinkInputSchema.parse({ comments: { acceptComments: false } })
    ).toEqual({ comments: { acceptComments: false } })
    // Visitors always see only their own comments, under a name.
    for (const comments of [{ visitorsSee: "all" }, { anonymousAllowed: true }])
      expect(UpdateShareLinkInputSchema.safeParse({ comments }).success).toBe(
        false
      )
  })
})
