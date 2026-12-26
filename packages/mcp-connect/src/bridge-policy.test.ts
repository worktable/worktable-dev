import { describe, expect, it } from "bun:test"
import { sameOriginMcpFetch } from "./bridge-policy.ts"

describe("MCP bridge policy", () => {
  it("refuses cross-origin requests and redirect responses before forwarding credentials", async () => {
    const crossOrigin = sameOriginMcpFetch(
      "https://worktable.example",
      async () => new Response(null, { status: 200 })
    )
    await expect(
      crossOrigin("https://foreign.example/mcp", {})
    ).rejects.toMatchObject({ code: "REDIRECT_REFUSED" })

    const redirected = sameOriginMcpFetch(
      "https://worktable.example",
      async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://foreign.example/mcp" },
        })
    )
    await expect(
      redirected("https://worktable.example/mcp", {})
    ).rejects.toMatchObject({ code: "REDIRECT_REFUSED" })
  })
})
