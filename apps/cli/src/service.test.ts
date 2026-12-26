import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createDefaultConfig } from "./config.ts";
import {
  getInstalledServicePublicUrl,
  getServicePaths,
  installService,
  renderLaunchdPlist,
  renderSystemdUnit,
  restartService,
  setServiceHomeOverride,
  startService,
  stopService,
  uninstallService,
} from "./service.ts";

const originalEnv = { ...process.env };
const tempDirs: string[] = [];

function tempAppDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-svc-"));
  tempDirs.push(dir);
  process.env["WORKTABLE_APP_DIR"] = dir;
  return dir;
}

// Redirect the service home (used for the systemd unit / launchd plist paths) into
// a temp dir so an install in tests can NEVER touch the real ~/.config. This uses
// an explicit override, NOT $HOME: Bun's os.homedir() reads the initial environment
// and ignores a runtime process.env.HOME change, so setting HOME here would not
// isolate anything (and once let tests clobber a live install's unit).
function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "wt-home-"));
  tempDirs.push(dir);
  setServiceHomeOverride(dir);
  return dir;
}

// An empty PATH so systemctl/launchctl/loginctl/crontab can't be found — keeps
// tests off the real service managers and exercises graceful degradation.
function emptyPath(): void {
  const dir = mkdtempSync(join(tmpdir(), "wt-emptypath-"));
  tempDirs.push(dir);
  process.env["PATH"] = dir;
}

afterEach(() => {
  process.env = { ...originalEnv };
  setServiceHomeOverride(null);
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("service file generation", () => {
  it("starts at login and comes back after a stop nobody asked for", () => {
    process.env["WORKTABLE_APP_DIR"] = "/tmp/worktable-app";
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      service: { host: "127.0.0.1", port: 7480, startAtLogin: true },
      mcp: { endpoint: "http://127.0.0.1:7480/mcp", clients: {} },
    });

    const unit = renderSystemdUnit(config, "/usr/local/bin/worktable");
    expect(unit).toContain("WantedBy=default.target");
    expect(unit).toContain("Restart=always");

    const plist = renderLaunchdPlist(config, "/usr/local/bin/worktable");
    expect(plist).toMatch(/<key>RunAtLoad<\/key>\s*<true\/>/);
    expect(plist).toMatch(/<key>KeepAlive<\/key>\s*<true\/>/);
  });
});

describe("backend detection", () => {
  it("reads a preserved public URL from an installed launchd artifact", () => {
    tempAppDir();
    tempHome();
    emptyPath();
    process.env["WORKTABLE_SERVICE_BACKEND"] = "launchd";
    delete process.env["WORKTABLE_PUBLIC_URL"];
    installService(createDefaultConfig(), {
      publicUrl: "https://preserved.example.com",
    });
    expect(getInstalledServicePublicUrl()).toBe(
      "https://preserved.example.com"
    );
  });

  it("falls back to the managed-process backend when systemd is unavailable", () => {
    if (process.platform !== "linux") return;
    tempAppDir();
    // Isolate HOME so a real/leftover systemd unit on the dev box isn't adopted —
    // this test is about detection with NO existing artifacts.
    tempHome();
    // An empty PATH means systemctl can't be found, so a real Linux box with no
    // reachable user manager degrades instead of pretending to be systemd.
    process.env["PATH"] = mkdtempSync(join(tmpdir(), "wt-emptypath-"));
    tempDirs.push(process.env["PATH"]);
    expect(getServicePaths().platform).toBe("process");
  });
});

describe("managed-process service backend", () => {
  it("changes worktable.service only when the loaded unit is this install's", () => {
    if (process.platform !== "linux") return;
    const appDir = tempAppDir();
    const home = tempHome();
    process.env["WORKTABLE_SERVICE_BACKEND"] = "systemd";
    const unit = join(home, ".config", "systemd", "user", "worktable.service");
    mkdirSync(dirname(unit), { recursive: true });
    const unitFor = (app: string) =>
      `[Service]\nEnvironment=WORKTABLE_APP_DIR='${app}'\n`;
    // Another install: a unit in another home, or this home's unit written by
    // an install with another app dir.
    const otherHome = mkdtempSync(join(tmpdir(), "wt-other-home-"));
    tempDirs.push(otherHome);
    const otherUnit = join(otherHome, "worktable.service");
    writeFileSync(otherUnit, unitFor("/srv/other-worktable"));

    // A user manager that has one worktable.service loaded and records calls.
    const bin = mkdtempSync(join(tmpdir(), "wt-stubbin-"));
    tempDirs.push(bin);
    const calls = join(bin, "calls.log");
    const load = (fragment: string) =>
      writeFileSync(
        join(bin, "systemctl"),
        `#!/bin/sh\necho "$*" >> '${calls}'\ncase "$*" in *FragmentPath*) echo 'FragmentPath=${fragment}';; esac\nexit 0\n`,
        { mode: 0o755 }
      );
    process.env["PATH"] = bin;
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      service: { host: "127.0.0.1", port: 7480, startAtLogin: true },
      mcp: { endpoint: "http://127.0.0.1:7480/mcp", clients: {} },
    });
    const changes = () =>
      (existsSync(calls) ? readFileSync(calls, "utf8") : "")
        .split("\n")
        .filter((call) =>
          /^--user (start|stop|restart|enable|disable|daemon-reload)/.test(call)
        );

    for (const [loadedUnit, ownUnit] of [
      [otherUnit, unitFor(appDir)],
      [unit, unitFor("/srv/other-worktable")],
    ] as const) {
      load(loadedUnit);
      writeFileSync(unit, ownUnit);
      for (const operation of [
        () => stopService(),
        () => restartService(),
        () => startService(),
        () => installService(config),
        () => uninstallService(),
      ]) {
        expect(operation).toThrow("belongs to another Worktable install");
      }
      expect(changes()).toEqual([]);
      expect(readFileSync(unit, "utf8")).toBe(ownUnit);
    }

    // This install's own unit is managed as before.
    load(unit);
    writeFileSync(unit, unitFor(appDir));
    stopService();
    expect(changes()).toEqual(["--user stop worktable.service"]);
  });

  it("does not kill an unrelated process when the pid file is stale/recycled", () => {
    if (process.platform !== "linux") return; // /proc-based identity check is Linux-only
    const appDir = tempAppDir();
    process.env["WORKTABLE_SERVICE_BACKEND"] = "process";
    writeFileSync(join(appDir, "managed-service.json"), "{}\n");
    // A live process that is NOT our managed child (no WORKTABLE_MANAGED_PID_FILE).
    const victim = Bun.spawn(["sleep", "30"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      writeFileSync(join(appDir, "service.pid"), String(victim.pid));
      stopService(); // process backend → stopManagedProcess
      let alive = true;
      try {
        process.kill(victim.pid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(true); // the recycled/unrelated PID must be left alone
    } finally {
      victim.kill();
    }
  });
});
