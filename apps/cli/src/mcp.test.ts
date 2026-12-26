import { afterEach, describe, expect, it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createDefaultConfig, readConfig, setClientState, writeConfig } from "./config.ts";
import {
  ensureManagedToken,
  getMcpStatuses,
  removeClient,
  repairClients,
  rotateManagedToken,
  setupClients,
  setupManagedClients,
} from "./mcp.ts";
import { getWorkspaceRoot, listTokens } from "@worktable/server/runtime";
import { addAgentRules } from "@worktable/mcp-connect";

const originalEnv = { ...process.env };
const tempRoots: string[] = [];

function useTempRuntime(): string {
  const root = mkdtempSync(join(tmpdir(), "worktable-cli-mcp-"));
  tempRoots.push(root);
  process.env["HOME"] = root;
  process.env["PATH"] = join(root, "bin");
  process.env["WORKTABLE_APP_DIR"] = join(root, "app");
  process.env["WORKTABLE_WORKSPACE"] = join(root, "workspace");
  process.env["WORKTABLE_CURSOR_MCP_CONFIG"] = join(root, ".cursor", "mcp.json");
  process.env["WORKTABLE_OPENCODE_CONFIG"] = join(root, ".config", "opencode", "opencode.json");
  process.env["WORKTABLE_KILO_CONFIG"] = join(root, ".config", "kilo", "kilo.jsonc");
  process.env["WORKTABLE_COPILOT_MCP_CONFIG"] = join(root, ".copilot", "mcp-config.json");
  process.env["WORKTABLE_ANTIGRAVITY_MCP_CONFIG"] = join(root, ".gemini", "config", "mcp_config.json");
  process.env["WORKTABLE_DEVIN_MCP_CONFIG"] = join(root, ".config", "devin", "mcp_config.json");
  process.env["WORKTABLE_JUNIE_MCP_CONFIG"] = join(root, ".junie", "mcp", "mcp.json");
  process.env["WORKTABLE_ZED_SETTINGS"] = join(root, ".config", "zed", "settings.json");
  process.env["WORKTABLE_CLINE_MCP_CONFIG"] = join(root, ".cline", "data", "settings", "cline_mcp_settings.json");
  process.env["WORKTABLE_WARP_MCP_CONFIG"] = join(root, ".warp", ".mcp.json");
  process.env["WORKTABLE_PI_MCP_CONFIG"] = join(root, ".pi", "agent", "mcp.json");
  process.env["WORKTABLE_DROID_MCP_CONFIG"] = join(root, ".factory", "mcp.json");
  process.env["WORKTABLE_AMP_SETTINGS"] = join(root, ".config", "amp", "settings.json");
  process.env["WORKTABLE_KIRO_MCP_CONFIG"] = join(root, ".kiro", "settings", "mcp.json");
  process.env["WORKTABLE_CODEX_CONFIG"] = join(root, ".codex", "config.toml");
  return root;
}

afterEach(() => {
  process.env = { ...originalEnv };
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("MCP adapters", () => {
  it("takes Worktable out of the agent's rules with its connection, and nothing else", () => {
    const root = useTempRuntime();
    process.env["CODEX_HOME"] = join(root, ".codex");
    writeConfig(createDefaultConfig());
    setupClients(["codex"], true);
    const rules = join(root, ".codex", "AGENTS.md");
    writeFileSync(rules, "Use tabs.\n");
    addAgentRules("codex");
    expect(readFileSync(rules, "utf8")).toContain("<!-- worktable:start -->");

    removeClient("codex");

    expect(readFileSync(rules, "utf8")).toBe("Use tabs.\n");
  });

  it("reports drift against the canonical endpoint", () => {
    const root = useTempRuntime();
    const config = createDefaultConfig({
      service: { host: "127.0.0.1", port: 7434, startAtLogin: true },
      mcp: { endpoint: "http://127.0.0.1:7434/mcp", clients: {} },
    });
    // Set up by an earlier version, which named every entry `worktable`.
    setClientState(config, "cursor", true, "configured");
    writeConfig(config);
    const cursorConfig = join(root, ".cursor", "mcp.json");
    mkdirSync(join(root, ".cursor"), { recursive: true });
    writeFileSync(
      cursorConfig,
      JSON.stringify({ mcpServers: { worktable: { url: "http://127.0.0.1:7480/mcp" } } }, null, 2),
      { mode: 0o600 }
    );

    const status = getMcpStatuses(config).find((item) => item.id === "cursor");

    expect(status?.state).toBe("drift");
    expect(status?.configuredUrl).toBe("http://127.0.0.1:7480/mcp");
    expect(status?.expectedUrl).toBe("http://127.0.0.1:7434/mcp");
  });
});

const REACHABLE_ENDPOINT = "http://0.0.0.0:7480/mcp";

function reachableConfig() {
  return createDefaultConfig({
    service: {
      host: "0.0.0.0",
      port: 7480,
      startAtLogin: true,
      reachable: true,
    },
    mcp: { endpoint: REACHABLE_ENDPOINT, clients: {} },
  });
}

describe("token injection into agent configs", () => {
  it("injects the bearer into cursor/opencode/vscode and preserves unrelated servers", () => {
    const root = useTempRuntime();
    process.env["WORKTABLE_VSCODE_MCP_CONFIG"] = join(root, "vscode", "mcp.json");
    writeConfig(reachableConfig());
    // A pre-existing unrelated cursor server must survive injection.
    const cursorConfig = join(root, ".cursor", "mcp.json");
    mkdirSync(join(root, ".cursor"), { recursive: true });
    writeFileSync(
      cursorConfig,
      JSON.stringify({ mcpServers: { existing: { url: "http://example.test/mcp" } } }, null, 2),
      { mode: 0o600 }
    );

    setupClients(["cursor", "opencode", "vscode"], true, "wt_test_token");

    const cursor = JSON.parse(readFileSync(cursorConfig, "utf8")) as {
      mcpServers: Record<string, { url: string; headers?: Record<string, string> }>;
    };
    expect(cursor.mcpServers.existing?.url).toBe("http://example.test/mcp");
    expect(cursor.mcpServers.worktable?.headers?.Authorization).toBe("Bearer wt_test_token");

    const opencode = JSON.parse(
      readFileSync(join(root, ".config", "opencode", "opencode.json"), "utf8")
    ) as {
      mcp: { servers: Record<string, { headers?: Record<string, string> }> };
    };
    expect(opencode.mcp.servers.worktable?.headers?.Authorization).toBe("Bearer wt_test_token");

    const vscode = JSON.parse(readFileSync(join(root, "vscode", "mcp.json"), "utf8")) as {
      servers: Record<string, { headers?: Record<string, string> }>;
    };
    expect(vscode.servers.worktable?.headers?.Authorization).toBe("Bearer wt_test_token");

    // The injected config file is 0o600 (a bearer must never be world-readable).
    expect(statSync(cursorConfig).mode & 0o777).toBe(0o600);
  });

  it("repair on a reachable config preserves a WORKING bearer (re-mint, prior managed revoked)", async () => {
    const root = useTempRuntime();
    const config = reachableConfig();
    setClientState(config, "cursor", true, "configured");
    setClientState(config, "claude-code", true, "pending");
    writeConfig(config);
    const cursorConfig = join(root, ".cursor", "mcp.json");

    // repair() drives the real rotate-and-inject path on a reachable config:
    // it mints a managed token and writes the bearer into the cursor config.
    await repairClients();
    const firstHeaders = (
      JSON.parse(readFileSync(cursorConfig, "utf8")) as {
        mcpServers: Record<string, { headers?: Record<string, string> }>;
      }
    ).mcpServers.worktable?.headers?.Authorization;
    expect(firstHeaders).toMatch(/^Bearer wt_/);

    const afterFirst = (await listTokens()).filter(
      (t) => t.agent === "managed:cursor" && !t.revokedAt
    );
    expect(afterFirst).toHaveLength(1);

    // A second repair must re-mint (preserving a working bearer) and revoke the
    // prior managed token — no accumulation of live managed tokens.
    await repairClients();
    const secondHeaders = (
      JSON.parse(readFileSync(cursorConfig, "utf8")) as {
        mcpServers: Record<string, { headers?: Record<string, string> }>;
      }
    ).mcpServers.worktable?.headers?.Authorization;
    expect(secondHeaders).toMatch(/^Bearer wt_/);
    expect(secondHeaders).not.toBe(firstHeaders);

    const live = (await listTokens()).filter(
      (t) => t.agent === "managed:cursor" && !t.revokedAt
    );
    expect(live).toHaveLength(1);
    expect(readConfig().mcp.clients["claude-code"]?.state).toBe("pending");

    // The injected file stays 0o600.
    expect(statSync(cursorConfig).mode & 0o777).toBe(0o600);
  });

  it("updates every desired client before committing per-client credentials", async () => {
    const root = useTempRuntime();
    const config = reachableConfig();
    setClientState(config, "cursor", true, "configured");
    setClientState(config, "codex", true, "configured");
    writeConfig(config);
    const oldToken = await rotateManagedToken();
    setupClients(["cursor", "codex"], true, oldToken);

    const results = await setupManagedClients(["codex"], true);
    expect(results.map((result) => result.id).sort()).toEqual(["codex", "cursor"]);

    const cursor = JSON.parse(readFileSync(join(root, ".cursor", "mcp.json"), "utf8")) as {
      mcpServers: Record<string, { headers: { Authorization: string } }>;
    };
    const cursorAuth = cursor.mcpServers.worktable!.headers.Authorization;
    const codexAuth = readFileSync(join(root, ".codex", "config.toml"), "utf8").match(
      /Authorization = "([^"]+)"/
    )?.[1];
    expect(codexAuth).toBeDefined();
    expect(cursorAuth).not.toBe(codexAuth!);
    expect(cursorAuth).not.toBe(`Bearer ${oldToken}`);
    expect(codexAuth).not.toBe(`Bearer ${oldToken}`);

    const managed = (await listTokens()).filter(
      (token) =>
        token.agent === "managed" || token.agent?.startsWith("managed:")
    );
    expect(
      managed
        .filter((token) => !token.revokedAt)
        .map((token) => token.agent)
        .sort()
    ).toEqual(["managed:codex", "managed:cursor"]);
    expect(
      managed.filter((token) => token.agent === "managed" && token.revokedAt)
    ).toHaveLength(1);
  });

  it("changes only the requested client when no active shared managed token exists in this workspace", async () => {
    const root = useTempRuntime();
    writeConfig(reachableConfig());
    await setupManagedClients(["cursor"], true);
    const cursorPath = join(root, ".cursor", "mcp.json");
    const cursorBefore = readFileSync(cursorPath, "utf8");
    const cursorTokenBefore = (await listTokens()).find(
      (token) => token.agent === "managed:cursor" && !token.revokedAt
    );
    expect(cursorTokenBefore).toBeDefined();

    // An active legacy shared token in a DIFFERENT workspace must not pull in cursor here.
    const wsA = getWorkspaceRoot();
    const wsB = join(root, "other-ws");
    mkdirSync(wsB, { recursive: true });
    process.env["WORKTABLE_WORKSPACE"] = wsB;
    await rotateManagedToken();
    process.env["WORKTABLE_WORKSPACE"] = wsA;

    const results = await setupManagedClients(["codex"], true);
    expect(results.map((result) => result.id)).toEqual(["codex"]);
    expect(readFileSync(cursorPath, "utf8")).toBe(cursorBefore);

    const activeHere = (await listTokens()).filter(
      (token) => token.workspace === wsA && !token.revokedAt
    );
    expect(activeHere.map((token) => token.agent).sort()).toEqual([
      "managed:codex",
      "managed:cursor",
    ]);
    expect(
      activeHere.find((token) => token.agent === "managed:cursor")?.id
    ).toBe(cursorTokenBefore!.id);
  });

  it("restores client bytes and preserves the old token after a malformed unrelated setting", async () => {
    const root = useTempRuntime();
    const config = reachableConfig();
    setClientState(config, "cursor", true, "configured");
    setClientState(config, "codex", true, "configured");
    writeConfig(config);
    const oldToken = await rotateManagedToken();

    const cursorPath = join(root, ".cursor", "mcp.json");
    mkdirSync(join(root, ".cursor"), { recursive: true });
    writeFileSync(
      cursorPath,
      JSON.stringify(
        {
          mcpServers: {
            worktable: {
              url: "http://127.0.0.1:7480/mcp",
              headers: { Authorization: `Bearer ${oldToken}` },
            },
          },
        },
        null,
        2
      ) + "\n",
      { mode: 0o600 }
    );
    const codexPath = join(root, ".codex", "config.toml");
    mkdirSync(join(root, ".codex"), { recursive: true });
    writeFileSync(
      codexPath,
      "broken = [\n\n[mcp_servers.worktable]\n" +
        'url = "http://127.0.0.1:7480/mcp"\n' +
        `http_headers = { Authorization = "Bearer ${oldToken}" }\n`,
      { mode: 0o600 }
    );
    const cursorBefore = readFileSync(cursorPath);
    const codexBefore = readFileSync(codexPath);

    await expect(setupManagedClients(["cursor", "codex"], true)).rejects.toThrow(
      /Your agents. old tokens still work/
    );
    expect(readFileSync(cursorPath)).toEqual(cursorBefore);
    expect(readFileSync(codexPath)).toEqual(codexBefore);

    const managed = (await listTokens()).filter(
      (token) =>
        token.agent === "managed" || token.agent?.startsWith("managed:")
    );
    expect(
      managed
        .filter((token) => !token.revokedAt)
        .map((token) => token.agent)
    ).toEqual(["managed"]);
    expect(
      managed.filter(
        (token) => token.agent?.startsWith("managed:") && token.revokedAt
      )
    ).toHaveLength(2);
  });

  it("ensureManagedToken mints a fresh token when the only managed token is bound to a different workspace", async () => {
    const root = useTempRuntime();
    // Mint a managed token bound to workspace A (the default useTempRuntime ws).
    await rotateManagedToken();
    const wsA = getWorkspaceRoot();
    const activeA = (await listTokens()).filter((t) => t.agent === "managed" && !t.revokedAt);
    expect(activeA).toHaveLength(1);
    expect(activeA[0]?.workspace).toBe(wsA);

    // Point at a different workspace: the A-bound token is invalid here (verifyToken
    // keys on getWorkspaceRoot), so ensureManagedToken must mint a token for B
    // rather than treat the stale A token as "present" and leave MCP clients 401ing.
    process.env["WORKTABLE_WORKSPACE"] = join(root, "workspace-b");
    const wsB = getWorkspaceRoot();
    expect(wsB).not.toBe(wsA);
    await ensureManagedToken();
    const activeForB = (await listTokens()).filter(
      (t) => t.agent === "managed" && !t.revokedAt && t.workspace === wsB
    );
    expect(activeForB).toHaveLength(1);
  });
});
