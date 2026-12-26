import { describe, expect, it } from "bun:test"
import { renderThreadLinkHref } from "./thread-links"

describe("thread links", () => {
  it("moves agent-local Worktable URLs onto the reader's current origin", () => {
    expect(
      renderThreadLinkHref(
        "product-manager",
        "http://127.0.0.1:7432/spaces/product-manager/docs/vision?view=full#north-star",
        ["http://127.0.0.1:7432"]
      )
    ).toBe("/spaces/product-manager/documents/vision?view=full#north-star")
    expect(
      renderThreadLinkHref(
        "product-manager",
        "http://127.0.0.1:7432/spaces/product-manager/documents/vision#north-star",
        ["http://127.0.0.1:7432"]
      )
    ).toBe("/spaces/product-manager/documents/vision#north-star")
  })

  it("leaves external and other-Space links untouched", () => {
    expect(
      renderThreadLinkHref("product", "https://example.com/reference")
    ).toBe("https://example.com/reference")
    expect(
      renderThreadLinkHref(
        "product",
        "https://worktable.example/spaces/research/docs/notes"
      )
    ).toBe("https://worktable.example/spaces/research/docs/notes")
    expect(
      renderThreadLinkHref(
        "product",
        "https://example.com/spaces/product/docs/reference",
        ["https://worktable.example"]
      )
    ).toBe("https://example.com/spaces/product/docs/reference")
  })
})
