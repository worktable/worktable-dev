import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import { systemRouter } from "./routes/system.ts";
import { invalidateServerSettingsCache } from "./settings-store.ts";

// GET /api/system/connection reports how a local MCP client reaches this install
// (endpoint + reachability) and the workspace origin (for agent-facing doc URLs).
// The route computes from env + request + the token store (mcpTokenRequired),
// so each test gets a fresh temp app dir/workspace and env is saved/restored so
// stray endpoint/origin env can't leak across cases (or into the real process).

interface ConnectionBody {
  mcpAuthMode: "oauth" | "local-token";
  endpoint: string;
  reachable: boolean;
  authRequired: boolean;
  origin: string;
  remoteMcpUrl: string;
  originSource: "env" | "config" | "resource" | "request" | "fallback";
  originConfigured: boolean;
  mcpTokenRequired: boolean;
}

function app() {
  const a = new Hono();
  a.route("/api/system", systemRouter);
  return a;
}

async function getConnection(
  headers: Record<string, string> = {},
  url = "http://localhost/api/system/connection"
): Promise<{ status: number; body: ConnectionBody }> {
  const res = await app().fetch(new Request(url, { headers }));
  return { status: res.status, body: (await res.json()) as ConnectionBody };
}

const ENV_KEYS = [
  "HOST",
  "PORT",
  "WORKTABLE_REQUIRE_AUTH",
  "WORKTABLE_PUBLIC_URL",
  "WORKTABLE_RESOURCE_URL",
  "WORKTABLE_HOSTED",
];
let saved: Record<string, string | undefined>;
let tempDir: string;

beforeEach(() => {
  saved = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  tempDir = mkdtempSync(join(tmpdir(), "wt-connection-test-"));
  setAppDirOverride(join(tempDir, "app"));
  setWorkspaceRootOverride(join(tempDir, "workspace"));
  invalidateServerSettingsCache();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  setAppDirOverride(null);
  setWorkspaceRootOverride(null);
  invalidateServerSettingsCache();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("GET /api/system/connection — hosted resource source", () => {
  it("derives the app origin and exact remote MCP URL from WORKTABLE_RESOURCE_URL", async () => {
    process.env["WORKTABLE_HOSTED"] = "1";
    process.env["WORKTABLE_RESOURCE_URL"] =
      "https://tenant.example.com/api/mcp";
    const { body } = await getConnection({}, "http://internal:8080/api/system/connection");
    expect(body.mcpAuthMode).toBe("oauth");
    expect(body.origin).toBe("https://tenant.example.com");
    expect(body.remoteMcpUrl).toBe("https://tenant.example.com/api/mcp");
    expect(body.originSource).toBe("resource");
    expect(body.originConfigured).toBe(true);
  });
});
