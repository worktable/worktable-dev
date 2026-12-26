import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import {
  listAgentConnections,
} from "./agent-connection-store.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import {
  pairingRouter,
  resetPairingRateLimitForTests,
} from "./routes/pairing.ts";
import { authSessionRouter } from "./routes/auth-session.ts";
import { createPairingSession } from "./pairing-store.ts";
import {
  createToken,
  listTokens,
  verifyToken,
} from "./token-store.ts";

function buildApp() {
  const app = new Hono();
  app.route("/auth", authSessionRouter);
  app.route("/api/pairing", pairingRouter);
  return app;
}

function jsonReq(
  method: string,
  path: string,
  opts: { cookie?: string; bearer?: string; body?: unknown } = {}
): Request {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (opts.cookie) headers["Cookie"] = opts.cookie;
  if (opts.bearer) headers["Authorization"] = `Bearer ${opts.bearer}`;
  return new Request(`http://localhost${path}`, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

interface CreateResponse {
  id: string;
  code: string;
  expiresAt: string;
  mcpUrl: string;
  client: string | null;
  scopes: string[];
  originSource: string;
  serverOrigin: string;
  target:
    | { kind: "mcp-client"; client: string | null }
    | {
        kind: "agent-adapter";
        adapter: string;
        participantName: string;
        defaultSpaceId?: string;
        workspaceAccess?: true;
      };
}

async function createPairing(
  app: Hono,
  body: Record<string, unknown> = {},
  opts: { cookie?: string; bearer?: string } = {}
): Promise<CreateResponse> {
  const res = await app.fetch(
    jsonReq("POST", "/api/pairing", { ...opts, body })
  );
  if (res.status !== 201) throw new Error(`create failed (${res.status})`);
  return (await res.json()) as CreateResponse;
}

const SAVED_ENV_KEYS = [
  "WORKTABLE_REQUIRE_AUTH",
  "HOST",
  "WORKTABLE_PUBLIC_URL",
  "WORKTABLE_HOSTED",
  "WORKTABLE_RESOURCE_URL",
] as const;

let appDir: string;
let workspaceDir: string;
let savedEnv: Record<string, string | undefined>;
let app: Hono;

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "worktable-pairing-routes-app-"));
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-pairing-routes-ws-"));
  setAppDirOverride(appDir);
  setWorkspaceRootOverride(workspaceDir);
  savedEnv = {};
  for (const key of SAVED_ENV_KEYS) {
    savedEnv[key] = process.env[key];
    delete process.env[key];
  }
  resetPairingRateLimitForTests();
  app = buildApp();
});

afterEach(() => {
  for (const key of SAVED_ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  setAppDirOverride(null);
  setWorkspaceRootOverride(null);
  for (const dir of [appDir, workspaceDir]) {
    if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  }
});

describe("redeem (code surface)", () => {
  it("is single-use (410) and distinguishes expired (410) from unknown (404)", async () => {
    const created = await createPairing(app, {});
    const redeem = () =>
      app.fetch(
        jsonReq("POST", "/api/pairing/redeem", {
          body: { code: created.code, hostname: "devbox" },
        })
      );
    expect((await redeem()).status).toBe(200);
    const again = await redeem();
    expect(again.status).toBe(410);
    expect(((await again.json()) as { code: string }).code).toBe(
      "ALREADY_REDEEMED"
    );

    const { code: expiredCode } = await createPairingSession({
      client: null,
      scopes: ["docs:read"],
      mcpUrl: "http://localhost/mcp",
      ttlMs: 0,
    });
    const expired = await app.fetch(
      jsonReq("POST", "/api/pairing/redeem", { body: { code: expiredCode } })
    );
    expect(expired.status).toBe(410);
    expect(((await expired.json()) as { code: string }).code).toBe("EXPIRED");

    const unknown = await app.fetch(
      jsonReq("POST", "/api/pairing/redeem", { body: { code: "AAAAA-AAAAA" } })
    );
    expect(unknown.status).toBe(404);
  });

  it("reliably and idempotently completes rotation with the pairing bearer", async () => {
    const first = await createPairing(app, {
      client: "codex",
      displayName: "My Codex",
    });
    const firstRedeem = await app.fetch(
      jsonReq("POST", "/api/pairing/redeem", {
        body: { code: first.code, hostname: "devbox" },
      })
    );
    const firstToken = ((await firstRedeem.json()) as { token: string }).token;
    await app.fetch(
      jsonReq("POST", "/api/pairing/complete", {
        bearer: firstToken,
        body: { code: first.code },
      })
    );
    // Reconnecting names nothing: the agent keeps the name it was given.
    const second = await createPairing(app, {
      client: "codex",
      displayName: "Codex",
    });
    const secondRedeem = await app.fetch(
      jsonReq("POST", "/api/pairing/redeem", {
        body: { code: second.code, hostname: "devbox" },
      })
    );
    const secondToken = ((await secondRedeem.json()) as { token: string })
      .token;

    let codexTokens = (await listTokens()).filter(
      (t) => t.agent === "codex@devbox"
    );
    expect(codexTokens).toHaveLength(2);
    expect(codexTokens.filter((t) => !t.revokedAt)).toHaveLength(2);

    const unauthenticated = await app.fetch(
      jsonReq("POST", "/api/pairing/complete", {
        body: { code: second.code },
      })
    );
    expect(unauthenticated.status).toBe(401);

    const unrelated = await createToken({
      scopes: ["docs:*"],
      agent: "cursor@other-machine",
    });
    const mismatched = await app.fetch(
      jsonReq("POST", "/api/pairing/complete", {
        bearer: unrelated.token,
        body: { code: second.code },
      })
    );
    expect(mismatched.status).toBe(409);

    for (let attempt = 0; attempt < 2; attempt++) {
      const completed = await app.fetch(
        jsonReq("POST", "/api/pairing/complete", {
          bearer: secondToken,
          body: { code: second.code },
        })
      );
      expect(completed.status).toBe(200);
    }
    codexTokens = (await listTokens()).filter(
      (t) => t.agent === "codex@devbox"
    );
    expect(codexTokens.filter((t) => !t.revokedAt)).toHaveLength(1);
    expect(await verifyToken(firstToken)).toBeNull();
    expect(await verifyToken(secondToken)).not.toBeNull();
    const connections = await listAgentConnections();
    expect(connections).toEqual([
      expect.objectContaining({
        displayName: "My Codex",
        participant: expect.objectContaining({ name: "My Codex" }),
      }),
    ]);
    const status = await app.fetch(jsonReq("GET", `/api/pairing/${second.id}`));
    const view = (await status.json()) as {
      status: string;
      connectionId?: string;
      events: { event: string }[];
    };
    expect(view.status).toBe("verified");
    // It names the agent it connected, so setup can show that agent.
    expect(view.connectionId).toBe(connections[0]!.id);
    expect(
      view.events.filter((event) => event.event === "verified")
    ).toHaveLength(1);
  });
});

describe("connection requests (an agent asks, the owner approves)", () => {
  async function ask(): Promise<{ code: string; pollToken: string; approvalUrl: string }> {
    const res = await app.fetch(
      jsonReq("POST", "/api/pairing/requests", {
        body: {
          target: {
            kind: "agent-adapter",
            adapter: "hermes",
            installationId: "hci_request_install",
          },
          hostname: "studio",
          name: "Hermes",
        },
      })
    );
    expect(res.status).toBe(201);
    return (await res.json()) as {
      code: string;
      pollToken: string;
      approvalUrl: string;
    };
  }

  async function poll(pollToken: string) {
    const res = await app.fetch(
      jsonReq("POST", "/api/pairing/requests/poll", { body: { pollToken } })
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("pairs an agent with the name, icon, and access its owner approved", async () => {
    const asked = await ask();
    expect(new URL(asked.approvalUrl).pathname).toBe("/connect");
    expect(new URL(asked.approvalUrl).searchParams.get("code")).toBe(asked.code);
    expect((await poll(asked.pollToken)).body).toEqual({ status: "pending" });

    const seen = await app.fetch(
      jsonReq("GET", `/api/pairing/requests/${asked.code}`)
    );
    expect(seen.status).toBe(200);
    const seenText = await seen.text();
    expect(seenText).not.toContain(asked.pollToken);
    expect(JSON.parse(seenText)).toMatchObject({
      request: {
        userCode: asked.code,
        target: { kind: "agent-adapter", adapter: "hermes" },
        hostname: "studio",
        suggestedName: "Hermes",
      },
    });

    // An always-on agent cannot be approved without threads.
    const withoutThreads = await app.fetch(
      jsonReq("POST", `/api/pairing/requests/${asked.code}/approve`, {
        body: {
          displayName: "Ada",
          level: "read-only",
        },
      })
    );
    expect(withoutThreads.status).toBe(400);

    const approved = await app.fetch(
      jsonReq("POST", `/api/pairing/requests/${asked.code}/approve`, {
        body: {
          displayName: "Ada",
          icon: "brain",
          level: "read-reply",
        },
      })
    );
    expect(approved.status).toBe(200);

    const delivered = await poll(asked.pollToken);
    const pairingCode = delivered.body["code"];
    expect(delivered.body["status"]).toBe("approved");
    expect(typeof pairingCode).toBe("string");
    // If that answer is lost, the agent's next poll gets the same code: one
    // pairing, not a second one.
    expect((await poll(asked.pollToken)).body).toEqual({
      status: "approved",
      code: pairingCode,
    });

    const redeemed = await app.fetch(
      jsonReq("POST", "/api/pairing/redeem", {
        body: {
          code: pairingCode,
          hostname: "studio",
          installationId: "hci_request_install",
        },
      })
    );
    expect(redeemed.status).toBe(200);
    const payload = (await redeemed.json()) as { token: string; participantName: string };
    expect(payload.participantName).toBe("Ada");
    const completed = await app.fetch(
      jsonReq("POST", "/api/pairing/complete", {
        bearer: payload.token,
        body: { code: pairingCode },
      })
    );
    expect(completed.status).toBe(200);
    expect(await listAgentConnections()).toMatchObject([
      {
        displayName: "Ada",
        platform: "hermes",
        icon: "brain",
        mode: "always-on",
        access: "read-reply",
      },
    ]);
  });
});

describe("create (owner surface)", () => {

  it("keeps two installations on one host apart, and rotates only the one that pairs again", async () => {
    const redeemAdapter = async (installationId: string) => {
      const created = await createPairing(app, {
        target: {
          kind: "agent-adapter",
          adapter: "openclaw",
          participantName: "Atlas",
        },
      });
      const response = await app.fetch(
        jsonReq("POST", "/api/pairing/redeem", {
          body: {
            code: created.code,
            hostname: "shared-container-host",
            installationId,
          },
        })
      );
      expect(response.status).toBe(200);
      const token = ((await response.json()) as { token: string }).token;
      const completed = await app.fetch(
        jsonReq("POST", "/api/pairing/complete", {
          bearer: token,
          body: { code: created.code },
        })
      );
      expect(completed.status).toBe(200);
      return token;
    };

    const firstToken = await redeemAdapter("oci_installation_alpha");
    const secondToken = await redeemAdapter("oci_installation_beta");
    const initialConnections = await listAgentConnections();
    const initialFirst = initialConnections.find(
      (connection) =>
        connection.target.kind === "agent-adapter" &&
        connection.target.installationId === "oci_installation_alpha"
    )!;
    expect(initialConnections).toHaveLength(2);

    const rotatedFirst = await redeemAdapter("oci_installation_alpha");
    expect(await verifyToken(firstToken)).toBeNull();
    expect((await verifyToken(rotatedFirst))?.agent).toBe(
      "openclaw@oci_installation_alpha"
    );
    expect(await verifyToken(secondToken)).not.toBeNull();
    const rotatedConnections = await listAgentConnections();
    const rotatedConnection = rotatedConnections.find(
      (connection) =>
        connection.target.kind === "agent-adapter" &&
        connection.target.installationId === "oci_installation_alpha"
    )!;
    expect(rotatedConnections).toHaveLength(2);
    expect(rotatedConnection.id).toBe(initialFirst.id);
  });
})

describe("progress (code surface)", () => {
  it("does NOT revoke on a plain failed event, even without a config_written report", async () => {
    // The config_written report is best-effort; a dropped report followed by
    // a verification failure must not kill the credential the agent's
    // just-written config is carrying.
    const created = await createPairing(app, { client: "codex" });
    await app.fetch(
      jsonReq("POST", "/api/pairing/redeem", {
        body: { code: created.code, hostname: "devbox" },
      })
    );
    await app.fetch(
      jsonReq("POST", "/api/pairing/progress", {
        body: { code: created.code, event: "failed", detail: "verify timeout" },
      })
    );
    const token = (await listTokens()).find((t) => t.agent === "codex@devbox");
    expect(token?.revokedAt).toBeNull();
  });
})
