import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { connectRouter } from "./routes/connect.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { invalidateServerSettingsCache } from "./settings-store.ts";

// /connect.sh is the unauthenticated delivery surface for the remote-agent
// connector. Under test: origin templating from the configured public URL. The
// scripts themselves run in connector-e2e.test.ts.

let tempDir: string;
let savedEnv: Record<string, string | undefined>;
let app: Hono;

const ENV_KEYS = ["WORKTABLE_PUBLIC_URL"] as const;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "worktable-connect-routes-"));
  savedEnv = {};
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  // resolveOrigin falls back to the machine-local settings store after the env
  // override. Keep this test off the developer's real Worktable installation.
  setAppDirOverride(join(tempDir, "app"));
  invalidateServerSettingsCache();
  app = new Hono();
  app.route("/", connectRouter);
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  setAppDirOverride(null);
  invalidateServerSettingsCache();
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true });
});

describe("GET /connect.sh", () => {
  it("embeds the configured public origin", async () => {
    process.env["WORKTABLE_PUBLIC_URL"] = "https://wt.example.com";
    const res = await app.fetch(new Request("http://localhost/connect.sh"));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("shellscript");

    const body = await res.text();
    expect(body).toContain('ORIGIN="https://wt.example.com"');
    expect(body).toContain("/connect.mjs");
    expect(body).not.toContain("__");
  });
});
