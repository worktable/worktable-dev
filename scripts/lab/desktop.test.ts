import { describe, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CLIENT_CONFIG_ENV_KEYS } from "@worktable/mcp-connect"
import {
  desktopEnvironment,
  removeOwnedDesktopLabs,
  type DesktopLabManifest,
  type DesktopLabPaths,
} from "./desktop.ts"

function paths(root: string): DesktopLabPaths {
  return {
    root,
    home: join(root, "home"),
    appData: join(root, "desktop-app-data"),
    workspaces: join(root, "workspaces"),
    defaultWorkspace: join(root, "home", "Worktable"),
    stdoutLog: join(root, "desktop.stdout.log"),
    stderrLog: join(root, "desktop.stderr.log"),
    guide: join(root, "WORKTABLE_DESKTOP_LAB.txt"),
  }
}

function writeRun(
  base: string,
  name: string,
  owner: string,
  overrides: Partial<DesktopLabManifest> = {}
): string {
  const root = join(base, name)
  mkdirSync(root, { recursive: true })
  const manifest: DesktopLabManifest = {
    schemaVersion: 1,
    kind: "worktable.desktop-lab",
    name,
    owner,
    createdAt: "2026-07-16T00:00:00.000Z",
    expiresAt: "2026-07-16T02:00:00.000Z",
    sourceCommit: "abc",
    inputFingerprint: "fingerprint",
    paths: paths(root),
    pid: null,
    status: "stopped",
    ...overrides,
  }
  writeFileSync(
    join(root, ".worktable-desktop-lab.json"),
    `${JSON.stringify(manifest)}\n`
  )
  return root
}

describe("Desktop manual lab", () => {
  test("isolates every Desktop path authority and drops ambient overrides", () => {
    const root = "/tmp/worktable-desktop-test"
    const value = desktopEnvironment(paths(root), {
      HOME: "/Users/real",
      WORKTABLE_DESKTOP_WORKSPACE: "/Users/real/Worktable",
      WORKTABLE_DESKTOP_PORT: "1234",
      WORKTABLE_DESKTOP_PREVIEW_PROVIDERS: "1",
      WORKTABLE_DESKTOP_ALLOW_MULTIPLE_INSTANCES: "0",
      WORKTABLE_WORKSPACE: "/Users/real/Worktable",
      WORKTABLE_APP_DIR: "/Users/real/.worktable",
      WORKTABLE_CODEX_CONFIG: "/Users/real/.codex/config.toml",
      WORKTABLE_CURSOR_MCP_CONFIG: "/Users/real/.cursor/mcp.json",
      WORKTABLE_OPENCODE_CONFIG: "/Users/real/.config/opencode/opencode.json",
      WORKTABLE_VSCODE_MCP_CONFIG: "/Users/real/Library/Code/mcp.json",
      ...Object.fromEntries(
        CLIENT_CONFIG_ENV_KEYS.map((key) => [key, `/Users/real/${key}`])
      ),
      ANTHROPIC_API_KEY: "anthropic-secret",
      CLAUDE_CODE_OAUTH_TOKEN: "claude-secret",
      OPENAI_API_KEY: "openai-secret",
      CLAUDE_CONFIG_DIR: "/Users/real/.claude",
      CODEX_HOME: "/Users/real/.codex",
      HOST: "0.0.0.0",
      PORT: "7432",
      SAFE_VALUE: "preserved",
    })
    expect(value.HOME).toBe(join(root, "home"))
    expect(value.WORKTABLE_DESKTOP_APP_DIR).toBe(join(root, "desktop-app-data"))
    expect(value.WORKTABLE_DESKTOP_LOCAL_APP_DIR).toBe(
      join(root, "local-app-data")
    )
    expect(value.XDG_CONFIG_HOME).toStartWith(join(root, "home"))
    expect(value.WORKTABLE_DESKTOP_ALLOW_MULTIPLE_INSTANCES).toBe("1")
    expect(value.SAFE_VALUE).toBe("preserved")
    expect(value.WORKTABLE_DESKTOP_ALLOW_MULTIPLE_INSTANCES).toBe("1")
    for (const key of [
      ...CLIENT_CONFIG_ENV_KEYS,
      "WORKTABLE_DESKTOP_WORKSPACE",
      "WORKTABLE_DESKTOP_PORT",
      "WORKTABLE_DESKTOP_PREVIEW_PROVIDERS",
      "WORKTABLE_WORKSPACE",
      "WORKTABLE_APP_DIR",
      "WORKTABLE_CODEX_CONFIG",
      "WORKTABLE_CURSOR_MCP_CONFIG",
      "WORKTABLE_OPENCODE_CONFIG",
      "WORKTABLE_VSCODE_MCP_CONFIG",
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "OPENAI_API_KEY",
      "CLAUDE_CONFIG_DIR",
      "CODEX_HOME",
      "HOST",
      "PORT",
    ])
      expect(value[key]).toBeUndefined()
  })

  test("cleanup removes only inactive owned manifests", () => {
    const base = mkdtempSync(join(tmpdir(), "worktable-desktop-clean-test-"))
    const owned = writeRun(base, "owned", "owner")
    const active = writeRun(base, "active", "owner", { pid: 42 })
    const portActive = writeRun(base, "port-active", "owner", { port: 17432 })
    const discoveredPort = writeRun(base, "discovered-port", "owner")
    mkdirSync(paths(discoveredPort).appData, { recursive: true })
    writeFileSync(
      join(paths(discoveredPort).appData, "desktop-port"),
      "17433\n"
    )
    const foreign = writeRun(base, "foreign", "someone-else")
    const invalid = join(base, "invalid")
    mkdirSync(invalid)
    writeFileSync(join(invalid, "note"), "not a lab")
    const symlink = join(base, "link")
    symlinkSync(owned, symlink)
    try {
      const preview = removeOwnedDesktopLabs({
        dryRun: true,
        base,
        owner: "owner",
        pidIsActive: () => true,
        portIsActive: () => true,
      })
      expect(preview.removed).toEqual([owned])
      expect(preview.running).toEqual([active, discoveredPort, portActive])
      expect(preview.ignored).toEqual([foreign, invalid, symlink])
      expect(
        readFileSync(join(owned, ".worktable-desktop-lab.json"), "utf8")
      ).toContain("worktable.desktop-lab")

      const removed = removeOwnedDesktopLabs({
        base,
        owner: "owner",
        pidIsActive: () => true,
        portIsActive: () => true,
      })
      expect(removed.removed).toEqual([owned])
      expect(existsSync(owned)).toBeFalse()
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
