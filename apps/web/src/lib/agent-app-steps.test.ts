import { describe, expect, it } from "bun:test"
import {
  connectCommand,
  rulesFileOf,
  waysFor,
  type AppId,
  type Place,
  type Way,
  type Where,
} from "./agent-app-steps"

const at = (place: Place, sharedHere = true): Where => ({ place, sharedHere })
const best = (app: AppId, where: Where): Way => waysFor(app, where)!.best

describe("agent app ways", () => {
  it("runs one command that connects and installs the skills, with Cloud's connector from this Worktable's release", () => {
    const pairing = best("claude-code", at("computer"))
    if (pairing.kind !== "pairing") throw new Error("expected a pairing")
    expect(
      connectCommand(pairing, {
        connectScript: "http://127.0.0.1:7480/connect.sh",
        code: "ABCDE-FGHJK",
      })
    ).toBe(
      "curl -fsSL http://127.0.0.1:7480/connect.sh | sh -s -- ABCDE-FGHJK --client claude-code"
    )
    const cloud = best("codex", at("cloud", false))
    if (cloud.kind !== "cloud-command") throw new Error("expected a command")
    const command = connectCommand(cloud, {
      mcpUrl: "https://app.worktable.cloud/api/mcp/w/wt_123",
      release: "v0.1.52-dev.529",
    })
    // Quoted, so zsh doesn't read the ? as a pattern.
    expect(command).toBe(
      "curl -fsSL 'https://app.worktable.cloud/connect.sh?release=v0.1.52-dev.529' | sh -s -- --oauth --server https://app.worktable.cloud --mcp-url 'https://app.worktable.cloud/api/mcp/w/wt_123' --client codex"
    )
    // Ticked, the command adds Worktable to the agent's rules without asking.
    expect(
      connectCommand(pairing, {
        connectScript: "http://127.0.0.1:7480/connect.sh",
        code: "ABCDE-FGHJK",
        rules: true,
      })
    ).toEndWith("--client claude-code --rules")
    expect(rulesFileOf(pairing)).toBe("~/.claude/CLAUDE.md")
    const cursor = best("cursor", at("computer"))
    if (cursor.kind !== "pairing") throw new Error("expected a pairing")
    expect(rulesFileOf(cursor)).toBeNull()
    // A build that isn't a release runs the latest connector.
    expect(
      connectCommand(cloud, {
        mcpUrl: "https://app.worktable.cloud/api/mcp",
        release: null,
      })
    ).toStartWith("curl -fsSL https://app.worktable.cloud/connect.sh | sh")
  })
})
