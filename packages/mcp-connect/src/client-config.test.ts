import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  captureClientConfigMutation,
  installClient,
  preflightClient,
  readCodexAuth,
  readCodexConfigError,
  readCodexUrl,
  removeCodex,
  restoreClientConfig,
  turnOnAccountWorktable,
} from "./client-config.ts";

const originalEnv = { ...process.env };
const tempRoots: string[] = [];

function useTempRuntime(): string {
  const root = mkdtempSync(join(tmpdir(), "worktable-mcp-connect-"));
  tempRoots.push(root);
  process.env["HOME"] = root;
  process.env["PATH"] = join(root, "bin"); // no claude/codex/etc on PATH
  process.env["CLAUDE_CONFIG_DIR"] = root;
  process.env["WORKTABLE_CURSOR_MCP_CONFIG"] = join(root, ".cursor", "mcp.json");
  process.env["WORKTABLE_ZED_SETTINGS"] = join(root, ".config", "zed", "settings.json");
  process.env["WORKTABLE_AMP_SETTINGS"] = join(root, ".config", "amp", "settings.json");
  process.env["WORKTABLE_CODEX_CONFIG"] = join(root, ".codex", "config.toml");
  return root;
}

function installFakeClaude(root: string): void {
  const bin = join(root, "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(Bun.which("sh")!, join(bin, "sh"));
  const executable = join(bin, "claude");
  const response = `printf '%s\\n' 'No MCP server named "worktable".' >&2\nexit 1`;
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

describe("installClient", () => {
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

describe("the account's Worktable in a coding agent", () => {
  it("denies only the claude.ai Worktable connector, and a failed setup restores both of Claude Code's files", () => {
    const root = useTempRuntime();
    installFakeClaude(root);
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
});

describe("connector config transaction", () => {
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
});
