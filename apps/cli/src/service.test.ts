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
import {
  createLocalRuntimeRecord,
  writeLocalRuntime,
} from "@worktable/server/runtime";
import { createDefaultConfig } from "./config.ts";
import {
  getServicePaths,
  getServiceStatus,
  getInstalledServicePublicUrl,
  installService,
  renderLaunchdPlist,
  renderSystemdUnit,
  resolveBackend,
  restartService,
  ServiceLifecycleError,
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

// A PATH containing ONLY a stub `systemctl` that exits 0 — simulates a reachable
// user manager (so installs may proceed) without ever touching the real systemd.
// loginctl/crontab stay absent, so linger/boot-persistence still degrade.
function stubSystemctlPath(): void {
  const dir = mkdtempSync(join(tmpdir(), "wt-stubbin-"));
  tempDirs.push(dir);
  writeFileSync(join(dir, "systemctl"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  process.env["PATH"] = dir;
}

afterEach(() => {
  process.env = { ...originalEnv };
  setServiceHomeOverride(null);
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("service file generation", () => {
  it("renders a user systemd unit with canonical runtime settings", () => {
    process.env["WORKTABLE_APP_DIR"] = "/tmp/worktable-app";
    process.env["WORKTABLE_RELEASE_DIR"] = "/tmp/worktable-release";
    process.env["WORKTABLE_STATIC_DIR"] = "/tmp/worktable-release/web";
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      service: { host: "127.0.0.1", port: 7480, startAtLogin: true },
      mcp: { endpoint: "http://127.0.0.1:7480/mcp", clients: {} },
    });

    const unit = renderSystemdUnit(config, "/usr/local/bin/worktable");

    expect(unit).toContain(
      "ExecStart='/usr/local/bin/worktable' launch --foreground --no-browser"
    );
    expect(unit).toContain(
      "Environment=WORKTABLE_WORKSPACE='/tmp/worktable-workspace'"
    );
    expect(unit).toContain(
      "Environment=WORKTABLE_APP_DIR='/tmp/worktable-app'"
    );
    expect(unit).toContain("Environment=HOST='127.0.0.1'");
    expect(unit).toContain("Environment=PORT='7480'");
    expect(unit).toContain("Environment=WORKTABLE_LOCAL_OWNER='service'");
    expect(unit).toContain(
      "Environment=WORKTABLE_RELEASE_DIR='/tmp/worktable-release'"
    );
    expect(unit).toContain(
      "Environment=WORKTABLE_STATIC_DIR='/tmp/worktable-release/web'"
    );
    expect(unit).toContain(
      "StandardOutput=append:/tmp/worktable-app/logs/service.out.log"
    );
    expect(unit).toContain(
      "StandardError=append:/tmp/worktable-app/logs/service.err.log"
    );
    expect(unit).toContain("WantedBy=default.target");
    // A stop the manager didn't ask for (a stray kill) is restarted too.
    expect(unit).toContain("Restart=always");
  });

  it("carries HOST=0.0.0.0 and WORKTABLE_REQUIRE_AUTH=1 into a reachable systemd unit", () => {
    process.env["WORKTABLE_APP_DIR"] = "/tmp/worktable-app";
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      service: {
        host: "0.0.0.0",
        port: 7480,
        startAtLogin: true,
        reachable: true,
      },
      mcp: { endpoint: "http://0.0.0.0:7480/mcp", clients: {} },
    });

    const unit = renderSystemdUnit(config, "/usr/local/bin/worktable");

    expect(unit).toContain("Environment=HOST='0.0.0.0'");
    expect(unit).toContain("Environment=WORKTABLE_REQUIRE_AUTH='1'");
  });

  it("renders an explicit authority handoff without requiring ambient env", () => {
    process.env["WORKTABLE_APP_DIR"] = "/tmp/worktable-app";
    delete process.env["WORKTABLE_PUBLIC_URL"];
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
    });
    const options = {
      publicUrl: "https://preserved.example.com",
      authorityHandoff: '{"pid":42,"nonce":"handoff-nonce-for-test"}',
    };
    const unit = renderSystemdUnit(config, "/usr/local/bin/worktable", options);
    const plist = renderLaunchdPlist(
      config,
      "/usr/local/bin/worktable",
      options
    );
    expect(unit).toContain(
      "Environment=WORKTABLE_PUBLIC_URL='https://preserved.example.com'"
    );
    expect(unit).toContain("Environment=WORKTABLE_LOCAL_AUTHORITY_HANDOFF=");
    expect(plist).toContain("<key>WORKTABLE_LOCAL_AUTHORITY_HANDOFF</key>");
  });

  it("renders a launchd user agent without exposing a LAN host", () => {
    process.env["WORKTABLE_APP_DIR"] = "/tmp/worktable-app";
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      service: { host: "127.0.0.1", port: 7480, startAtLogin: true },
      mcp: { endpoint: "http://127.0.0.1:7480/mcp", clients: {} },
    });

    const plist = renderLaunchdPlist(config, "/usr/local/bin/worktable");

    expect(plist).toContain("<string>/usr/local/bin/worktable</string>");
    expect(plist).toContain("<string>launch</string>");
    expect(plist).toContain("<key>HOST</key>");
    expect(plist).toContain("<string>127.0.0.1</string>");
    expect(plist).toContain("<key>WORKTABLE_APP_DIR</key>");
    expect(plist).toContain("<string>/tmp/worktable-app</string>");
    expect(plist).toContain(
      "<string>/tmp/worktable-app/logs/service.out.log</string>"
    );
    expect(plist).toContain(
      "<string>/tmp/worktable-app/logs/service.err.log</string>"
    );
    expect(plist).toContain("<key>RunAtLoad</key>");
    expect(plist).toContain("<true/>");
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

  it("refuses to start a service beside a Desktop host for its Worktable, not another's", () => {
    const appDir = tempAppDir();
    tempHome();
    process.env["WORKTABLE_SERVICE_BACKEND"] = "process";
    // The service serves the configured Worktable.
    const configured = createDefaultConfig();
    writeLocalRuntime(
      createLocalRuntimeRecord({
        owner: "desktop",
        installId: "ins_test",
        workspaceId: "ws_other",
        workspacePath: join(appDir, "other"),
        host: "127.0.0.1",
        port: configured.service.port + 1,
      })
    );
    expect(startService().state).toBe("not-installed");

    writeLocalRuntime(
      createLocalRuntimeRecord({
        owner: "desktop",
        installId: "ins_test",
        workspaceId: "ws_desktop",
        workspacePath: configured.workspace,
        host: "127.0.0.1",
        port: configured.service.port,
      })
    );
    expect(() => startService()).toThrow(
      "Worktable Desktop already owns the local endpoint"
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
  it("installs and uninstalls without a service manager and never crashes on missing binaries", () => {
    const appDir = tempAppDir();
    tempHome(); // isolate from any real systemd unit on this box (competing-backend cleanup)
    process.env["WORKTABLE_SERVICE_BACKEND"] = "process";
    // No systemctl/launchctl on PATH — the original bug threw a fatal error here.
    process.env["PATH"] = mkdtempSync(join(tmpdir(), "wt-emptypath-"));
    tempDirs.push(process.env["PATH"]);
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      // startAtLogin: false so the test never touches the real crontab.
      service: { host: "127.0.0.1", port: 7480, startAtLogin: false },
      mcp: { endpoint: "http://127.0.0.1:7480/mcp", clients: {} },
    });

    const installed = installService(config);
    expect(installed.platform).toBe("process");
    expect(installed.installed).toBe(true);
    expect(installed.state).toBe("stopped");
    expect(installed.startsAtLogin).toBe(false);
    expect(existsSync(join(appDir, "managed-service.json"))).toBe(true);

    expect(getServiceStatus().state).toBe("stopped");

    const removed = uninstallService();
    expect(removed.installed).toBe(false);
    expect(removed.state).toBe("not-installed");
    expect(existsSync(join(appDir, "managed-service.json"))).toBe(false);
  });

  it("prefers systemd over process in a degraded split-brain install (never deletes the unit)", () => {
    if (process.platform !== "linux") return;
    const appDir = tempAppDir();
    const home = tempHome();
    emptyPath(); // no systemctl → detection alone would pick process
    // Upgrade with split-brain: a real systemd unit AND a stale process marker,
    // no persisted choice.
    const unit = join(home, ".config", "systemd", "user", "worktable.service");
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(unit, "[Unit]\nDescription=Worktable\n");
    writeFileSync(join(appDir, "managed-service.json"), "{}\n");

    // Manager backend wins over the portable fallback (asserted while degraded).
    expect(resolveBackend()).toBe("systemd");

    // Consolidating install (manager now reachable via stub) must remove the stale
    // process marker but PRESERVE the boot-durable systemd unit.
    stubSystemctlPath();
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      service: {
        host: "0.0.0.0",
        port: 7480,
        startAtLogin: true,
        reachable: true,
      },
      mcp: { endpoint: "http://0.0.0.0:7480/mcp", clients: {} },
    });
    installService(config);
    expect(existsSync(unit)).toBe(true);
    expect(existsSync(join(appDir, "managed-service.json"))).toBe(false);
  });

  it("does not delete a systemd unit when it can't be stopped (degraded session)", () => {
    if (process.platform !== "linux") return;
    const home = tempHome();
    tempAppDir();
    emptyPath(); // no systemctl → stop can't confirm the service is down
    process.env["WORKTABLE_SERVICE_BACKEND"] = "systemd";
    const unit = join(home, ".config", "systemd", "user", "worktable.service");
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(unit, "[Unit]\n");

    // Throws (incomplete teardown) AND preserves the unit: a live service could
    // still hold the port, so it must stay visible/stoppable from a proper session.
    expect(() => uninstallService()).toThrow(ServiceLifecycleError);
    expect(existsSync(unit)).toBe(true);
  });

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

  it("reports unknown (not stopped) when systemctl can't answer for a persisted systemd backend", () => {
    if (process.platform !== "linux") return;
    tempAppDir();
    const home = tempHome();
    emptyPath(); // no systemctl on PATH → the query can't be answered
    process.env["WORKTABLE_SERVICE_BACKEND"] = "systemd";
    // An existing systemd install (unit on disk), queried from a degraded session.
    // (Written by hand: a degraded-session install is now refused by preflight.)
    const unit = join(home, ".config", "systemd", "user", "worktable.service");
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(unit, "[Unit]\nDescription=Worktable\n");

    const status = getServiceStatus();
    expect(status.installed).toBe(true);
    // A running-but-unqueryable enabled service must not be reported as stopped.
    expect(status.state).toBe("unknown");
    expect(status.warnings ?? []).toEqual(
      expect.arrayContaining([expect.stringContaining("state is unknown")])
    );
  });

  it("adopts an existing systemd unit instead of misdetecting process in a degraded session (upgrade path)", () => {
    if (process.platform !== "linux") return;
    const appDir = tempAppDir();
    const home = tempHome();
    emptyPath(); // no systemctl → detection alone would resolve to "process"
    // An install predating this change: a systemd unit on disk, no service-state.json.
    const unit = join(home, ".config", "systemd", "user", "worktable.service");
    mkdirSync(dirname(unit), { recursive: true });
    writeFileSync(unit, "[Unit]\nDescription=Worktable\n");

    // Adopt the on-disk backend rather than re-detecting a different one.
    expect(resolveBackend()).toBe("systemd");

    // A DEGRADED-session install now REFUSES (the manager can't reload/enable), and
    // must not tear the real systemd unit down or create a process backend.
    const config = createDefaultConfig({
      workspace: "/tmp/worktable-workspace",
      service: {
        host: "0.0.0.0",
        port: 7480,
        startAtLogin: true,
        reachable: true,
      },
      mcp: { endpoint: "http://0.0.0.0:7480/mcp", clients: {} },
    });
    expect(() => installService(config)).toThrow(ServiceLifecycleError);
    expect(existsSync(unit)).toBe(true); // preserved, not destroyed
    expect(existsSync(join(appDir, "managed-service.json"))).toBe(false); // no process backend

    // From a full session (stubbed manager), the same install succeeds and persists
    // the adopted backend.
    stubSystemctlPath();
    installService(config);
    expect(existsSync(unit)).toBe(true);
    const state = JSON.parse(
      readFileSync(join(appDir, "service-state.json"), "utf8")
    );
    expect(state.backend).toBe("systemd");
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
