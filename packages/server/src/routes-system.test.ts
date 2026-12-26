import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Hono } from "hono";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getDeploymentInfo,
  systemRouter,
  type DeploymentInfo,
} from "./routes/system.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { readUpdateStatus, writeUpdateStatus } from "./update-runner.ts";
import { trustedLocalIdentity } from "./auth.ts";
import { createToken } from "./token-store.ts";
import { setLinkedSharing } from "./linked-sharing.ts";

// Real temp dirs, no mocks: the version route's canUpdate is derived from an
// actual install.sh on disk plus the launcher env contract, so we exercise both.
const originalEnv = { ...process.env };
let releaseDir: string;
let appDir: string;

// Compose with the same identity middleware the real server mounts on /api/*,
// so the owner gate is exercised the way it actually runs.
function app() {
  const a = new Hono();
  a.use("/api/*", trustedLocalIdentity());
  a.route("/api/system", systemRouter);
  return a;
}

function routeApp() {
  return new Hono().route("/api/system", systemRouter);
}

beforeEach(() => {
  releaseDir = mkdtempSync(join(tmpdir(), "wt-release-"));
  appDir = mkdtempSync(join(tmpdir(), "wt-appdir-"));
  setAppDirOverride(appDir);
  process.env["WORKTABLE_RELEASE_DIR"] = releaseDir;
  delete process.env["WORKTABLE_LAUNCHER"];
  delete process.env["WORKTABLE_REQUIRE_AUTH"];
  delete process.env["HOST"];
  // The matrix below is the released tool surface.
  delete process.env["WORKTABLE_MCP_PREVIEW"];
});

afterEach(() => {
  setAppDirOverride(null);
  rmSync(releaseDir, { recursive: true, force: true });
  rmSync(appDir, { recursive: true, force: true });
  process.env = { ...originalEnv };
});

describe("system version routes", () => {
  it("suppresses installer and release-check state on Worktable Cloud", async () => {
    let hits = 0;
    const releaseHost = Bun.serve({
      port: 0,
      fetch: () => {
        hits += 1;
        return Response.json({
          schema: 1,
          channels: { stable: { version: "9.9.9", held: false } },
        });
      },
    });
    try {
      process.env["WORKTABLE_HOSTED"] = "1";
      process.env["WORKTABLE_VERSION"] = "0.0.1";
      process.env["WORKTABLE_RELEASE_BASE_URL"] =
        `http://127.0.0.1:${releaseHost.port}`;
      process.env["WORKTABLE_LAUNCHER"] = join(releaseDir, "worktable");
      writeFileSync(join(releaseDir, "install.sh"), "#!/bin/sh\n");
      writeFileSync(
        join(appDir, "update-check.json"),
        JSON.stringify({ latest: "8.8.8", checkedAt: new Date().toISOString() })
      );

      const res = await routeApp().fetch(
        new Request("http://localhost/api/system/version")
      );
      expect(await res.json()).toEqual({
        current: "0.0.1",
        canUpdate: false,
        hasEmbeddedInstaller: false,
        latest: null,
        updateAvailable: false,
        channel: null,
        held: false,
        checkedAt: null,
        lastAttemptAt: null,
        checkTtlRemainingMs: null,
        checkStatus: "managed",
      });
      expect(hits).toBe(0);
    } finally {
      releaseHost.stop(true);
    }
  });

  it("rejects forced release checks from scoped agent credentials", async () => {
    let hits = 0;
    const releaseHost = Bun.serve({
      port: 0,
      fetch: () => {
        hits += 1;
        return Response.json({
          schema: 1,
          channels: { stable: { version: "9.9.9", held: false } },
        });
      },
    });
    try {
      process.env["WORKTABLE_VERSION"] = "0.0.1";
      process.env["WORKTABLE_RELEASE_BASE_URL"] =
        `http://127.0.0.1:${releaseHost.port}`;
      const { token } = await createToken({
        scopes: ["docs:read"],
        agent: "ci",
      });

      const res = await app().fetch(
        new Request("http://localhost/api/system/version/check", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        })
      );

      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        error: "Forbidden",
        required: "owner + same-origin",
      });
      expect(hits).toBe(0);
    } finally {
      releaseHost.stop(true);
    }
  });

  it("rejects cross-site browser requests before forcing a release check", async () => {
    let hits = 0;
    const releaseHost = Bun.serve({
      port: 0,
      fetch: () => {
        hits += 1;
        return Response.json({
          schema: 1,
          channels: { stable: { version: "9.9.9", held: false } },
        });
      },
    });
    try {
      process.env["WORKTABLE_VERSION"] = "0.0.1";
      process.env["WORKTABLE_RELEASE_BASE_URL"] =
        `http://127.0.0.1:${releaseHost.port}`;

      const res = await app().fetch(
        new Request("http://localhost/api/system/version/check", {
          method: "POST",
          headers: {
            Origin: "https://attacker.example",
            "Sec-Fetch-Site": "cross-site",
          },
        })
      );

      expect(res.status).toBe(401);
      expect(hits).toBe(0);

      const crossScheme = await app().fetch(
        new Request("http://localhost/api/system/version/check", {
          method: "POST",
          headers: { Origin: "https://localhost" },
        })
      );
      expect(crossScheme.status).toBe(401);
      expect(hits).toBe(0);
    } finally {
      releaseHost.stop(true);
    }
  });

  it("can update only when the embedded installer AND a launcher are present", async () => {
    // Installer alone is not enough — the server still needs a binary to spawn.
    writeFileSync(join(releaseDir, "install.sh"), "#!/bin/sh\n");
    let res = await app().fetch(
      new Request("http://localhost/api/system/version")
    );
    let body = (await res.json()) as {
      canUpdate: boolean;
      hasEmbeddedInstaller: boolean;
    };
    expect(body.hasEmbeddedInstaller).toBe(true);
    expect(body.canUpdate).toBe(false);

    process.env["WORKTABLE_LAUNCHER"] = join(releaseDir, "worktable");
    res = await app().fetch(new Request("http://localhost/api/system/version"));
    body = (await res.json()) as {
      canUpdate: boolean;
      hasEmbeddedInstaller: boolean;
    };
    expect(body.canUpdate).toBe(true);
  });
});

describe("POST /api/system/update", () => {
  it("reports fleet-managed updates as hosted-disabled", async () => {
    process.env["WORKTABLE_HOSTED"] = "1";
    const res = await routeApp().fetch(
      new Request("http://localhost/api/system/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: "Software updates are managed by Worktable Cloud.",
      code: "HOSTED_DISABLED",
    });
  });

  it("refuses (409) on a build that cannot self-update, leaving status idle", async () => {
    // Loopback (un-exposed) → passes the owner gate, but no installer/launcher.
    const res = await app().fetch(
      new Request("http://localhost/api/system/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    );
    expect(res.status).toBe(409);
    expect(readUpdateStatus().state).toBe("idle");
  });

  it("refuses (409) when an update is already in progress", async () => {
    writeUpdateStatus({ state: "running", from: "0.0.1", to: "latest" });
    const res = await app().fetch(
      new Request("http://localhost/api/system/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      })
    );
    expect(res.status).toBe(409);
  });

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
  });
});

describe("/api/system/previews", () => {
  it("reports why previews can't run, to owners only", async () => {
    // The temp release has no packaged preview runtime, so the browser can't
    // start; reading the status says so without trying to launch anything.
    let res = await app().fetch(
      new Request("http://localhost/api/system/previews")
    );
    expect(res.status).toBe(200);
    const status = (await res.json()) as { status: string; reason: string };
    expect(status.status).toBe("unavailable");
    expect(status.reason).toContain("preview runtime");

    const { token } = await createToken({ scopes: ["docs:read"], agent: "ci" });
    for (const request of [
      new Request("http://localhost/api/system/previews", {
        headers: { Authorization: `Bearer ${token}` },
      }),
      new Request("http://localhost/api/system/previews/check", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
    ]) {
      res = await app().fetch(request);
      expect(res.status).toBe(403);
    }
  });

  it("leaves Cloud preview hosts to the operator", async () => {
    process.env["WORKTABLE_HOSTED"] = "1";
    const res = await routeApp().fetch(
      new Request("http://localhost/api/system/previews/check", {
        method: "POST",
        headers: { Origin: "http://localhost", "Sec-Fetch-Site": "same-origin" },
      })
    );
    expect(res.status).toBe(403);
    expect(((await res.json()) as { code: string }).code).toBe("HOSTED_DISABLED");
  });
});

describe("GET /api/system/deployment", () => {
  it("enables sharing only when both isolated Cloud origins are configured", () => {
    process.env["WORKTABLE_HOSTED"] = "1";
    process.env["WORKTABLE_CLOUD_WORKSPACE_ID"] = "ws_cloud";
    process.env["WORKTABLE_SHARE_BASE_URL"] = "https://share.worktable.cloud";
    process.env["WORKTABLE_HTML_SHARE_BASE_URL"] =
      "https://html.worktable-usercontent.com";

    expect(getDeploymentInfo().capabilities).toMatchObject({ documentSharing: true, shareLinks: true });
    delete process.env["WORKTABLE_HTML_SHARE_BASE_URL"];
    expect(getDeploymentInfo().capabilities).toMatchObject({ documentSharing: false, shareLinks: false });
  });

  it("offers sharing and agent preview settings to the owner, never to an agent acting for them", async () => {
    setLinkedSharing({
      workspaceId: "ws_synthetic",
      shareOrigin: "https://share.example.test",
      htmlShareOrigin: "https://html.example.test",
    });
    try {
      const capabilities = async (headers: Record<string, string> = {}) =>
        ((await (await app().request("/api/system/deployment", { headers })).json()) as DeploymentInfo)
          .capabilities;
      const { token } = await createToken({ scopes: ["*"], agent: "ci" });
      expect(await capabilities()).toMatchObject({ shareLinks: true, manageAgentPreviews: true });
      expect(await capabilities({ Authorization: `Bearer ${token}` })).toMatchObject({
        shareLinks: false,
        manageAgentPreviews: false,
      });
    } finally {
      setLinkedSharing(null);
    }
  });
});
