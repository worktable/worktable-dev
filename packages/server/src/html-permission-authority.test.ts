import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ownerIdentity } from "./auth.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { dispatchOperation } from "./mcp/dispatcher.ts";
import { documentsRouter } from "./routes/documents.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { widgetsRouter } from "./routes/widgets.ts";
import { buildRecordCollectionSchema, createRecord, writeRecordCollectionSchema } from "./record-store.ts";
import type { TokenIdentity } from "./token-store.ts";
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts";
import { updateWidgetMetadata } from "./widget-store.ts";
import { isPersonWriter } from "./html-permission-authority.ts";

const testDir = join(tmpdir(), `worktable-html-permissions-${Date.now()}`);
const appDir = join(tmpdir(), `worktable-html-permissions-app-${Date.now()}`);
const html = '<!doctype html><html><head></head><body><script>fetch("https://example.com/data.json").catch(() => {})</script></body></html>';

function agent(scopes: string[]): TokenIdentity {
  return {
    user: "owner",
    workspace: testDir,
    credentialClass: "resource",
    scopes,
    agent: "claude-code",
    principal: { id: "agent:claude-code", type: "agent", displayName: "Claude Code", authorizedBy: "local:owner" },
  };
}

describe("who may grant an HTML Doc its permissions", () => {
  let app: Hono;
  let caller: TokenIdentity;
  const previousPreview = process.env["WORKTABLE_MCP_PREVIEW"];

  async function req(method: string, path: string, body?: unknown) {
    const res = await app.fetch(new Request(`http://localhost${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    }));
    const text = await res.text();
    const json = (res.headers.get("content-type") ?? "").includes("json") && text ? JSON.parse(text) : null;
    return { status: res.status, json, headers: res.headers };
  }

  beforeEach(async () => {
    process.env["WORKTABLE_MCP_PREVIEW"] = "0";
    setWorkspaceRootOverride(testDir);
    setAppDirOverride(appDir);
    ensureWorkspaceManifest();
    mkdirSync(join(testDir, "spaces"), { recursive: true });
    caller = ownerIdentity();
    app = new Hono();
    app.use("*", async (c, next) => {
      c.set("identity", caller);
      await next();
    });
    app.onError((err, c) => c.json({ error: err.message, code: "INTERNAL_ERROR" }, 500));
    app.route("/api/spaces", spacesRouter);
    app.route("/api/spaces/:spaceId/widgets", widgetsRouter);
    app.route("/api/spaces/:spaceId/documents", documentsRouter);
    await req("POST", "/api/spaces", { name: "Meta" });
  });

  afterEach(() => {
    if (previousPreview === undefined) delete process.env["WORKTABLE_MCP_PREVIEW"];
    else process.env["WORKTABLE_MCP_PREVIEW"] = previousPreview;
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
    if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true });
  });

  it("lets a page read at once and asks a person before it edits Records or reaches a site, and the answer holds", async () => {
    await writeRecordCollectionSchema("meta", buildRecordCollectionSchema({ id: "tasks", fields: { title: { type: "string" } }, createdBy: "test" }));
    await createRecord("meta", "tasks", { id: "t1", data: { title: "First" } });
    const page = async () => (await req("GET", "/api/spaces/meta/documents/page?path=board")).json.page;
    const csp = async () => (await req("GET", `/api/spaces/meta/widgets/board/content?rev=${(await page()).revision}`)).headers.get("content-security-policy") ?? "";
    const pageUpdate = () => req("PATCH", "/api/spaces/meta/widgets/board/records/tasks/t1", { data: { title: "Changed" } });
    const sourceRevision = async () =>
      ((await dispatchOperation("html.read", { spaceId: "meta", widgetId: "board", includeHtml: false }, { surface: "released" })) as { revision: string }).revision;
    const agentWrite = async (args: Record<string, unknown>) =>
      (await dispatchOperation("html.update", { spaceId: "meta", widgetId: "board", ...args }, { surface: "released" as const, identity: agent(["*"]), principal: agent(["*"]).principal })) as { warnings: Array<{ code: string }> };

    const created = await dispatchOperation(
      "html.create",
      { spaceId: "meta", id: "board", name: "Board", html, permissions: { records: { tasks: { read: true, update: true } } } },
      { surface: "released" as const, identity: agent(["*"]), principal: agent(["*"]).principal }
    ) as { warnings: Array<{ code: string }> };
    expect(created.warnings.map((warning) => warning.code)).toContain("access_requested");
    // Reading works at once; the edit and the site the code names wait.
    expect((await req("POST", "/api/spaces/meta/widgets/board/records/tasks/query", {})).status).toBe(200);
    expect((await pageUpdate()).json.code).toBe("NEEDS_APPROVAL");
    expect((await page()).pageAccess.asks).toEqual({ by: "Claude Code", at: expect.any(String), records: [{ collection: "tasks", name: "tasks", actions: ["update"] }], sites: ["example.com"] });
    expect(await csp()).toContain("connect-src 'self';");
    // A collection the page never named is closed to it.
    expect((await req("POST", "/api/spaces/meta/widgets/board/records/secrets/query", {})).json.missingPermission).toBe("permissions.records.secrets.read");

    // Only a person answers, and a token labelled as one isn't.
    const labelled: TokenIdentity = { ...agent(["*"]), agent: null, principal: { id: "member:sam", type: "human", displayName: "Sam" } };
    for (const who of [agent(["*"]), labelled]) {
      caller = who;
      expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { collection: "tasks", allow: true, actions: ["update"] } })).status).toBe(403);
    }
    caller = ownerIdentity();
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { collection: "tasks", allow: true, actions: ["update"] } })).status).toBe(200);
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { site: "example.com", allow: true } })).status).toBe(200);
    expect((await pageUpdate()).status).toBe(200);
    expect(await csp()).toContain("https://example.com");
    expect((await page()).pageAccess.asks).toBeUndefined();

    // The answer holds through the agent's next edit; asking for more asks for that part only.
    await agentWrite({ html: `${html}<!-- edit -->`, expectedRevision: await sourceRevision() });
    expect((await pageUpdate()).status).toBe(200);
    expect(await csp()).toContain("https://example.com");
    await agentWrite({ permissions: { records: { tasks: { read: true, update: true, delete: true } } } });
    expect((await page()).pageAccess.asks.records).toEqual([{ collection: "tasks", name: "tasks", actions: ["delete"] }]);
    // An Allow adds what the person was shown; an edit the page gave up, or
    // one asked for after they looked, isn't part of it.
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { collection: "tasks", allow: true, actions: ["delete"] } })).status).toBe(200);
    await agentWrite({ permissions: { records: { tasks: { read: true, update: true } } } });
    await agentWrite({ permissions: { records: { tasks: { read: true, create: true, update: true } } } });
    const shown = (await page()).pageAccess.asks.records[0].actions;
    await agentWrite({ permissions: { records: { tasks: { read: true, create: true, update: true, delete: true } } } });
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { collection: "tasks", allow: true, actions: shown } })).status).toBe(200);
    expect((await page()).pageAccess.uses).toContainEqual(expect.objectContaining({ kind: "records", collection: "tasks", actions: ["create", "update"], on: true }));
    expect((await page()).pageAccess.asks.records).toEqual([{ collection: "tasks", name: "tasks", actions: ["delete"] }]);

    // Denied, an ask isn't asked again and the page keeps the edits it had; switched off, they stop.
    const everyEdit = { permissions: { records: { tasks: { read: true, create: true, update: true, delete: true } } } };
    await agentWrite(everyEdit);
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { collection: "tasks", allow: false, actions: ["delete"] } })).status).toBe(200);
    expect((await pageUpdate()).status).toBe(200);
    const again = await agentWrite(everyEdit);
    expect(again.warnings.map((warning) => warning.code)).toContain("access_turned_down");
    expect((await page()).pageAccess.asks).toBeUndefined();
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { collection: "tasks", allow: false } })).status).toBe(200);
    expect((await pageUpdate()).status).toBe(403);
    expect((await page()).pageAccess.uses).toContainEqual(expect.objectContaining({ kind: "records", collection: "tasks", on: false }));
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { access: { site: "example.com", allow: false } })).status).toBe(200);
    expect(await csp()).not.toContain("example.com");

    // A site the open page tried becomes a request, by its name only.
    expect((await req("PATCH", "/api/spaces/meta/widgets/board", { triedSite: "api.github.com" })).status).toBe(200);
    expect((await page()).pageAccess.asks.sites).toEqual(["api.github.com"]);
    // A person's own save doesn't ask again for a site someone turned off.
    expect((await req("PUT", "/api/spaces/meta/widgets/board", { name: "Board", html: `${html}<!-- person -->`, expectedRevision: await sourceRevision() })).status).toBe(200);
    expect((await page()).pageAccess.asks.sites).toEqual(["api.github.com"]);
  }, 60_000);

  it("keeps an older any-website answer until an agent changes the code", async () => {
    // A person's own write could turn on any website before sites were named.
    expect((await req("POST", "/api/spaces/meta/widgets", { id: "feed", name: "Feed", html, permissions: { network: true } })).status).toBe(201);
    const open = async () => {
      const page = (await req("GET", "/api/spaces/meta/documents/page?path=feed")).json.page;
      return (await req("GET", `/api/spaces/meta/widgets/feed/content?rev=${page.revision}`)).headers.get("content-security-policy") ?? "";
    };
    expect(await open()).toContain("https:");
    await dispatchOperation("html.rename", { spaceId: "meta", widgetId: "feed", name: "Feed v2" }, { surface: "released" as const, identity: agent(["*"]), principal: agent(["*"]).principal });
    expect(await open()).toContain("https:");
    const revision = ((await dispatchOperation("html.read", { spaceId: "meta", widgetId: "feed", includeHtml: false }, { surface: "released" })) as { revision: string }).revision;
    await dispatchOperation("html.update", { spaceId: "meta", widgetId: "feed", html: `${html}<!-- edit -->`, expectedRevision: revision }, { surface: "released" as const, identity: agent(["*"]), principal: agent(["*"]).principal });
    expect(await open()).not.toContain("https:");

    // Answering an older any-website request leaves the page's other asks.
    expect((await req("POST", "/api/spaces/meta/widgets", { id: "old", name: "Old", html: "<!doctype html><html><body></body></html>" })).status).toBe(201);
    const stored = await updateWidgetMetadata("meta", "old", {
      pageAccess: { permissions: { network: false, records: {}, state: { read: true, write: true } }, requests: { network: true, records: { tasks: ["update"] } } },
    });
    stored.release?.();
    const oldPage = async () => (await req("GET", "/api/spaces/meta/documents/page?path=old")).json.page;
    expect((await req("PATCH", "/api/spaces/meta/widgets/old", { allowNetwork: true, revision: (await oldPage()).revision })).status).toBe(200);
    expect((await oldPage()).pageAccess.asks.records).toEqual([expect.objectContaining({ collection: "tasks", actions: ["update"] })]);
    // An Allow from a page that was already answered, as from a second tab, doesn't count.
    expect((await req("PATCH", "/api/spaces/meta/widgets/old", { allowNetwork: false })).status).toBe(200);
    expect((await req("PATCH", "/api/spaces/meta/widgets/old", { allowNetwork: true, revision: (await oldPage()).revision })).status).toBe(409);
  }, 30_000);

  it("counts people by how they signed in, not by a token's label", () => {
    const human = { agent: null, principal: { id: "member:sam", type: "human" as const, displayName: "Sam" } };
    expect(isPersonWriter(ownerIdentity())).toBe(true);
    expect(isPersonWriter({ ...human, credentialClass: "browser" })).toBe(true);
    expect(isPersonWriter({ ...human, credentialClass: "local", team: { worktableId: "w", memberId: "m" } })).toBe(true);
    expect(isPersonWriter({ ...human, credentialClass: "local", team: { worktableId: "w", memberId: "m", agentId: "a" } })).toBe(false);
    expect(isPersonWriter({ ...human, credentialClass: "local", principal: { ...human.principal, id: "local-token:abc" } })).toBe(false);
    expect(isPersonWriter({ ...human, credentialClass: "resource" })).toBe(false);
    expect(isPersonWriter(agent(["*"]))).toBe(false);
  });

  it("lets a write grant only the Record access its writer holds", async () => {
    const write = (scopes: string[], records: Record<string, Record<string, boolean>>) =>
      dispatchOperation(
        "html.create",
        { spaceId: "meta", id: "board", name: "Board", html, permissions: { records } },
        { surface: "released", scopes }
      );
    await expect(write(["widgets:write"], { "*": { read: true } })).rejects.toThrow("needs records:read");
    await expect(write(["widgets:write", "records:read"], { tasks: { read: true, update: true } })).rejects.toThrow("needs records:write");
    expect((await req("GET", "/api/spaces/meta/widgets/board")).status).toBe(404);
    await write(["widgets:write", "records:read"], { tasks: { read: true } });

    // Editing the code counts as granting the access the Doc keeps.
    caller = agent(["widgets:write"]);
    const edited = await req("PUT", "/api/spaces/meta/widgets/board", { name: "Board", html: `${html}<!-- edit -->` });
    expect(edited.status).toBe(403);
    expect(edited.json.missingScope).toBe("records:read");

    // A restore keeps the edits a person allowed since, so its restorer must hold them too.
    caller = ownerIdentity();
    const source = async () =>
      ((await dispatchOperation("html.read", { spaceId: "meta", widgetId: "board", includeHtml: false }, { surface: "released" })) as { revision: string }).revision;
    expect((await req("PUT", "/api/spaces/meta/widgets/board", {
      name: "Board", html: `${html}<!-- person -->`, permissions: { records: { tasks: { read: true, update: true } } }, expectedRevision: await source(),
    })).status).toBe(200);
    const versions = (await req("GET", "/api/spaces/meta/widgets/board/versions")).json.versions as Array<{ id: string; operation: string }>;
    const first = versions.find((version) => version.operation === "create")!;
    caller = agent(["widgets:write", "records:read"]);
    const restored = await req("POST", `/api/spaces/meta/widgets/board/versions/${first.id}/restore`, { expectedRevision: await source() });
    expect(restored.status).toBe(403);
    expect(restored.json.missingScope).toBe("records:write");
  });
});
