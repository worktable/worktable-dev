import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { systemRouter } from "./routes/system.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { trustedLocalIdentity } from "./auth.ts";
import { createToken } from "./token-store.ts";

const originalEnv = { ...process.env };
let appDir: string;

// Compose with the same identity middleware the real server mounts on /api/*,
// so the owner gate is exercised the way it actually runs.
function app() {
  const a = new Hono();
  a.use("/api/*", trustedLocalIdentity());
  a.route("/api/system", systemRouter);
  return a;
}

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "wt-appdir-"));
  setAppDirOverride(appDir);
  delete process.env["WORKTABLE_REQUIRE_AUTH"];
  delete process.env["HOST"];
});

afterEach(() => {
  setAppDirOverride(null);
  rmSync(appDir, { recursive: true, force: true });
  process.env = { ...originalEnv };
});

describe("POST /api/system/update", () => {
  it("rejects (401) on an exposed install with no owner session", async () => {
    process.env["WORKTABLE_REQUIRE_AUTH"] = "1";
    const res = await app().fetch(
      new Request("http://localhost/api/system/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    );
    expect(res.status).toBe(401);

    // An agent's own token can't install software either.
    const { token } = await createToken({ scopes: ["docs:read"], agent: "ci" });
    const agent = await app().fetch(
      new Request("http://localhost/api/system/update", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: "{}",
      })
    );
    expect(agent.status).toBe(403);
  });
});
