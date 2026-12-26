import { describe, expect, it } from "bun:test"
import { mcpClientSnippet } from "@worktable/types"

const endpoint = "http://127.0.0.1:7480/mcp"
const token = "wt_test_token"

// Parse what each client consumes: formatting and explanatory prose can change.
describe("MCP client configuration", () => {
  it("emits usable JSON for each client with optional bearer authentication", () => {
    const clients = [
      "cursor",
      "opencode",
      "kilo",
      "vscode",
      "copilot",
      "antigravity",
      "devin",
      "junie",
      "zed",
      "cline",
      "warp",
      "pi",
      "droid",
      "amp",
      "kiro",
      "goose",
    ] as const
    for (const id of clients) {
      for (const bearer of [undefined, token, 'wt_quote"and\\slash']) {
        const url = `${endpoint}?label=quoted\"value`
        const parsed = JSON.parse(
          mcpClientSnippet(id, { endpoint: url, token: bearer }).body
        )
        const server =
          id === "cursor" ||
          id === "copilot" ||
          id === "antigravity" ||
          id === "devin" ||
          id === "junie" ||
          id === "cline" ||
          id === "warp" ||
          id === "pi" ||
          id === "droid" ||
          id === "kiro"
            ? parsed.mcpServers.worktable
            : id === "zed"
              ? parsed.context_servers.worktable
              : id === "amp"
                ? parsed["amp.mcpServers"].worktable
                : id === "opencode" || id === "kilo"
                  ? parsed.mcp.servers.worktable
                  : id === "vscode"
                    ? parsed.servers.worktable
                    : parsed
        // Antigravity's own key; it also reads `url`, but documents this one.
        expect(id === "antigravity" ? server.serverUrl : server.url).toBe(url)
        expect(server.headers).toEqual(
          bearer ? { Authorization: `Bearer ${bearer}` } : undefined
        )
        if (id === "vscode" || id === "copilot")
          expect(server.type).toBe("http")
        if (id === "copilot") expect(server.tools).toEqual(["*"])
        // What `devin mcp add --scope user` writes.
        if (id === "devin") expect(server.transport).toBe("http")
        // What `droid mcp add --type http` writes; Cline's own transport name.
        if (id === "droid") expect(server.type).toBe("http")
        if (id === "cline") expect(server.type).toBe("streamableHttp")
        if (id === "opencode" || id === "kilo" || id === "goose")
          expect(server.type).toBe("remote")
        if (id === "goose") expect(server.enabled).toBe(true)
        if (id === "goose") expect(server.name).toBe("worktable")
      }
    }
  })
})
