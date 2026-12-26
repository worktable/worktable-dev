import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { JSDOM } from "jsdom";
import { join } from "node:path";
import { Hono } from "hono";
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { widgetsRouter } from "./routes/widgets.ts";
import { documentsRouter } from "./routes/documents.ts";
import { buildRecordCollectionSchema, createRecord, updateRecord, writeRecordCollectionSchema } from "./record-store.ts";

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

/** The revision a replace names: the ETag of the source a client read. */
async function sourceRevision(app: Hono, path: string): Promise<string> {
  const read = await app.fetch(new Request(`http://localhost${path}/content?format=raw`));
  return (read.headers.get("etag") ?? "").replace(/"/g, "");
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

  it("suggests missing record permissions inferred from worktable.records usage", async () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}</style></head><body><button id="load">Load</button><script>document.getElementById('load').addEventListener('click', async () => { await worktable.records.query("tasks"); await worktable.records.create("tasks", { title: "Review" }); });</script></body></html>`;
    const createRes = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "record-permission-hints",
      name: "Record Permission Hints",
      html,
      permissions: { records: { tasks: { read: true } } },
    });

    expect(createRes.status).toBe(201);
    const permissionWarnings = createRes.json.warnings.filter((issue: { code: string }) => issue.code === "missing_record_permission");
    expect(permissionWarnings).toHaveLength(1);
    expect(permissionWarnings[0].message).toContain("tasks");
    expect(permissionWarnings[0].message).toContain("create");
    expect(permissionWarnings[0].hint).toContain("permissions.records.tasks.create");
    expect(permissionWarnings[0].suggestedPermissions.records.tasks.create).toBe(true);

    // A replace names the revision of the source it read.
    const path = "/api/spaces/meta/widgets/record-permission-hints";
    const read = await sourceRevision(app, path);
    expect(read).toMatch(/^html:sha256:/);
    const update = {
      name: "Record Permission Hints",
      html,
      permissions: { records: { tasks: { read: true, create: true } } },
    };
    const unnamed = await req(app, "PUT", path, update);
    expect(unnamed.status).toBe(428);
    expect(unnamed.json.code).toBe("REVISION_REQUIRED");
    const updateRes = await req(app, "PUT", path, { ...update, expectedRevision: read });
    expect(updateRes.status).toBe(200);
    expect(updateRes.json.warnings.some((issue: { code: string }) => issue.code === "missing_record_permission")).toBe(false);

    // Someone else replaced it since this writer read it: refused with the
    // revision it is at now, and their HTML stays.
    const replaced = await req(app, "PUT", path, {
      ...update,
      html: html.replace("Load", "Reload"),
      expectedRevision: await sourceRevision(app, path),
    });
    expect(replaced.status).toBe(200);
    const stale = await req(app, "PUT", path, { ...update, expectedRevision: read });
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "REVISION_CHANGED", revision: replaced.json.revision });
    expect(await sourceRevision(app, path)).toBe(replaced.json.revision);
    expect((await req(app, "GET", `${path}/content?format=raw`)).text).toContain("Reload");
  });

  it("injects a runtime that prevents unsafe form navigation and reports diagnostics", async () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}</style></head><body><form id="task-form"><input name="title"><button>Save</button></form></body></html>`;
    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "runtime-form",
      name: "Runtime Form",
      html,
    });

    const contentRes = await req(app, "GET", "/api/spaces/meta/widgets/runtime-form/content?theme=light");
    expect(contentRes.status).toBe(200);
    const dom = new JSDOM(contentRes.text, { url: "http://localhost/api/spaces/meta/widgets/runtime-form/content", runScripts: "dangerously" } as ConstructorParameters<typeof JSDOM>[1]);
    const form = dom.window.document.querySelector("form");
    expect(form).not.toBeNull();
    const event = new dom.window.Event("submit", { bubbles: true, cancelable: true });
    form!.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    const runtime = dom.window as unknown as { worktable: unknown; agentdash: unknown };
    expect(runtime.worktable).toBeDefined();
    expect(runtime.agentdash).toBe(runtime.worktable);
    const diagnostics = (dom.window as unknown as { __worktableDiagnostics: Array<{ code: string }> }).__worktableDiagnostics;
    expect(diagnostics.some((diagnostic) => diagnostic.code === "form_submit_intercepted")).toBe(true);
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

  it("takes the frame's key off its address before the page reads it, and names it in the handshake", async () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><script>window.seenHash = location.hash</script></body></html>`;
    await req(app, "POST", "/api/spaces/meta/widgets", { id: "keyed", name: "Keyed", html });
    const contentRes = await req(app, "GET", "/api/spaces/meta/widgets/keyed/content?theme=light");
    const key = "0123456789abcdef0123456789abcdef";
    let handshake: (data: { frameKey?: string }) => void = () => {};
    const handshook = new Promise<{ frameKey?: string }>((resolve) => { handshake = resolve; });
    const dom = new JSDOM(contentRes.text, {
      url: `http://localhost/api/spaces/meta/widgets/keyed/content#wtk-${key}~3`,
      runScripts: "dangerously",
      beforeParse(window: Window) {
        // The frame's parent is the app; here it is the window itself.
        window.addEventListener("message", (event) => {
          const data = event.data as { type?: string; frameKey?: string };
          if (data?.type === "worktable.navigation.handshake") handshake(data);
        });
      },
    } as ConstructorParameters<typeof JSDOM>[1]);
    expect(await handshook).toEqual(expect.objectContaining({ frameKey: key }));
    // The page sees its own place, not the key.
    expect((dom.window as unknown as { seenHash: string }).seenHash).toBe("#3");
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

  it("locks scriptless HTML docs to their injected runtime hash while keeping scripted pages unsafe-inline", async () => {
    const staticHtml =
      '<!doctype html><html><head></head><body><!-- <script>ignored</script> --><a href="https://mobbin.com/screens/1">Ref</a></body></html>';
    const createdStatic = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "static-refs",
      name: "Static Refs",
      html: staticHtml,
    });
    expect(createdStatic.status).toBe(201);
    const staticRes = await req(app, "GET", "/api/spaces/meta/widgets/static-refs/content");
    const staticCsp = staticRes.headers.get("content-security-policy") ?? "";
    expect(staticCsp).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/);
    expect(staticCsp).not.toContain("script-src 'unsafe-inline'");
    expect(staticCsp).not.toContain("allow-popups");
    expect(staticRes.text).toContain('"scripted":false');

    for (const [id, html] of [
      ["script-tag", "<!doctype html><body><script>window.x=1</script></body>"],
      ["inline-handler", '<!doctype html><body><button onclick="alert(1)">Go</button></body>'],
      ["js-url", '<!doctype html><body><a href="&#x6a;avascript:alert(1)">Go</a></body>'],
    ] as const) {
      const created = await req(app, "POST", "/api/spaces/meta/widgets", {
        id,
        name: id,
        html,
      });
      expect(created.status).toBe(201);
      const res = await req(app, "GET", `/api/spaces/meta/widgets/${id}/content`);
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toContain("script-src 'unsafe-inline'");
      expect(csp).not.toContain("allow-popups");
      expect(res.text).toContain('"scripted":true');
    }
  });
});
