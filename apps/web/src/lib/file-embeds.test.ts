import { afterEach, describe, expect, it } from "bun:test"
import { embedSourceUrl } from "./file-embeds"

const realFetch = globalThis.fetch

describe("a Doc's embedded files", () => {
  it("load from the Doc's Space, resolved from the Doc's folder", () => {
    expect(embedSourceUrl("product", "onboarding/signup-flow", "signup-flow/error.png")).toEndWith(
      "/api/spaces/product/documents/file?path=onboarding%2Fsignup-flow%2Ferror.png"
    )
    expect(embedSourceUrl("product", "onboarding/signup-flow", "/brand/logo.svg")).toEndWith(
      "?path=brand%2Flogo.svg"
    )
    // Anything outside the Space stays as written.
    expect(embedSourceUrl("product", "a", "https://example.com/x.png")).toBe(
      "https://example.com/x.png"
    )
    expect(embedSourceUrl("product", "a", "data:image/png;base64,AAAA")).toBe(
      "data:image/png;base64,AAAA"
    )
    // With the version the Doc's page gave, the browser keeps the file.
    expect(
      embedSourceUrl("product", "onboarding/signup-flow", "signup-flow/error.png", {
        versions: { "onboarding/signup-flow/error.png": "2026-10-23T14:02:00.000Z" },
      })
    ).toEndWith("error.png&v=2026-10-23T14%3A02%3A00.000Z")
  })

  afterEach(() => {
    globalThis.fetch = realFetch
  })
})
