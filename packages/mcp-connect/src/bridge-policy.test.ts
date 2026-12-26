import { describe, expect, it } from "bun:test"
import {
  McpBridgeError,
  optionalMcpUserConfigValue,
  parseMcpBridgeEndpoint,
  sameOriginMcpFetch,
} from "./bridge-policy.ts"

describe("MCP bridge policy", () => {
  it.each([
    "not a URL",
    "file:///tmp/worktable",
    "http://user:secret@localhost/mcp",
    "http://localhost/mcp#secret",
  ])("rejects credential-unsafe endpoint %s", (endpoint) => {
    expect(() => parseMcpBridgeEndpoint(endpoint)).toThrow(McpBridgeError)
    expect(() => parseMcpBridgeEndpoint(endpoint)).toThrow(
      expect.objectContaining({ code: "BAD_ENDPOINT" })
    )
  })

  it("treats unresolved optional MCPB values as absent", () => {
    expect(optionalMcpUserConfigValue(undefined)).toBeUndefined()
    expect(optionalMcpUserConfigValue("  ")).toBeUndefined()
    expect(
      optionalMcpUserConfigValue("${user_config.access_token}")
    ).toBeUndefined()
    expect(optionalMcpUserConfigValue(" wt_live ")).toBe("wt_live")
  })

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
