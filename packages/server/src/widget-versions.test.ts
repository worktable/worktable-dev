import { writeWorkspaceManifest as writeLegacyFixtureManifest } from "./workspace.ts"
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
import { getWidgetProvenance } from "./widget-version-store.ts";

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
  return { status: res.status, text, json: contentType.includes("json") && text ? JSON.parse(text) : null };
}

/** Replace an HTML Doc as a client does: from the revision of the source it read. */
async function replaceHtml(app: Hono, path: string, body: Record<string, unknown>) {
  const read = await app.fetch(new Request(`http://localhost${path}/content?format=raw`));
  const expectedRevision = (read.headers.get("etag") ?? "").replace(/"/g, "");
  return req(app, "PUT", path, { ...body, expectedRevision });
}

const HTML_V1 = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-text:#111}html[data-theme="dark"]{--ad-bg:#111;--ad-text:#eee}body{background:var(--ad-bg);color:var(--ad-text)}</style></head><body><p>v1</p></body></html>`;
const HTML_V2 = HTML_V1.replace("<p>v1</p>", "<p>v2</p>");

const testDir = join(tmpdir(), `worktable-widget-versions-${Date.now()}`);
const appDir = join(tmpdir(), `worktable-widget-versions-app-${Date.now()}`);

describe("widget version history", () => {
  let app: Hono;

  beforeEach(async () => {
    setWorkspaceRootOverride(testDir);
    setAppDirOverride(appDir);
    writeLegacyFixtureManifest({ ...ensureWorkspaceManifest(), version: 1 });
    mkdirSync(join(testDir, "spaces"), { recursive: true });
    app = buildTestApp();
    await req(app, "POST", "/api/spaces", { name: "Meta" });
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
    if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true });
  });

  it("restores a version round-trip including permissions, bypassing the validation gate", async () => {
    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "plans/q3", name: "Q3", html: HTML_V1,
      permissions: { records: { tasks: { read: true } } },
    });
    await replaceHtml(app, "/api/spaces/meta/widgets/plans/q3", {
      name: "Q3 narrowed", html: HTML_V2,
      permissions: { records: {} },
    });
    const versions = (await req(app, "GET", "/api/spaces/meta/widgets/plans/q3/versions?all=true")).json.versions;
    const createVersion = versions.find((v: { operation: string }) => v.operation === "create");

    // A restore replaces the page, so it names the revision it is based on:
    // none is refused as missing, a stale one with the current revision, and
    // the page stays.
    const restorePath = `/api/spaces/meta/widgets/plans/q3/versions/${createVersion.id}/restore`;
    const unnamed = await req(app, "POST", restorePath, {});
    expect(unnamed.status).toBe(428);
    expect(unnamed.json.code).toBe("REVISION_REQUIRED");
    const current = (await app.fetch(new Request("http://localhost/api/spaces/meta/widgets/plans/q3/content?format=raw"))).headers.get("etag")?.replace(/"/g, "");
    const stale = await req(app, "POST", restorePath, { expectedRevision: "html:sha256:stale" });
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ code: "REVISION_CHANGED", revision: current });
    expect((await req(app, "GET", "/api/spaces/meta/widgets/plans/q3/content?format=raw")).text).toContain("<p>v2</p>");

    const restore = await req(app, "POST", restorePath, { expectedRevision: current });
    expect(restore.status).toBe(200);
    expect(restore.json.widget.name).toBe("Q3");
    // Old HTML reads what it used to; edits and sites stay as people answered.
    expect(restore.json.widget.permissions.records.tasks.read).toBe(true);

    const html = await req(app, "GET", "/api/spaces/meta/widgets/plans/q3/content?format=raw");
    expect(html.status).toBe(200);
    expect(html.text).toContain("<p>v1</p>");
    // A look at an old version shows it without the bridge to live data.
    const preview = await app.fetch(new Request(`http://localhost/api/spaces/meta/widgets/plans/q3/versions/${createVersion.id}/content?theme=dark`));
    expect(preview.status).toBe(200);
    expect(await preview.text()).not.toContain("worktable.api.request");
    // Restore recorded its own version, marked as a restore checkpoint chain.
    const after = (await req(app, "GET", "/api/spaces/meta/widgets/plans/q3/versions?all=true")).json.versions;
    expect(after.length).toBe(3);
    expect(after[0].source).toBe("version-restore");
  });

  it("keeps recovery history when index.html is missing until the widget is explicitly deleted", async () => {
    const { recordExternalWidgetChange } = await import("./widget-version-store.ts");
    const { rm } = await import("node:fs/promises");
    await req(app, "POST", "/api/spaces/meta/widgets", { id: "tracker", name: "Tracker", html: HTML_V1 });
    // A transient/in-flight state: index.html gone but widget.yaml remains.
    await rm(join(testDir, "spaces", "meta", "widgets", "tracker", "index.html"), { force: true });
    await recordExternalWidgetChange("meta", "tracker");
    // NOT a delete → history and provenance survive.
    expect(await getWidgetProvenance("meta", "tracker")).toBeDefined();
    expect(existsSync(join(testDir, "versions", "meta", "widgets", "tracker"))).toBe(true);
    // Explicit deletion remains the escape hatch for this supported degraded
    // state and retires the generation that the watcher deliberately kept.
    expect((await req(app, "DELETE", "/api/spaces/meta/widgets/tracker")).status).toBe(200);
    expect((await req(app, "GET", "/api/spaces/meta/widgets/tracker/versions?all=true")).status).toBe(404);
  });
});
