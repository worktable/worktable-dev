import { describe, expect, it } from "bun:test"
import {
  clientIdForAgentLabel,
  clientIdForSignInPrincipal,
  installAllowed,
  installForSignInPrincipal,
  platformForClient,
  platformForName,
  signInAgentName,
} from "./agent-platforms.ts"
import { agentConnectionPlatform } from "./agent-connections.ts"

describe("agent platforms", () => {
  it("knows an agent's platform from its client, label, or name", () => {
    expect(platformForClient("Codex")).toBe("codex")
    expect(clientIdForAgentLabel("managed:claude-code")).toBe("claude-code")
    expect(platformForName("Hermes Agent")).toBe("hermes")
    expect(platformForName("ChatGPT")).toBe("chatgpt")
    // The Gemini app signs in to Worktable Cloud as "Google".
    expect(platformForName("Google")).toBe("gemini")
    expect(platformForName("Perplexity")).toBe("perplexity")
    // An agent named for itself, with its app in brackets.
    expect(platformForName("Ada (Claude)")).toBe("claude")
    expect(platformForName("Robin (Claude Code)")).toBe("claude-code")
    expect(platformForName("Sam (my helper)")).toBe("other")
    expect(platformForName("codex@laptop")).toBe("codex")
    expect(platformForName("Claude Code Agent")).toBe("claude-code")
    expect(platformForName("Codex Agent")).toBe("codex")
    expect(platformForName("Robin (Claude Code Agent)")).toBe("claude-code")
  })

  it("knows a sign-in's app from its signed client id, not its name", () => {
    // Codex signs in for ChatGPT Desktop's own MCP servers and for Codex CLI.
    const codex = "https://chatgpt.com/oauth/codex/AbCdEf123456/client.json"
    expect(platformForClient(codex)).toBe("chatgpt-desktop")
    expect(
      platformForClient("https://chatgpt.com/oauth/GhIjKl789012/client.json")
    ).toBe("chatgpt")
    expect(
      platformForClient("https://claude.ai/oauth/claude-code-client-metadata")
    ).toBe("claude-code")
    // Only the vendor's own origin counts.
    for (const lookalike of [
      "https://chatgpt.com.example/oauth/codex/x/client.json",
      "http://chatgpt.com/oauth/codex/x/client.json",
      "client_01EXAMPLEDYNAMICREGISTRATION",
    ])
      expect(platformForClient(lookalike)).toBe("other")

    const principal = `oauth:${codex}:user_01`
    expect(clientIdForSignInPrincipal(principal)).toBe(codex)
    expect(signInAgentName(principal, "Codex")).toBe("ChatGPT Desktop")
    // Cloud marks a sign-in to a linked Worktable after the account, and a
    // coding agent at its own address carries its install before that.
    for (const linked of [
      `${principal}:w:wl_01`,
      `${principal}:d:dst_01`,
      `${principal}:i:abcdefghijklmnop`,
      `${principal}:i:abcdefghijklmnop:w:wl_01`,
    ]) {
      expect(clientIdForSignInPrincipal(linked)).toBe(codex)
      expect(signInAgentName(linked, "Codex")).toBe("ChatGPT Desktop")
    }
    expect(installForSignInPrincipal(principal)).toBeNull()
    expect(
      installForSignInPrincipal(`${principal}:i:abcdefghijklmnop:d:dst_01`)
    ).toBe("abcdefghijklmnop")
    // Coding agents are one member per install; chat apps one per person.
    expect(installAllowed(codex)).toBe(true)
    expect(
      installAllowed("https://claude.ai/oauth/claude-code-client-metadata")
    ).toBe(true)
    for (const chat of [
      "https://chatgpt.com/oauth/app_01/client.json",
      "https://claude.ai/oauth/mcp-oauth-client-metadata",
      "client_01EXAMPLEDYNAMICREGISTRATION",
      "codex",
    ])
      expect(installAllowed(chat)).toBe(false)
    // A self-registered client keeps the name it gave itself.
    expect(signInAgentName("oauth:client_01:user_01", "Cursor")).toBe("Cursor")
    // The signed id outweighs a platform recorded from the name before.
    expect(
      agentConnectionPlatform({
        platform: "codex",
        target: { kind: "mcp-client", clientId: codex },
        displayName: "Codex",
      })
    ).toBe("chatgpt-desktop")
  })

  it("does not take built-in object keys for platforms", () => {
    for (const name of ["constructor", "__proto__", "toString"]) {
      expect(platformForName(name)).toBe("other")
      expect(platformForClient(name)).toBe("other")
      expect(clientIdForAgentLabel(name)).toBeNull()
    }
  })
})
