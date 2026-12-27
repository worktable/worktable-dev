import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setAppDirOverride } from "./app-storage.ts";
import { invalidateServerSettingsCache } from "./settings-store.ts";
import { verifyBearer } from "./auth.ts";
import { createToken } from "./token-store.ts";

// WORKTABLE_HOSTED marks a Worktable Cloud tenant instance. It must only ever
// tighten posture: hosted forces the exposed-surface rules on even when the
// bind looks loopback-local and no other exposure signal is set. Env is
// saved/restored so cases can't leak into each other or the real process.

const ENV_KEYS = [
  "HOST",
  "WORKTABLE_REQUIRE_AUTH",
  "WORKTABLE_HOSTED",
  "WORKTABLE_MCP_TOKEN",
  "WORKTABLE_PUBLIC_URL",
];
let saved: Record<string, string | undefined>;
let tempDir: string;

beforeEach(() => {
  saved = {};
  for (const key of ENV_KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  tempDir = mkdtempSync(join(tmpdir(), "wt-hosted-"));
  setAppDirOverride(tempDir);
  invalidateServerSettingsCache();
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  setAppDirOverride(null);
  invalidateServerSettingsCache();
  rmSync(tempDir, { recursive: true, force: true });
});

describe("hosted posture flag", () => {
  it("rejects residual local bearers instead of creating an unmanageable Cloud credential", async () => {
    const { token } = await createToken({
      scopes: ["docs:read"],
      agent: "pre-hosted-agent",
    });
    process.env["WORKTABLE_MCP_TOKEN"] = "legacy-local-owner-token";

    expect(await verifyBearer(token)).not.toBeNull();
    expect(await verifyBearer("legacy-local-owner-token")).not.toBeNull();

    process.env["WORKTABLE_HOSTED"] = "1";
    expect(await verifyBearer(token)).toBeNull();
    expect(await verifyBearer("legacy-local-owner-token")).toBeNull();
  });
});
