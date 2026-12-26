import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import {
  getServerSettings,
  invalidateServerSettingsCache,
  legacySharingPreviewSetting,
  SETTINGS_DEFAULTS,
  settingsRepairSettledForTests,
  settleRetentionPolicy,
  updateServerSettings,
} from "./settings-store.ts";
import { systemRouter, type DeploymentInfo } from "./routes/system.ts";
import { mcpBearerRequired, publicSurfaceAuthRequired, trustedLocalIdentity } from "./auth.ts";
import { createToken } from "./token-store.ts";
import { setOwnerPassword } from "./session-store.ts";
import { configuredMcpSurface, mcpModernEraEnabled } from "./mcp/surface.ts";
import { labEnabled } from "./labs.ts";

let appDir: string;
let workspaceDir: string;
const originalEnv = { ...process.env };

function settingsPath(): string {
  return join(appDir, "settings.json");
}

// Same identity stack the real server mounts on /api/*, so the owner gate runs
// exactly as in production.
function app() {
  const a = new Hono();
  a.use("/api/*", trustedLocalIdentity());
  a.route("/api/system", systemRouter);
  return a;
}

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "wt-settings-app-"));
  workspaceDir = mkdtempSync(join(tmpdir(), "wt-settings-ws-"));
  setAppDirOverride(appDir);
  setWorkspaceRootOverride(workspaceDir);
  invalidateServerSettingsCache();
  delete process.env["WORKTABLE_REQUIRE_AUTH"];
  delete process.env["WORKTABLE_PUBLIC_URL"];
  delete process.env["HOST"];
});

afterEach(() => {
  setAppDirOverride(null);
  setWorkspaceRootOverride(null);
  invalidateServerSettingsCache();
  rmSync(appDir, { recursive: true, force: true });
  rmSync(workspaceDir, { recursive: true, force: true });
  process.env = { ...originalEnv };
});

describe("settings-store", () => {
  it("tolerates a partially-valid file, falling back per-field", () => {
    writeFileSync(
      settingsPath(),
      JSON.stringify({ version: 1, updates: { autoCheck: "nope" }, editor: { spellcheck: true }, extra: 1 }),
    );
    invalidateServerSettingsCache();
    const s = getServerSettings();
    expect(s.updates.autoCheck).toBe(true); // wrong type → default
    expect(s.editor.spellcheck).toBe(true); // valid → kept
    expect((s as unknown as Record<string, unknown>)["extra"]).toBeUndefined(); // unknown key dropped
  });

  it("loads a file with the retired sharing preview switch and keeps one that was on", async () => {
    writeFileSync(
      settingsPath(),
      JSON.stringify({ version: 1, editor: { spellcheck: true }, sharing: { preview: true } }),
    );
    invalidateServerSettingsCache();
    expect(getServerSettings().editor.spellcheck).toBe(true);
    expect("sharing" in getServerSettings()).toBe(false);
    expect(legacySharingPreviewSetting()).toBe(true);

    // Kept through writes and restarts, for links stores that open later.
    await updateServerSettings({ updates: { autoCheck: false } });
    let stored = JSON.parse(readFileSync(settingsPath(), "utf8"));
    expect(stored.sharing).toEqual({ preview: true });
    expect(stored.editor.spellcheck).toBe(true);
    invalidateServerSettingsCache();
    expect(legacySharingPreviewSetting()).toBe(true);
    await expect(updateServerSettings({ sharing: { preview: true } } as never)).rejects.toThrow("Unknown settings group: sharing");

    // One that was off is dropped.
    writeFileSync(settingsPath(), JSON.stringify({ version: 1, sharing: { preview: false } }));
    invalidateServerSettingsCache();
    await updateServerSettings({ updates: { autoCheck: false } });
    stored = JSON.parse(readFileSync(settingsPath(), "utf8"));
    expect(stored.sharing).toBeUndefined();
    expect(legacySharingPreviewSetting()).toBe(false);
  });

  it("quarantines corrupt JSON as .corrupt, resets to defaults, and fails closed", async () => {
    writeFileSync(settingsPath(), "{ this is not json ");
    invalidateServerSettingsCache();
    const s = getServerSettings(); // must not throw
    expect(s).toEqual(SETTINGS_DEFAULTS);
    expect(publicSurfaceAuthRequired()).toBe(true);
    await settingsRepairSettledForTests();
    expect(existsSync(`${settingsPath()}.corrupt`)).toBe(true);
    expect(readFileSync(`${settingsPath()}.corrupt`, "utf8")).toBe("{ this is not json ");
    expect(publicSurfaceAuthRequired()).toBe(true);
    expect(await mcpBearerRequired()).toBe(true);
    // The reset file is valid defaults JSON again.
    expect(JSON.parse(readFileSync(settingsPath(), "utf8"))).toEqual(SETTINGS_DEFAULTS);
    invalidateServerSettingsCache();
    expect(publicSurfaceAuthRequired()).toBe(true);

    await updateServerSettings({ updates: { autoCheck: false } });
    invalidateServerSettingsCache();
    expect(publicSurfaceAuthRequired()).toBe(false);
  });
});

describe("preview agent tools", () => {
  afterEach(() => {
    delete process.env["WORKTABLE_MCP_PREVIEW"];
    delete process.env["WORKTABLE_MCP_MODERN"];
    delete process.env["WORKTABLE_HOSTED"];
  });

  it("follow the environment over the setting, and stay released on Cloud", async () => {
    await updateServerSettings({ agents: { previewTools: true } });
    process.env["WORKTABLE_MCP_PREVIEW"] = "0";
    expect(configuredMcpSurface()).toBe("released");
    expect(mcpModernEraEnabled()).toBe(true);
    process.env["WORKTABLE_MCP_MODERN"] = "1";
    expect(mcpModernEraEnabled()).toBe(true);
    delete process.env["WORKTABLE_MCP_MODERN"];
    delete process.env["WORKTABLE_MCP_PREVIEW"];

    process.env["WORKTABLE_HOSTED"] = "1";
    expect(configuredMcpSurface()).toBe("released");
    expect(mcpModernEraEnabled()).toBe(true);
    process.env["WORKTABLE_MCP_PREVIEW"] = "1";
    expect(configuredMcpSurface()).toBe("preview");
    process.env["WORKTABLE_MCP_MODERN"] = "0";
    expect(mcpModernEraEnabled()).toBe(false);
  });
});

describe("Labs features", () => {
  afterEach(() => {
    delete process.env["WORKTABLE_SHARED_THREADS"];
    delete process.env["WORKTABLE_VIEWER_MEDIA"];
    delete process.env["WORKTABLE_HOSTED"];
  });
  const offered = async () => {
    const res = await app().request("/api/system/deployment");
    const { sharedThreads, mediaPlayer } = ((await res.json()) as DeploymentInfo).capabilities;
    return { sharedThreads, mediaPlayer };
  };

  it("follow the environment over the setting, and stay off on Cloud without it", async () => {
    await updateServerSettings({ labs: { sharedThreads: true, mediaPlayer: false } });
    process.env["WORKTABLE_SHARED_THREADS"] = "0";
    process.env["WORKTABLE_VIEWER_MEDIA"] = "on";
    expect(await offered()).toEqual({ sharedThreads: false, mediaPlayer: true });
    const settings = await (await app().request("/api/system/settings")).json();
    expect(settings).toMatchObject({
      labs: { sharedThreads: true, mediaPlayer: false },
      labsOverrides: { sharedThreads: false, mediaPlayer: true },
    });

    delete process.env["WORKTABLE_SHARED_THREADS"];
    process.env["WORKTABLE_HOSTED"] = "1";
    expect(labEnabled("sharedThreads")).toBe(false);
    process.env["WORKTABLE_SHARED_THREADS"] = "1";
    expect(labEnabled("sharedThreads")).toBe(true);
  });
});

describe("PUT /api/system/settings", () => {
  function put(body: unknown, headers: Record<string, string> = {}): Request {
    return new Request("http://localhost/api/system/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  it("forbids a non-owner (scoped token) with 403", async () => {
    const { token } = await createToken({ scopes: ["docs:read"] });
    const res = await app().fetch(
      put({ updates: { autoCheck: false } }, { Authorization: `Bearer ${token}` }),
    );
    expect(res.status).toBe(403);
  });

  it("rejects a bare request that tries to clear a configured public URL", async () => {
    await updateServerSettings({
      network: { publicUrl: "https://worktable.example.com" },
    });
    const res = await app().fetch(put({ network: { publicUrl: null } }));
    expect(res.status).toBe(401);
    expect(getServerSettings().network.publicUrl).toBe("https://worktable.example.com");
  });

  it("requires an owner password before enabling a public URL", async () => {
    const res = await app().fetch(
      put({ network: { publicUrl: "https://worktable.example.com" } }),
    );
    expect(res.status).toBe(409);
    expect(getServerSettings().network.publicUrl).toBeNull();
  });
});

describe("concurrent patches", () => {
  it("two simultaneous PUTs to different groups both survive", async () => {
    const [a, b] = await Promise.all([
      updateServerSettings({ updates: { autoCheck: false } }),
      updateServerSettings({ editor: { spellcheck: true } }),
    ]);
    // Regardless of completion order, the final persisted state has both.
    invalidateServerSettingsCache();
    const final = getServerSettings();
    expect(final.updates.autoCheck).toBe(false);
    expect(final.editor.spellcheck).toBe(true);
    // And the later return value already reflects the earlier write.
    const later = [a, b].find(
      (s) => s.updates.autoCheck === false && s.editor.spellcheck === true,
    );
    expect(later).toBeDefined();
  });

  it("a failing patch doesn't poison later writes", async () => {
    const bad = updateServerSettings({
      updates: { autoCheck: "nope" as unknown as boolean },
    });
    await expect(bad).rejects.toThrow(/must be a boolean/);
    const ok = await updateServerSettings({ updates: { autoCheck: false } });
    expect(ok.updates.autoCheck).toBe(false);
  });
});

describe("settings written by another Worktable host", () => {
  // Another host on this machine replaces the shared file the same way.
  function writeFromAnotherHost(
    change: (settings: Record<string, Record<string, unknown>>) => void,
  ): void {
    const settings = JSON.parse(readFileSync(settingsPath(), "utf8"));
    change(settings);
    const temporary = `${settingsPath()}.other-host`;
    writeFileSync(temporary, JSON.stringify(settings), { mode: 0o600 });
    renameSync(temporary, settingsPath());
  }

  afterEach(() => setSystemTime());

  it("are kept by this host's next write and seen within a second", async () => {
    await updateServerSettings({ editor: { spellcheck: false } });
    writeFromAnotherHost((settings) => {
      settings.updates.autoCheck = false;
    });

    await updateServerSettings({ editor: { spellcheck: true } });
    const written = JSON.parse(readFileSync(settingsPath(), "utf8"));
    expect(written.updates.autoCheck).toBe(false);
    expect(written.editor.spellcheck).toBe(true);

    writeFromAnotherHost((settings) => {
      settings.editor.spellcheck = false;
    });
    setSystemTime(new Date(Date.now() + 1_100));
    expect(getServerSettings().editor.spellcheck).toBe(false);
  });
});

describe("network.publicUrl settings", () => {
  function put(body: unknown, headers: Record<string, string> = {}): Request {
    return new Request("http://localhost/api/system/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  it("normalizes a trailing-slash origin on write", async () => {
    await setOwnerPassword("owner-password");
    const res = await app().fetch(put({ network: { publicUrl: "https://x.com/" } }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { network: { publicUrl: string | null } };
    expect(body.network.publicUrl).toBe("https://x.com");
    invalidateServerSettingsCache();
    expect(getServerSettings().network.publicUrl).toBe("https://x.com");
  });

  it("rejects a URL with a path", async () => {
    expect((await app().fetch(put({ network: { publicUrl: "https://x.com/wiki" } }))).status).toBe(400);
  });
});

describe("history.retention settings", () => {
  function put(body: unknown): Request {
    return new Request("http://localhost/api/system/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  function storeRetention(retention: unknown): void {
    writeFileSync(settingsPath(), JSON.stringify({ version: 1, history: { retention } }));
    invalidateServerSettingsCache();
  }

  const at = () => new Date("2026-10-10T12:00:00.000Z");

  it("reads an unsettled policy as the longest one offered, so nothing is pruned early", () => {
    expect(getServerSettings().history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
  });

  it("moves an install that already has history to 180 days with a notice", async () => {
    const settled = await settleRetentionPolicy({ hasVersionHistory: () => true, now: at });
    expect(settled.history).toEqual({
      retention: { mode: "age", maxAgeDays: 180 },
      retentionNotice: { previous: { mode: "all" }, at: "2026-10-10T12:00:00.000Z" },
    });
  });

  it("moves a retired stored policy to 180 days and remembers it", async () => {
    storeRetention({ mode: "all" });
    let settled = await settleRetentionPolicy({ hasVersionHistory: () => false, now: at });
    expect(settled.history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
    expect(settled.history.retentionNotice?.previous).toEqual({ mode: "all" });

    storeRetention({ mode: "count", maxPerDoc: 50 });
    settled = await settleRetentionPolicy({ hasVersionHistory: () => false, now: at });
    expect(settled.history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
    expect(settled.history.retentionNotice?.previous).toEqual({ mode: "count", maxPerDoc: 50 });

    storeRetention({ mode: "age", maxAgeDays: 365 });
    settled = await settleRetentionPolicy({ hasVersionHistory: () => false, now: at });
    expect(settled.history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
    expect(settled.history.retentionNotice?.previous).toEqual({ mode: "age", maxAgeDays: 365 });
  });

  it("keeps an allowed stored policy as it is", async () => {
    storeRetention({ mode: "count", maxPerDoc: 7 });
    const settled = await settleRetentionPolicy({ hasVersionHistory: () => true, now: at });
    expect(settled.history).toEqual({
      retention: { mode: "count", maxPerDoc: 7 },
      retentionNotice: null,
    });
  });

  it("settles once: a second boot leaves the settled policy and notice alone", async () => {
    await settleRetentionPolicy({ hasVersionHistory: () => true, now: at });
    invalidateServerSettingsCache();
    const again = await settleRetentionPolicy({
      hasVersionHistory: () => false,
      now: () => new Date("2026-11-01T00:00:00.000Z"),
    });
    expect(again.history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
    expect(again.history.retentionNotice?.at).toBe("2026-10-10T12:00:00.000Z");
  });

  it("never settles over a fail-closed settings file", async () => {
    writeFileSync(settingsPath(), "{not json");
    invalidateServerSettingsCache();
    getServerSettings(); // quarantines the corrupt file and fails closed
    const settled = await settleRetentionPolicy({ hasVersionHistory: () => false, now: at });
    expect(settled.history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
    expect(existsSync(join(appDir, "settings.fail-closed"))).toBe(true);
  });

  it("rejects a non-positive numeric field with 400", async () => {
    expect(
      (await app().fetch(put({ history: { retention: { mode: "count", maxPerDoc: 0 } } }))).status,
    ).toBe(400);
  });

  it("tolerantly reads a stored invalid or retired policy as 180 days", () => {
    storeRetention({ mode: "age", maxAgeDays: -5 });
    expect(getServerSettings().history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
    storeRetention({ mode: "all" });
    expect(getServerSettings().history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
    storeRetention({ mode: "count", maxPerDoc: 50 });
    expect(getServerSettings().history.retention).toEqual({ mode: "age", maxAgeDays: 180 });
  });
});
