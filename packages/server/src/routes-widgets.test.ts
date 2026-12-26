import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { widgetsRouter } from "./routes/widgets.ts";
import { documentsRouter } from "./routes/documents.ts";
import { buildRecordCollectionSchema, createRecord, updateRecord, writeRecordCollectionSchema } from "./record-store.ts";
import { readFile } from "node:fs/promises";

async function sourceRevision(app: Hono, path: string): Promise<string> {
  const read = await app.fetch(new Request(`http://localhost${path}/content?format=raw`));
  return (read.headers.get("etag") ?? "").replace(/"/g, "");
}

function buildTestApp() {
  const app = new Hono();
  // Route behavior fixtures enter after the production identity boundary.
  app.use("*", async (c, next) => {
    c.set("identity", ownerIdentity());
    await next();
  });
  app.onError((err, c) => c.json({ error: err.message, code: "INTERNAL_ERROR" }, 500));
  app.route("/api/spaces", spacesRouter);
  app.route("/api/spaces/:spaceId/widgets", widgetsRouter);
  app.route("/api/spaces/:spaceId/documents", documentsRouter);
  return app;
}

async function req(app: Hono, method: string, path: string, body?: unknown) {
  const res = await app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  }));
  const text = await res.text();
  const contentType = res.headers.get("content-type") ?? "";
  return { status: res.status, text, json: contentType.includes("json") && text ? JSON.parse(text) : null, headers: res.headers };
}

const testDir = join(tmpdir(), `worktable-widget-routes-${Date.now()}`);
const appDir = join(tmpdir(), `worktable-widget-routes-app-${Date.now()}`);

describe("widget REST routes", () => {
  let app: Hono;

  beforeEach(async () => {
    const spacesDir = join(testDir, "spaces");
    setWorkspaceRootOverride(testDir);
    setAppDirOverride(appDir);
    ensureWorkspaceManifest();
    mkdirSync(spacesDir, { recursive: true });
    app = buildTestApp();
    await req(app, "POST", "/api/spaces", { name: "Meta" });
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
    if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true });
  });

  it("refuses a page's write over a field someone changed since the page read it", async () => {
    await writeRecordCollectionSchema("meta", buildRecordCollectionSchema({ id: "queue", fields: { status: { type: "string" }, note: { type: "string" } }, createdBy: "test" }));
    await createRecord("meta", "queue", { id: "q1", data: { status: "pending", note: "" } });
    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "board", name: "Board", html: "<!doctype html><p>Board</p>",
      permissions: { records: { queue: { read: true, update: true } } },
    });
    const read = await req(app, "POST", "/api/spaces/meta/widgets/board/records/queue/query", {});
    const revision = read.json.records[0].revision as string;
    expect(revision).toBeString();
    // Someone else changes the status after the page read it.
    expect((await updateRecord("meta", "queue", "q1", { data: { status: "posted" }, updatedBy: "agent:codex" })).error).toBeNull();

    const skip = await req(app, "PATCH", "/api/spaces/meta/widgets/board/records/queue/q1", { data: { status: "skipped" }, ifRevision: revision });
    expect(skip.status).toBe(409);
    expect(skip.json.code).toBe("RECORD_CHANGED");
    expect(skip.json.error).toContain("status was changed");
    expect(skip.json.record.data.status).toBe("posted");
    // A field nobody changed since still saves.
    const note = await req(app, "PATCH", "/api/spaces/meta/widgets/board/records/queue/q1", { data: { note: "seen" }, ifRevision: revision });
    expect(note.status).toBe(200);
    expect(note.json.record.data).toEqual({ status: "posted", note: "seen" });
    expect(note.json.record.revision).toBeString();
  });

  it("gates data requests on network permission while keeping external code blocked", async () => {
    const html = '<!doctype html><html><head></head><body><script>fetch("https://example.com/data.json").catch(() => {})</script></body></html>';
    const created = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "network-data", name: "Network data", html, permissions: { network: true },
    });
    expect(created.status).toBe(201);
    // The browser keeps a frame asked for by its current revision.
    const revision = async () =>
      (await req(app, "GET", "/api/spaces/meta/documents/page?path=network-data")).json.page.revision as string;
    const networkRevision = await revision();
    const enabled = await req(app, "GET", `/api/spaces/meta/widgets/network-data/content?rev=${networkRevision}`);
    expect(enabled.headers.get("content-security-policy")).toContain("connect-src 'self' ws: wss: https:");
    expect(enabled.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");

    const revoked = await req(app, "PUT", "/api/spaces/meta/widgets/network-data", {
      name: "Network data", html, permissions: { network: false },
      expectedRevision: await sourceRevision(app, "/api/spaces/meta/widgets/network-data"),
    });
    expect(revoked.status).toBe(200);
    // Same source, new CSP: a new revision, and the old one is not kept.
    const localRevision = await revision();
    expect(localRevision).not.toBe(networkRevision);
    const disabled = await req(app, "GET", `/api/spaces/meta/widgets/network-data/content?rev=${networkRevision}`);
    expect(disabled.headers.get("content-security-policy")).toContain("connect-src 'self';");
    expect(disabled.headers.get("cache-control")).toBe("private, no-cache");

    for (const external of [
      '<script>import("https://example.com/code.js")</script>',
      '<script src="https://example.com/code.js"></script>',
      '<link rel="stylesheet" href="https://example.com/style.css">',
      '<img src="https://example.com/image.png">',
    ]) {
      const rejected = await req(app, "PUT", "/api/spaces/meta/widgets/network-data", {
        name: "Network data", html: `<!doctype html><html><head></head><body>${external}</body></html>`,
        permissions: { network: true },
        expectedRevision: await sourceRevision(app, "/api/spaces/meta/widgets/network-data"),
      });
      expect(rejected.status).toBe(400);
      expect(rejected.json.warnings.some((issue: { severity: string; code: string }) => issue.severity === "error" && issue.code.startsWith("external_"))).toBe(true);
    }
    expect(await readFile(join(testDir, "spaces", "meta", "docs", "network-data.html"), "utf8")).toBe(html);
  });
});
