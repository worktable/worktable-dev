import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

function runInstall(
  cmd: string[],
  os = "Linux",
  arch = "x86_64",
  env: Record<string, string> = {}
): { exitCode: number; stdout: Buffer; stderr: Buffer } {
  const result = Bun.spawnSync(cmd, {
    cwd: new URL("..", import.meta.url).pathname,
    env: {
      ...process.env,
      WORKTABLE_TEST_OS: os,
      WORKTABLE_TEST_ARCH: arch,
      ...env,
    },
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

describe("install.sh flags", () => {
  it("reattaches only stdin to /dev/tty for piped setup, leaving stdout/stderr inherited", () => {
    // Reattaching stdout/stderr to a reopened /dev/tty makes the Bun-compiled
    // binary build a TTY WriteStream that crashes on macOS (EINVAL kqueue), so
    // piped setup restores stdin only and leaves stdout/stderr inherited.
    const script = readFileSync("scripts/install.sh", "utf8");
    expect(script).toContain('"$launcher" "$@" < /dev/tty');
    expect(script).not.toContain("> /dev/tty");
  });

  it("resolves CLI flags in dry-run mode", () => {
    const result = runInstall([
      "sh",
      "scripts/install.sh",
      "--dry-run",
      "--yes",
      "--no-setup",
      "--background",
      "--workspace",
      "/tmp/worktable workspace",
      "--port",
      "7444",
      "--host",
      "127.0.0.1",
      "--mcp",
      "codex,cursor",
      "--install-dir",
      "/tmp/worktable-bin",
      "--app-dir",
      "/tmp/worktable-app",
      "--version",
      "v1.2.3",
      "--release-base-url",
      "https://example.com/releases",
    ]);

    const stdout = result.stdout.toString();
    expect(result.exitCode).toBe(0);
    expect(stdout).toContain("Artifact: worktable-linux-x64.tar.gz");
    expect(stdout).toContain("Version: v1.2.3");
    expect(stdout).toContain("Release base URL: https://example.com/releases");
    expect(stdout).toContain("Download URL: https://example.com/releases/v1.2.3/worktable-linux-x64.tar.gz");
    expect(stdout).toContain("App-private dir: /tmp/worktable-app");
    expect(stdout).toContain("Install dir: /tmp/worktable-bin");
    expect(stdout).toContain("Run setup: no");
    expect(stdout).toContain("Setup mode: background");
    expect(stdout).toContain("Workspace: /tmp/worktable workspace");
    expect(stdout).toContain("Host: 127.0.0.1");
    expect(stdout).toContain("Port: 7444");
    expect(stdout).toContain("MCP clients: codex,cursor");
  });

  it.each([
    ["Darwin", "arm64", "darwin-arm64"],
    ["Darwin", "x86_64", "darwin-x64"],
    ["Linux", "aarch64", "linux-arm64"],
    ["Linux", "arm64", "linux-arm64"],
  ])("downloads the build for %s %s", (os, arch, target) => {
    const result = runInstall(["sh", "scripts/install.sh", "--dry-run"], os, arch);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain(`Artifact: worktable-${target}.tar.gz`);
  });
});
