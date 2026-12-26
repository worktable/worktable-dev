import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import { trustedLocalIdentity } from "./auth.ts";
import { tokensRouter } from "./routes/tokens.ts";
import {
  invalidateServerSettingsCache,
} from "./settings-store.ts";

// The local-trust bridge, exercised through real requests.

function buildTestApp() {
  const app = new Hono();
  app.route("/api/tokens", tokensRouter);
  app.onError((err, c) =>
    c.json({ error: err.message, code: "INTERNAL_ERROR" }, 500)
  );

  // Stand-in for the REST surface: local-trust bridge.
  const restRouter = new Hono();
  restRouter.use("*", trustedLocalIdentity());
  restRouter.get("/", (c) => c.json({ identity: c.get("identity") }));
  app.route("/rest", restRouter);

  for (const path of ["/api/workspace", "/api/spaces"]) {
    const supervisedReadRouter = new Hono();
    supervisedReadRouter.use("*", trustedLocalIdentity());
    supervisedReadRouter.get("/", (c) =>
      c.json({ identity: c.get("identity") })
    );
    supervisedReadRouter.get("/extra", (c) =>
      c.json({ identity: c.get("identity") })
    );
    supervisedReadRouter.post("/", (c) =>
      c.json({ identity: c.get("identity") })
    );
    app.route(path, supervisedReadRouter);
  }
  return app;
}

async function req(
  app: Hono,
  method: string,
  path: string,
  options: {
    body?: unknown;
    token?: string;
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = { ...options.headers };
  if (options.body) headers["Content-Type"] = "application/json";
  if (options.token) headers["Authorization"] = `Bearer ${options.token}`;
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    })
  );
  const text = await res.text();
  return {
    status: res.status,
    json: text ? JSON.parse(text) : null,
    headers: res.headers,
  };
}

let appDir: string;
let workspaceDir: string;
let app: Hono;
let savedEnvToken: string | undefined;
let savedAuthServerUrl: string | undefined;
let savedRequireAuth: string | undefined;
let savedHost: string | undefined;
let savedPublicUrl: string | undefined;
let savedHostVerificationToken: string | undefined;
let savedHosted: string | undefined;

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "worktable-app-"));
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-ws-"));
  setAppDirOverride(appDir);
  setWorkspaceRootOverride(workspaceDir);
  invalidateServerSettingsCache();
  savedEnvToken = process.env["WORKTABLE_MCP_TOKEN"];
  savedAuthServerUrl = process.env["WORKTABLE_AUTH_SERVER_URL"];
  savedRequireAuth = process.env["WORKTABLE_REQUIRE_AUTH"];
  savedHost = process.env["HOST"];
  savedPublicUrl = process.env["WORKTABLE_PUBLIC_URL"];
  savedHostVerificationToken = process.env["WORKTABLE_HOST_VERIFICATION_TOKEN"];
  savedHosted = process.env["WORKTABLE_HOSTED"];
  delete process.env["WORKTABLE_MCP_TOKEN"];
  delete process.env["WORKTABLE_AUTH_SERVER_URL"];
  delete process.env["WORKTABLE_REQUIRE_AUTH"];
  // Isolate from an ambient HOST so authRequired()'s bind-host check is deterministic.
  delete process.env["HOST"];
  // A configured public origin is part of the MCP bearer gate — isolate it.
  delete process.env["WORKTABLE_PUBLIC_URL"];
  delete process.env["WORKTABLE_HOST_VERIFICATION_TOKEN"];
  delete process.env["WORKTABLE_HOSTED"];
  app = buildTestApp();
});

afterEach(() => {
  if (savedEnvToken === undefined) delete process.env["WORKTABLE_MCP_TOKEN"];
  else process.env["WORKTABLE_MCP_TOKEN"] = savedEnvToken;
  if (savedAuthServerUrl === undefined)
    delete process.env["WORKTABLE_AUTH_SERVER_URL"];
  else process.env["WORKTABLE_AUTH_SERVER_URL"] = savedAuthServerUrl;
  if (savedRequireAuth === undefined)
    delete process.env["WORKTABLE_REQUIRE_AUTH"];
  else process.env["WORKTABLE_REQUIRE_AUTH"] = savedRequireAuth;
  if (savedHost === undefined) delete process.env["HOST"];
  else process.env["HOST"] = savedHost;
  if (savedPublicUrl === undefined) delete process.env["WORKTABLE_PUBLIC_URL"];
  else process.env["WORKTABLE_PUBLIC_URL"] = savedPublicUrl;
  if (savedHostVerificationToken === undefined)
    delete process.env["WORKTABLE_HOST_VERIFICATION_TOKEN"];
  else
    process.env["WORKTABLE_HOST_VERIFICATION_TOKEN"] =
      savedHostVerificationToken;
  if (savedHosted === undefined) delete process.env["WORKTABLE_HOSTED"];
  else process.env["WORKTABLE_HOSTED"] = savedHosted;
  invalidateServerSettingsCache();
  setAppDirOverride(null);
  setWorkspaceRootOverride(null);
  for (const dir of [appDir, workspaceDir]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe("host verification on REST", () => {
  it("lets a supervised host verify only its two local read paths", async () => {
    process.env["WORKTABLE_PUBLIC_URL"] = "https://worktable.example.com";
    process.env["WORKTABLE_HOST_VERIFICATION_TOKEN"] = "desktop-secret";
    const verification = {
      "X-Worktable-Host-Verification": "desktop-secret",
    };

    for (const path of ["/api/workspace", "/api/spaces"]) {
      const verified = await req(app, "GET", path, {
        headers: verification,
      });
      expect(verified.status).toBe(200);
      expect(verified.json.identity).toMatchObject({
        user: "owner",
        scopes: ["*"],
      });
    }

    expect(
      (
        await req(app, "GET", "/api/workspace", {
          headers: { "X-Worktable-Host-Verification": "wrong-secret" },
        })
      ).status
    ).toBe(401);
    expect(
      (
        await req(app, "POST", "/api/workspace", {
          headers: verification,
        })
      ).status
    ).toBe(401);
    expect(
      (await req(app, "GET", "/rest", { headers: verification })).status
    ).toBe(401);
    expect(
      (await req(app, "GET", "/api/spaces/extra", { headers: verification }))
        .status
    ).toBe(401);

    process.env["WORKTABLE_HOSTED"] = "1";
    expect(
      (await req(app, "GET", "/api/workspace", { headers: verification }))
        .status
    ).toBe(401);
  });
});

describe("exposure mint gate (WORKTABLE_REQUIRE_AUTH)", () => {

  it("401s a bare POST /api/tokens when HOST is non-loopback even without WORKTABLE_REQUIRE_AUTH", async () => {
    // Defense-in-depth: a raw bind to 0.0.0.0 without the CLI flag must still gate
    // the mint route, or token minting is open over the network.
    delete process.env["WORKTABLE_REQUIRE_AUTH"];
    process.env["HOST"] = "0.0.0.0";
    const res = await req(app, "POST", "/api/tokens", {
      body: { scopes: ["*"] },
    });
    expect(res.status).toBe(401);
  });
})
