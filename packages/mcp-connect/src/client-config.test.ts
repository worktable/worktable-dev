import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  captureClientConfigMutation,
  codexPath,
  detectClient,
  installClient,
  namedEntry,
  preflightClient,
  readCodexAuth,
  readCodexConfigError,
  readCodexUrl,
  removeCodex,
  restoreClientConfig,
  turnOnAccountWorktable,
  validateClientConfigSnapshot,
} from "./client-config.ts";
import { parse as parseJsonc } from "jsonc-parser";
import { parseConnectorArgs } from "./connector.ts";

const originalEnv = { ...process.env };
const tempRoots: string[] = [];

function useTempRuntime(): string {
  const root = mkdtempSync(join(tmpdir(), "worktable-mcp-connect-"));
  tempRoots.push(root);
  process.env["HOME"] = root;
  process.env["PATH"] = join(root, "bin"); // no claude/codex/etc on PATH
  process.env["CLAUDE_CONFIG_DIR"] = root;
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
  process.env["WORKTABLE_VSCODE_MCP_CONFIG"] = join(root, "vscode", "mcp.json");
  return root;
}

function installFakeClaude(root: string, scope: "Local" | "Project" | "User" | null): void {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(Bun.which("sh")!, join(bin, "sh"));
  const executable = join(bin, "claude");
  const response = scope
    ? `printf '%s\\n' 'worktable:' '  Scope: ${scope} config'\nexit 0`
    : `printf '%s\\n' 'No MCP server named "worktable".' >&2\nexit 1`;
  writeFileSync(
    executable,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> "$CLAUDE_CONFIG_DIR/argv.log"\nif [ "$1" = "mcp" ] && [ "$2" = "get" ] && [ "$3" = "worktable" ]; then\n  ${response.replace(/\n/g, "\n  ")}\nfi\n` +
      // Adding writes the user's servers, as Claude Code does.
      `if [ "$1" = "mcp" ] && [ "$2" = "add" ]; then\n  printf '{"mcpServers":{"worktable":{}}}\\n' > "$CLAUDE_CONFIG_DIR/.claude.json"\n  exit 0\nfi\nexit 2\n`
  );
  chmodSync(executable, 0o755);
  process.env["WORKTABLE_CLAUDE_COMMAND"] = executable;
}

afterEach(() => {
  process.env = { ...originalEnv };
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const TARGET = { endpoint: "https://wt.example.com/mcp", token: "wt_x_y" };

describe("detectClient", () => {
  it("finds Cline where CLINE_DIR moved it, even before its data folder exists", () => {
    const root = useTempRuntime();
    const moved = join(root, "custom-cline");
    process.env["CLINE_DIR"] = moved;
    expect(detectClient("cline")).toBe(false);
    mkdirSync(moved, { recursive: true });
    expect(detectClient("cline")).toBe(true);
  });
});

describe("codexPath", () => {
  it("prefers the Worktable-specific override over CODEX_HOME", () => {
    const root = useTempRuntime();
    const override = process.env["WORKTABLE_CODEX_CONFIG"]!;
    process.env["CODEX_HOME"] = join(root, "isolated-codex-home");

    expect(codexPath()).toBe(override);
  });

  it("uses CODEX_HOME when no Worktable-specific override is set", () => {
    const root = useTempRuntime();
    delete process.env["WORKTABLE_CODEX_CONFIG"];
    process.env["CODEX_HOME"] = join(root, "isolated-codex-home");

    expect(codexPath()).toBe(join(root, "isolated-codex-home", "config.toml"));
  });

  it("falls back to the default config under the user home", () => {
    useTempRuntime();
    delete process.env["WORKTABLE_CODEX_CONFIG"];
    delete process.env["CODEX_HOME"];

    expect(codexPath()).toBe(join(homedir(), ".codex", "config.toml"));
  });
});

describe("installClient", () => {
  it("writes cursor config with bearer, preserving unrelated servers, mode 0600", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CURSOR_MCP_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ mcpServers: { other: { url: "http://other" } } }));

    const outcome = installClient("cursor", TARGET);
    expect(outcome.ok).toBe(true);
    expect(outcome.configPath).toBe(path);

    const config = JSON.parse(readFileSync(path, "utf8")) as {
      mcpServers: Record<string, { url: string; headers?: Record<string, string> }>;
    };
    expect(config.mcpServers["other"]!.url).toBe("http://other");
    expect(config.mcpServers["worktable"]!.url).toBe(TARGET.endpoint);
    expect(config.mcpServers["worktable"]!.headers!["Authorization"]).toBe("Bearer wt_x_y");
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it("edits a commented Kilo config in place, keeping its comments and settings", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_KILO_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    const original = `{
  // My model
  "model": "kilo/auto",
  "mcp": {
    "servers": {
      "other": { "type": "remote", "url": "http://other" }, // keep me
    },
  },
}
`;
    writeFileSync(path, original);

    expect(preflightClient("kilo", { replace: false }).ok).toBe(true);
    expect(installClient("kilo", TARGET).ok).toBe(true);

    const text = readFileSync(path, "utf8");
    expect(text).toContain("// My model");
    expect(text).toContain("// keep me");
    const config = parseJsonc(text) as {
      model: string;
      mcp: { servers: Record<string, { url: string }> };
    };
    expect(config.model).toBe("kilo/auto");
    expect(config.mcp.servers["other"]!.url).toBe("http://other");
    expect(config.mcp.servers["worktable"]!.url).toBe(TARGET.endpoint);
  });

  it("writes the codex TOML block and preserves other sections", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `[profile]\nmodel = "o4"\n`);

    const outcome = installClient("codex", TARGET);
    expect(outcome.ok).toBe(true);

    const text = readFileSync(path, "utf8");
    expect(text).toContain(`[profile]\nmodel = "o4"`);
    expect(text).toContain(`[mcp_servers.worktable]\nurl = "${TARGET.endpoint}"`);
    expect(text).toContain(`http_headers = { Authorization = "Bearer wt_x_y" }`);
  });

  it("writes Codex config under CODEX_HOME when no Worktable override is set", () => {
    const root = useTempRuntime();
    delete process.env["WORKTABLE_CODEX_CONFIG"];
    process.env["CODEX_HOME"] = join(root, "isolated-codex-home");
    const path = join(process.env["CODEX_HOME"]!, "config.toml");

    const outcome = installClient("codex", TARGET);

    expect(outcome.ok).toBe(true);
    expect(outcome.configPath).toBe(path);
    expect(readFileSync(path, "utf8")).toContain(`[mcp_servers.worktable]\nurl = "${TARGET.endpoint}"`);
  });

  it("fails claude-code cleanly when the CLI is absent", () => {
    useTempRuntime();
    const outcome = installClient("claude-code", TARGET);
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("Claude Code CLI not found");
  });

  it("returns a failed outcome instead of throwing when the config path is unwritable", () => {
    const root = useTempRuntime();
    // Parent "directory" is a FILE, so mkdir/write must fail.
    writeFileSync(join(root, "blocker"), "");
    process.env["WORKTABLE_CODEX_CONFIG"] = join(root, "blocker", "config.toml");

    const outcome = installClient("codex", TARGET);
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toBeDefined();
  });

  it("edits a settings file with comments in place, keeping everything but the worktable entry", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_ZED_SETTINGS"]!;
    mkdirSync(dirname(path), { recursive: true });
    const settings = [
      "// Zed settings",
      "{",
      '  "theme": "One Dark", // keep me',
      '  "context_servers": {',
      '    "worktable": { "url": "https://wt.example.com/mcp" },',
      '    "other": { "url": "http://other" },',
      "  },",
      "}",
      "",
    ].join("\n");
    writeFileSync(path, settings);

    // The connector reads it as the client does, and finds this Worktable's entry.
    expect(preflightClient("zed", { replace: false, target: TARGET }).entry).toBe("worktable");
    expect(installClient("zed", TARGET).ok).toBe(true);

    const text = readFileSync(path, "utf8");
    expect(text).toStartWith("// Zed settings\n{\n  \"theme\": \"One Dark\", // keep me\n");
    expect(text).toContain('"other": { "url": "http://other" }');
    expect(text.match(/"worktable"/g)).toHaveLength(1);
    expect(text).toContain('"Authorization": "Bearer wt_x_y"');

    // Amp keeps its servers under one dotted key in a new file.
    expect(installClient("amp", TARGET).ok).toBe(true);
    expect(JSON.parse(readFileSync(process.env["WORKTABLE_AMP_SETTINGS"]!, "utf8"))).toEqual({
      "amp.mcpServers": { worktable: { url: TARGET.endpoint, headers: { Authorization: "Bearer wt_x_y" } } },
    });
  });

  it("connector preflight leaves malformed JSON byte-for-byte unchanged", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CURSOR_MCP_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    const corrupt = Buffer.from("{ definitely not json\n");
    writeFileSync(path, corrupt);

    const outcome = preflightClient("cursor", { replace: true });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("not valid JSON");
    expect(readFileSync(path)).toEqual(corrupt);
  });

  it("treats 0-byte and whitespace-only JSON config files as empty objects", () => {
    useTempRuntime();
    const cursorPath = process.env["WORKTABLE_CURSOR_MCP_CONFIG"]!;
    mkdirSync(dirname(cursorPath), { recursive: true });
    writeFileSync(cursorPath, "");

    expect(preflightClient("cursor", { replace: true }).ok).toBe(true);
    expect(installClient("cursor", TARGET).ok).toBe(true);
    expect(JSON.parse(readFileSync(cursorPath, "utf8"))).toEqual({
      mcpServers: {
        worktable: {
          url: TARGET.endpoint,
          headers: { Authorization: `Bearer ${TARGET.token}` },
        },
      },
    });

    const opencodePath = process.env["WORKTABLE_OPENCODE_CONFIG"]!;
    mkdirSync(dirname(opencodePath), { recursive: true });
    writeFileSync(opencodePath, "   \n\t\n");

    expect(preflightClient("opencode", { replace: true }).ok).toBe(true);
    expect(installClient("opencode", TARGET).ok).toBe(true);
    expect(JSON.parse(readFileSync(opencodePath, "utf8"))).toEqual({
      mcp: {
        servers: {
          worktable: {
            type: "remote",
            url: TARGET.endpoint,
            headers: { Authorization: `Bearer ${TARGET.token}` },
          },
        },
      },
    });
  });

  it("treats the same tokenless entry as done, but not when a key is still to come", () => {
    useTempRuntime();
    const endpoint = "http://127.0.0.1:7999/mcp";
    expect(installClient("cursor", { endpoint }).ok).toBe(true);

    expect(preflightClient("cursor", { replace: false, target: { endpoint } }).unchanged).toBe(true);
    // Pairing redeems its key after preflight: the entry still needs it.
    const pairing = preflightClient("cursor", {
      replace: false,
      target: { endpoint, tokenPending: true },
    });
    expect(pairing.ok).toBe(true);
    expect(pairing.unchanged).toBeUndefined();
    expect(pairing.keepEntry).toBeUndefined();
  });
});

const PRODUCTION_APP = "asdk_app_6ac4b8759d30819186ae134d52d04610";
const STAGING_APP = "asdk_app_6adc980e36f881919f2c957e7780cdfd";

describe("the account's Worktable in a coding agent", () => {
  it("turns the ChatGPT account's Worktable off in Codex, and back on only what it turned off", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "[apps.someone_elses_app]\nenabled = false\n");

    const outcome = installClient("codex", TARGET);
    expect(outcome.turnedOff).toEqual([PRODUCTION_APP]);
    const text = readFileSync(path, "utf8");
    expect(text).toContain(`[apps.${PRODUCTION_APP}]\nenabled = false`);
    expect(text).not.toContain(STAGING_APP);
    expect(readCodexConfigError(path)).toBeUndefined();

    turnOnAccountWorktable("codex", outcome.turnedOff!);
    const restored = readFileSync(path, "utf8");
    expect(restored).not.toContain(PRODUCTION_APP);
    expect(restored).toContain("[apps.someone_elses_app]\nenabled = false");
    expect(readCodexUrl(path)).toBe(TARGET.endpoint);

    // A staging Worktable turns off staging's app too, even one the person turned on.
    writeFileSync(path, `[apps.${STAGING_APP}]\nenabled = true\n`);
    const staging = installClient("codex", { endpoint: "https://staging.app.worktable.cloud/api/mcp/w/abc" });
    expect(staging.turnedOff).toEqual([PRODUCTION_APP, STAGING_APP]);
    expect(readFileSync(path, "utf8")).toContain(`[apps.${STAGING_APP}]\nenabled = false`);
    // Running again finds nothing more to turn off.
    expect(installClient("codex", { endpoint: "https://staging.app.worktable.cloud/api/mcp/w/abc" }).turnedOff).toBeUndefined();
  });

  it("denies only the claude.ai Worktable connector, and a failed setup restores both of Claude Code's files", () => {
    const root = useTempRuntime();
    installFakeClaude(root, null);
    const settings = join(root, "settings.json");
    const original = Buffer.from(
      JSON.stringify({ permissions: { allow: ["Bash(ls)"] }, deniedMcpServers: [{ serverName: "mine" }] }, null, 2) +
        "\n"
    );
    writeFileSync(settings, original);

    const checked = preflightClient("claude-code", { replace: false });
    expect(checked.ok).toBe(true);
    const outcome = installClient("claude-code", TARGET);
    expect(outcome.ok).toBe(true);
    expect(outcome.turnedOff).toEqual(["claude.ai Worktable"]);
    const written = JSON.parse(readFileSync(settings, "utf8"));
    expect(written.permissions).toEqual({ allow: ["Bash(ls)"] });
    expect(written.deniedMcpServers).toEqual([{ serverName: "mine" }, { serverName: "claude.ai Worktable" }]);
    // The key reaches Claude Code's config, never its command line.
    expect(JSON.parse(readFileSync(join(root, ".claude.json"), "utf8")).mcpServers.worktable.headers).toEqual({
      Authorization: `Bearer ${TARGET.token}`,
    });
    expect(readFileSync(join(root, "argv.log"), "utf8")).not.toContain(TARGET.token);
    expect(statSync(join(root, ".claude.json")).mode & 0o777).toBe(0o600);

    expect(captureClientConfigMutation(checked.snapshot!).ok).toBe(true);
    expect(restoreClientConfig(checked.snapshot!).ok).toBe(true);
    expect(readFileSync(settings)).toEqual(original);
    expect(existsSync(join(root, ".claude.json"))).toBe(false);

    // Disconnecting takes away Worktable's entry and leaves the person's.
    installClient("claude-code", TARGET);
    turnOnAccountWorktable("claude-code", ["claude.ai Worktable"]);
    expect(JSON.parse(readFileSync(settings, "utf8")).deniedMcpServers).toEqual([{ serverName: "mine" }]);
  });

  it("blocks Claude Code when its settings aren't JSON, leaving them as they are", () => {
    const root = useTempRuntime();
    installFakeClaude(root, null);
    const settings = join(root, "settings.json");
    writeFileSync(settings, "{nope");

    const checked = preflightClient("claude-code", { replace: false });
    expect(checked.ok).toBe(false);
    expect(checked.message).toContain("is not valid JSON");
    expect(readFileSync(settings, "utf8")).toBe("{nope");
  });
});

describe("connector config transaction", () => {
  it("gives another Worktable its own entry, and finds a Worktable's own entry again by its address", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CURSOR_MCP_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    const first = { url: "https://old.test/mcp" };
    // Someone's own server already has the name this Worktable would take.
    const theirs = { url: "https://theirs.test/mcp" };
    writeFileSync(path, JSON.stringify({ mcpServers: { worktable: first, "worktable-acme": theirs } }));
    const acme = { ...TARGET, name: "Acme" };

    const added = preflightClient("cursor", { replace: false, target: acme });
    expect(added).toMatchObject({ ok: true, existing: false, entry: "worktable-acme-2" });
    expect(installClient("cursor", acme, { entry: added.entry! })).toMatchObject({ ok: true, entry: "worktable-acme-2" });
    expect(JSON.parse(readFileSync(path, "utf8")).mcpServers).toEqual({
      worktable: first,
      "worktable-acme": theirs,
      "worktable-acme-2": { url: TARGET.endpoint, headers: { Authorization: "Bearer wt_x_y" } },
    });

    // Renamed since, it is still the same Worktable.
    expect(preflightClient("cursor", { replace: false, target: { ...TARGET, name: "Renamed" } })).toMatchObject({
      existing: true,
      entry: "worktable-acme-2",
    });
  });

  it("names an entry after its Worktable in a short, plain form", () => {
    expect(namedEntry("Café Équipe")).toBe("worktable-cafe-equipe");
    expect(namedEntry("Worktable Team")).toBe("worktable-team");
    expect(namedEntry("A very long Worktable name that keeps going")).toBe("worktable-a-very-long-worktable-na");
    expect(namedEntry("!!!")).toBeUndefined();
  });

  it("counts an OpenCode entry an earlier version wrote directly under mcp", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_OPENCODE_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      JSON.stringify({ mcp: { worktable: { type: "remote", url: "https://old.test/mcp", enabled: true } } })
    );

    expect(preflightClient("opencode", { replace: false, target: { ...TARGET, name: "Acme" } }).entry).toBe(
      "worktable-acme"
    );
  });

  it("blocks a higher-priority Claude scope even when replacing the user entry", () => {
    const root = useTempRuntime();
    installFakeClaude(root, "Local");
    const path = join(root, ".claude.json");
    const original = Buffer.from(
      JSON.stringify({
        mcpServers: {
          worktable: { type: "http", url: "https://old.test/mcp" },
        },
      }) + "\n"
    );
    writeFileSync(path, original);

    const checked = preflightClient("claude-code", { replace: true });
    expect(checked.ok).toBe(false);
    expect(checked.existing).toBe(true);
    expect(checked.message).toContain("higher-priority local or project");
    expect(readFileSync(path)).toEqual(original);
  });

  it("allows Claude preflight when its CLI reports no scoped Worktable server", () => {
    const root = useTempRuntime();
    installFakeClaude(root, null);

    const checked = preflightClient("claude-code", { replace: false });
    expect(checked.ok).toBe(true);
    expect(checked.existing).toBe(false);
  });

  it("detects and replaces one Codex entry in a CRLF config", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '[profile]\r\nmodel = "o4"\r\n\r\n[mcp_servers.worktable]\r\nurl = "https://old.test/mcp"\r\n');

    const allowed = preflightClient("codex", { replace: true });
    expect(allowed).toMatchObject({ ok: true, existing: true });
    expect(installClient("codex", TARGET, { entry: "worktable" }).ok).toBe(true);
    const written = readFileSync(path, "utf8");
    expect(written.match(/\[mcp_servers\.worktable\]/g)).toHaveLength(1);
    expect(written).toContain(`url = "${TARGET.endpoint}"`);
  });

  it("detects, replaces, reads, and removes a quoted Codex Worktable table", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      '[mcp_servers."worktable"]\nurl = "https://old.test/mcp"\nhttp_headers = { Authorization = "Bearer old" }\n\n[profile]\nmodel = "o4"\n'
    );

    expect(readCodexUrl(path)).toBe("https://old.test/mcp");
    expect(readCodexAuth(path)).toBe(true);
    const allowed = preflightClient("codex", { replace: true });
    expect(allowed.ok).toBe(true);
    expect(allowed.existing).toBe(true);
    expect(installClient("codex", TARGET, { entry: "worktable" }).ok).toBe(true);
    const written = readFileSync(path, "utf8");
    expect(written).not.toContain('[mcp_servers."worktable"]');
    expect(written.match(/\[mcp_servers\.worktable\]/g)).toHaveLength(1);
    expect(written).toContain('[profile]\nmodel = "o4"');
    expect(readCodexUrl(path)).toBe(TARGET.endpoint);
    expect(readCodexAuth(path)).toBe(true);

    removeCodex(path);
    expect(readCodexUrl(path)).toBeUndefined();
    expect(readFileSync(path, "utf8")).toContain('[profile]\nmodel = "o4"');
  });

  it("repairs the duplicate inline and nested Codex headers from the live incident", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      '[profile]\nmodel = "o4"\n\n' +
        "[mcp_servers.worktable]\n" +
        'url = "https://old.test/mcp"\n' +
        'http_headers = { Authorization = "Bearer wt_new_secret" }\n' +
        "[mcp_servers.worktable.http_headers]\n" +
        'Authorization = "Bearer wt_old_secret"\n\n' +
        '[mcp_servers.other]\nurl = "https://other.test/mcp"\n'
    );

    const error = readCodexConfigError(path);
    expect(error).toBeDefined();
    expect(error).not.toContain("wt_new_secret");
    expect(error).not.toContain("wt_old_secret");
    expect(error).not.toContain("new_secret");
    expect(error).not.toContain("old_secret");

    // Reconnecting the same address finds that entry even though Codex can't
    // parse the file, rather than adding a second one beside it.
    const reconnect = preflightClient("codex", {
      replace: false,
      target: { endpoint: "https://old.test/mcp", tokenPending: true },
    });
    expect(reconnect.ok).toBe(true);
    expect(reconnect.entry).toBe("worktable");

    const installed = installClient("codex", TARGET, { entry: "worktable" });
    expect(installed.ok).toBe(true);
    expect(readCodexConfigError(path)).toBeUndefined();
    expect(readCodexUrl(path)).toBe(TARGET.endpoint);
    expect(readCodexAuth(path)).toBe(true);

    const written = readFileSync(path, "utf8");
    expect(written.match(/\[mcp_servers\.worktable\]/g)).toHaveLength(1);
    expect(written).not.toContain("[mcp_servers.worktable.http_headers]");
    expect(written).not.toContain("wt_old_secret");
    expect(written).toContain('[mcp_servers.other]\nurl = "https://other.test/mcp"');
    expect(written).toContain('[profile]\nmodel = "o4"');
  });

  it("detects parsed inline Codex entries and refuses an unsafe rewrite or removal", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    const original =
      '[mcp_servers]\nworktable = { url = "https://old.test/mcp", http_headers = { Authorization = "Bearer old" } }\n';
    writeFileSync(path, original);

    expect(readCodexUrl(path)).toBe("https://old.test/mcp");
    expect(readCodexAuth(path)).toBe(true);
    const allowed = preflightClient("codex", { replace: true });
    expect(allowed.ok).toBe(true);
    expect(allowed.existing).toBe(true);
    expect(installClient("codex", TARGET, { entry: "worktable" }).ok).toBe(false);
    expect(() => removeCodex(path)).toThrow(/outside a removable TOML table/);
    expect(readFileSync(path, "utf8")).toBe(original);
  });

  it("redacts a complete underscored bearer from Codex parser errors", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      '[mcp_servers.worktable]\nhttp_headers = { Authorization = "Bearer wt_abc123_secret_value" BAD }\n'
    );

    const error = readCodexConfigError(path);
    expect(error).toContain("Bearer <redacted>");
    expect(error).not.toContain("abc123");
    expect(error).not.toContain("secret_value");
  });

  it("redacts bearer values from Codex preflight parse errors", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      '[mcp_servers]\nworktable = { url = "https://old.test/mcp", http_headers = { Authorization = "Bearer wt_preflight_secret_value" BAD } }\n'
    );

    const outcome = preflightClient("codex", { replace: true });
    expect(outcome.ok).toBe(false);
    expect(outcome.message).toContain("Bearer <redacted>");
    expect(outcome.message).not.toContain("preflight");
    expect(outcome.message).not.toContain("secret_value");
  });

  it("replaces a valid nested Codex header table without leaving descendants", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(
      path,
      '[mcp_servers.worktable]\nurl = "https://old.test/mcp"\n\n' +
        "[mcp_servers.worktable.http_headers]\n" +
        'Authorization = "Bearer wt_old_secret"\n\n' +
        '[mcp_servers.other]\nurl = "https://other.test/mcp"\n'
    );

    expect(readCodexConfigError(path)).toBeUndefined();
    expect(readCodexAuth(path)).toBe(true);
    expect(installClient("codex", TARGET, { entry: "worktable" }).ok).toBe(true);

    const written = readFileSync(path, "utf8");
    expect(readCodexConfigError(path)).toBeUndefined();
    expect(written).not.toContain("[mcp_servers.worktable.http_headers]");
    expect(written).not.toContain("wt_old_secret");
    expect(written).toContain(`Authorization = "Bearer ${TARGET.token}"`);
    expect(written).toContain('[mcp_servers.other]\nurl = "https://other.test/mcp"');
  });

  it("restores exact bytes and mode after replacing an existing config", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    const original = Buffer.from('[mcp_servers.other]\nurl = "https://other.test"\n');
    writeFileSync(path, original);
    chmodSync(path, 0o640);

    const checked = preflightClient("codex", { replace: true });
    expect(checked.ok).toBe(true);
    expect(installClient("codex", TARGET).ok).toBe(true);
    expect(captureClientConfigMutation(checked.snapshot!).ok).toBe(true);
    expect(readFileSync(path)).not.toEqual(original);

    expect(restoreClientConfig(checked.snapshot!).ok).toBe(true);
    expect(readFileSync(path)).toEqual(original);
    expect(statSync(path).mode & 0o777).toBe(0o640);
  });

  it("removes a config that the transaction created", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    const checked = preflightClient("codex", { replace: false });
    expect(checked.ok).toBe(true);
    expect(checked.snapshot?.existed).toBe(false);

    expect(installClient("codex", TARGET).ok).toBe(true);
    expect(captureClientConfigMutation(checked.snapshot!).ok).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(restoreClientConfig(checked.snapshot!).ok).toBe(true);
    expect(existsSync(path)).toBe(false);
  });

  it("rejects a malformed MCP parent without rewriting it", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CURSOR_MCP_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    const original = Buffer.from('{"mcpServers":"not-an-object"}\n');
    writeFileSync(path, original);

    const checked = preflightClient("cursor", { replace: true });
    expect(checked.ok).toBe(false);
    expect(checked.message).toContain("non-object mcpServers");
    expect(readFileSync(path)).toEqual(original);
  });

  it("rejects a dangling config symlink without removing it", () => {
    const root = useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(join(root, "missing-config.toml"), path);

    const checked = preflightClient("codex", { replace: true });
    expect(checked.ok).toBe(false);
    expect(checked.message).toContain("no such file or directory");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
  });

  it("rejects a regular config whose parent cannot support atomic replacement", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    const parent = dirname(path);
    mkdirSync(parent, { recursive: true });
    const original = Buffer.from('[profile]\nmodel = "o4"\n');
    writeFileSync(path, original);
    chmodSync(path, 0o600);
    chmodSync(parent, 0o500);

    try {
      const checked = preflightClient("codex", { replace: true });
      expect(checked.ok).toBe(false);
      expect(readFileSync(path)).toEqual(original);
    } finally {
      chmodSync(parent, 0o700);
    }
  });

  it("refuses to overwrite a config edited after the connector write", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    const checked = preflightClient("codex", { replace: false });
    expect(installClient("codex", TARGET).ok).toBe(true);
    expect(captureClientConfigMutation(checked.snapshot!).ok).toBe(true);

    writeFileSync(path, `${readFileSync(path, "utf8")}# concurrent edit\n`);
    const restored = restoreClientConfig(checked.snapshot!);
    expect(restored.ok).toBe(false);
    expect(restored.message).toContain("refusing to overwrite the newer edit");
    expect(readFileSync(path, "utf8")).toContain("# concurrent edit");
  });

  it("detects a config change between preflight and mutation", () => {
    useTempRuntime();
    const path = process.env["WORKTABLE_CODEX_CONFIG"]!;
    const checked = preflightClient("codex", { replace: false });
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '[mcp_servers.other]\nurl = "https://new.test"\n');

    const current = validateClientConfigSnapshot(checked.snapshot!);
    expect(current.ok).toBe(false);
    expect(current.message).toContain("changed after preflight");
  });
});

describe("parseConnectorArgs", () => {
  it("accepts a bare code with --server, and normalizes the origin", () => {
    const args = parseConnectorArgs(["ABCDE-FGHJK", "--server", "https://wt.example.com/some/path"]);
    expect(args).toEqual({
      code: "ABCDE-FGHJK",
      origin: "https://wt.example.com",
      client: null,
      all: false,
      replace: false,
      oauth: false,
    });
  });

  it("accepts tokenless OAuth mode without a pairing code", () => {
    expect(
      parseConnectorArgs([
        "--oauth",
        "--server",
        "https://app.worktable.cloud/path",
        "--client",
        "codex",
      ])
    ).toEqual({
      code: null,
      origin: "https://app.worktable.cloud",
      client: "codex",
      all: false,
      replace: false,
      oauth: true,
    });
  });

  it("extracts origin and code from a full pairing URL", () => {
    const args = parseConnectorArgs(["https://wt.example.com/connect/ABCDE-FGHJK", "--client", "codex"]);
    expect(args.origin).toBe("https://wt.example.com");
    expect(args.code).toBe("ABCDE-FGHJK");
    expect(args.client).toBe("codex");
  });

  it("accepts explicit replacement", () => {
    const args = parseConnectorArgs(["ABCDE-FGHJK", "--server", "https://wt.example.com", "--replace"]);
    expect(args.replace).toBe(true);
  });

  it("rejects unknown clients, unknown flags, and a missing origin", () => {
    expect(() => parseConnectorArgs(["CODE", "--client", "emacs"])).toThrow(/Unknown client/);
    expect(() => parseConnectorArgs(["CODE", "--client", "claude-desktop"])).toThrow(/Unknown client/);
    expect(() => parseConnectorArgs(["CODE", "--frobnicate"])).toThrow(/Unknown flag/);
    expect(() => parseConnectorArgs(["CODE"])).toThrow(/No server origin/);
    expect(() => parseConnectorArgs(["CODE", "--client", "codex", "--all", "--server", "http://x"])).toThrow(
      /mutually exclusive/
    );
  });
});
