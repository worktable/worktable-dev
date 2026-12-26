import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { CLIENT_CONFIG_ENV_KEYS } from "@worktable/mcp-connect"
import { desktopAgentEnvironment } from "./desktop-agent.ts"
import type { DesktopLabManifest } from "./desktop.ts"

function manifest(name: string, pid: number | null = 42): DesktopLabManifest {
  const root = join("/tmp", name)
  return {
    schemaVersion: 2,
    kind: "worktable.desktop-lab",
    name,
    owner: "tester",
    createdAt: "2026-07-16T00:00:00.000Z",
    expiresAt: "2026-07-16T02:00:00.000Z",
    sourceCommit: "abc",
    inputFingerprint: "fingerprint",
    keep: false,
    paths: {
      root,
      home: join(root, "home"),
      appData: join(root, "desktop-app-data"),
      workspaces: join(root, "workspaces"),
      defaultWorkspace: join(root, "home", "Worktable"),
      stdoutLog: join(root, "stdout.log"),
      stderrLog: join(root, "stderr.log"),
      guide: join(root, "guide.md"),
      agentWorkdir: join(root, "agent-workdir"),
      agentSessions: join(root, "agent-sessions"),
      mcpReview: join(root, "agent-workdir", "MCP_REVIEW.md"),
    },
    pid,
    status: pid ? "running" : "stopped",
  }
}

describe("Desktop lab agent launcher", () => {
  test("never inherits a variable that points a client at the real profile", () => {
    const run = manifest("isolated")
    const environment = desktopAgentEnvironment(
      run,
      Object.fromEntries(
        CLIENT_CONFIG_ENV_KEYS.map((key) => [key, `/Users/real/${key}`])
      )
    )
    for (const key of CLIENT_CONFIG_ENV_KEYS)
      expect(environment[key] ?? run.paths.home).toStartWith(run.paths.home)
  })
})
