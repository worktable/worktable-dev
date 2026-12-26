import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  ConfigCorruptError,
  createDefaultConfig,
  getConfigCorruptPath,
  getConfigPath,
  readConfig,
  writeConfig,
} from "./config.ts";
import { existsSync, readFileSync } from "node:fs";

const originalEnv = { ...process.env };
const tempRoots: string[] = [];

function useTempRuntime(): { appDir: string; workspace: string } {
  const root = mkdtempSync(join(tmpdir(), "worktable-cli-config-"));
  tempRoots.push(root);
  const appDir = join(root, "app");
  const workspace = join(root, "workspace");
  process.env["WORKTABLE_APP_DIR"] = appDir;
  process.env["WORKTABLE_WORKSPACE"] = workspace;
  return { appDir, workspace };
}

afterEach(() => {
  process.env = { ...originalEnv };
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("canonical config", () => {
  it("throws (never silently defaults to loopback) when config is corrupt with no backup", () => {
    useTempRuntime();
    const path = getConfigPath();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{nope");

    // The old behavior — silently returning loopback defaults — WAS the silent
    // reachable-downgrade bug. A corrupt config with no recovery source must fail
    // loud so nothing persists loopback in place of a reachable install.
    expect(() => readConfig()).toThrow(ConfigCorruptError);
    // The unparseable bytes are preserved for inspection, not discarded.
    expect(existsSync(getConfigCorruptPath())).toBe(true);
    expect(readFileSync(getConfigCorruptPath(), "utf8")).toBe("{nope");
  });

  it("does NOT resurrect a reachable bind after a deliberate downgrade to loopback", () => {
    const { workspace } = useTempRuntime();
    // Was reachable...
    writeConfig(
      createDefaultConfig({
        workspace,
        service: { host: "0.0.0.0", reachable: true, exposureAcknowledged: true },
      })
    );
    // ...then the user deliberately downgrades to loopback. The backup must now
    // mirror the loopback config, not the prior reachable one.
    writeConfig(createDefaultConfig({ workspace, service: { host: "127.0.0.1", reachable: false } }));

    // Primary lost after the downgrade.
    writeFileSync(getConfigPath(), "");
    const recovered = readConfig();
    // Recovery restores the LAST intent (loopback), never the stale reachable bind.
    expect(recovered.service.reachable).toBe(false);
    expect(recovered.service.host).toBe("127.0.0.1");
  });
});
