import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { ensureWorkspaceManifest, setWorkspaceRootOverride, writeWorkspaceManifest } from "./workspace.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { widgetsRouter } from "./routes/widgets.ts";
import { annotationsRouter } from "./routes/annotations.ts";
import { notifyWorkspaceChange } from "./workspace-events.ts";
import { readDocumentPage } from "./document-page-service.ts";
import { readDocumentInventory } from "./document-inventory.ts";
import { readDocumentAnnotationsV2, readDocumentPortableStateV2 } from "./document-data-v2.ts";
import { buildDocumentCatalog } from "./document-catalog.ts";
import { readDoc, writeDoc } from "./store.ts";
import { recordDocAlias } from "./doc-aliases.ts";
import {
  listWidgetVersions,
  recordExternalWidgetChange,
} from "./widget-version-store.ts";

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
  app.route("/api/spaces/:spaceId/annotations", annotationsRouter);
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

const VALID_HTML = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}body{background:var(--ad-bg);color:var(--ad-text)}</style></head><body><p>hi</p></body></html>`;

const testDir = join(tmpdir(), `worktable-widget-nested-${Date.now()}`);
const appDir = join(tmpdir(), `worktable-widget-nested-app-${Date.now()}`);

describe("path-style widget ids", () => {
  let app: Hono;

  beforeEach(async () => {
    setWorkspaceRootOverride(testDir);
    setAppDirOverride(appDir);
    ensureWorkspaceManifest();
    mkdirSync(join(testDir, "spaces"), { recursive: true });
    app = buildTestApp();
    await req(app, "POST", "/api/spaces", { name: "Meta" });
  });

  it("serves a directly added V2 HTML file through the collision-free compatibility route", async () => {
    writeWorkspaceManifest({ ...ensureWorkspaceManifest(), version: 1 })
    const legacyDirect = join(
      testDir,
      "spaces",
      "meta",
      "docs",
      "legacy-direct.html"
    )
    writeFileSync(legacyDirect, VALID_HTML)
    expect(
      await readDocumentPage({
        spaceId: "meta",
        path: "legacy-direct",
        rawSourceAuthorized: true,
        annotationsAuthorized: true,
        sharingAuthorized: false,
      })
    ).toMatchObject({ renderer: null })
    rmSync(legacyDirect)
    const manifestPath = join(testDir, "worktable.workspace.json")
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    writeFileSync(
      manifestPath,
      `${JSON.stringify({ ...manifest, version: 2 }, null, 2)}\n`
    )
    const docs = join(testDir, "spaces", "meta", "docs", "Team Board")
    mkdirSync(docs, { recursive: true })
    writeFileSync(join(docs, "state.html"), VALID_HTML)
    writeFileSync(
      join(testDir, "spaces", "meta", "docs", "broken.html"),
      Buffer.from([0xff])
    )
    const encoded = Buffer.from("Team Board/state", "utf8").toString("base64url")
    const base = `/api/spaces/meta/widgets/__document/${encoded}`

    const read = await req(app, "GET", base)
    expect(read.status).toBe(200)
    expect(read.json.widget).toMatchObject({
      id: "Team Board/state",
      permissions: { network: false, records: {} },
    })
    const content = await req(app, "GET", `${base}/content?format=raw`)
    expect(content.status).toBe(200)
    expect(content.text).toBe(VALID_HTML)
    const unusualPath = 'download"name'
    writeFileSync(
      join(testDir, "spaces", "meta", "docs", `${unusualPath}.html`),
      VALID_HTML
    )
    const unusual = await req(
      app,
      "GET",
      `/api/spaces/meta/widgets/__document/${Buffer.from(unusualPath).toString("base64url")}/content?format=raw`
    )
    expect(unusual.status).toBe(200)
    expect(unusual.headers.get("content-disposition")).toContain(
      "filename*=UTF-8''download%22name.html"
    )
    // These files were added outside Worktable; lists follow the watcher's
    // report of them, and no watcher runs here.
    notifyWorkspaceChange({ type: "documentCorpus", spaceId: "meta" })
    const listed = await req(app, "GET", "/api/spaces/meta/widgets")
    expect(listed.status).toBe(200)
    expect(
      listed.json.widgets.map((widget: { id: string }) => widget.id)
    ).toContain("Team Board/state")

    const state = await req(app, "PUT", `${base}/state`, {
      state: { tab: "overview" },
    })
    expect(state.status).toBe(200)
    expect((await req(app, "GET", `${base}/state`)).json.state).toEqual({
      tab: "overview",
    })
    expect((await req(app, "POST", `${base}/archive`, {})).status).toBe(200)
    expect((await req(app, "POST", `${base}/restore`, {})).status).toBe(200)

    const beforeAnnotation = await req(
      app,
      "GET",
      "/api/spaces/meta/annotations?widgetId=Team%20Board%2Fstate"
    )
    expect(beforeAnnotation.status).toBe(200)
    expect(beforeAnnotation.json.annotations).toEqual([])
    const annotation = await req(app, "POST", "/api/spaces/meta/annotations", {
      target: { type: "widget", widgetId: "Team Board/state" },
      category: "comment",
      body: "Direct HTML files can be annotated.",
    })
    expect(annotation.status).toBe(200)
    const afterAnnotation = await req(
      app,
      "GET",
      "/api/spaces/meta/annotations?widgetId=Team%20Board%2Fstate"
    )
    expect(afterAnnotation.json.annotations).toHaveLength(1)
    const durable = await buildDocumentCatalog({
      workspaceRoot: testDir,
      spaceId: "meta",
    })
    const directHtml = durable.entries.find(
      (entry) =>
        entry.kind === "document" && entry.descriptor.path === "Team Board/state"
    )
    expect(directHtml?.kind === "document" && directHtml.handle.identity).toBe(
      "durable"
    )

    if (directHtml?.kind !== "document") throw new Error("missing HTML owner")
    const oldOwner = directHtml.handle.documentId
    rmSync(join(docs, "state.html"))
    await recordExternalWidgetChange("meta", "Team Board/state")
    expect((await readDocumentInventory("meta")).entries.has(oldOwner)).toBe(
      false
    )
    expect(
      await readDocumentAnnotationsV2({
        workspaceRoot: testDir,
        spaceId: "meta",
        documentId: oldOwner,
      })
    ).toBeNull()
    expect(
      await readDocumentPortableStateV2({
        workspaceRoot: testDir,
        spaceId: "meta",
        documentId: oldOwner,
      })
    ).toBeNull()
    writeFileSync(join(docs, "state.html"), VALID_HTML)
    await recordExternalWidgetChange("meta", "Team Board/state")
    const replacement = [
      ...(await readDocumentInventory("meta")).entries.values(),
    ].find((entry) => entry.path === "Team Board/state")
    expect(replacement?.documentId).toBeDefined()
    expect(replacement?.documentId).not.toBe(oldOwner)

    writeFileSync(
      join(testDir, "spaces", "meta", "docs", "watch-me.html"),
      VALID_HTML.replace("<p>hi</p>", "<p>watcher version</p>")
    )
    expect(
      await recordExternalWidgetChange("meta", "watch-me", {
        source: "filesystem",
        updatedBy: "external",
      })
    ).toBeDefined()
    expect(
      await listWidgetVersions("meta", "watch-me", {
        checkpointsOnly: false,
      })
    ).toHaveLength(1)

    writeFileSync(
      join(testDir, "spaces", "meta", "docs", "stale.html"),
      VALID_HTML
    )
    const stale = Buffer.from("stale", "utf8").toString("base64url")
    const staleBase = `/api/spaces/meta/widgets/__document/${stale}`
    expect(
      await req(app, "POST", `${staleBase}/move`, { newPath: "moved" })
    ).toMatchObject({ status: 200, json: { to: "moved" } })
    expect(
      await req(app, "POST", `${staleBase}/move`, { newPath: "moved-again" })
    ).toMatchObject({ status: 409, json: { code: "CONFLICT" } })
    expect(await req(app, "DELETE", staleBase)).toMatchObject({
      status: 409,
      json: { code: "CONFLICT" },
    })

    writeFileSync(
      join(testDir, "spaces", "meta", "docs", "delete-me.html"),
      VALID_HTML
    )
    const deleteMe = Buffer.from("delete-me", "utf8").toString("base64url")
    expect(
      await req(app, "DELETE", `/api/spaces/meta/widgets/__document/${deleteMe}`)
    ).toMatchObject({ status: 200 })
    expect(
      existsSync(join(testDir, "spaces", "meta", "docs", "delete-me.html"))
    ).toBe(false)
  }, 15_000)

  afterEach(() => {
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
    if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true });
  });

  it("rejects traversal, empty segments, and absolute document paths", async () => {
    for (const path of ["../escape", "a//b", "a/../b", "/leading", "trailing/"]) {
      for (const field of ["id", "folder"]) {
        const res = await req(app, "POST", "/api/spaces/meta/widgets", { [field]: path, name: "Bad", html: VALID_HTML });
        expect(res.status).toBe(400);
      }
    }
  });

  it("dedupes auto-derived ids against occupied folder prefixes", async () => {
    await req(app, "POST", "/api/spaces/meta/widgets", { id: "plans/q3", name: "Q3", html: VALID_HTML });
    // No explicit id: slugify("Plans") = "plans", which is an implicit folder
    // holding plans/q3 — creation must dedupe to plans-2, not fail.
    const res = await req(app, "POST", "/api/spaces/meta/widgets", { name: "Plans", html: VALID_HTML });
    expect(res.status).toBe(201);
    expect(res.json.widgetId).toBe("plans-2");

    // Choosing a folder keeps automatic naming inside it, including concurrent
    // same-name creates and other formats, without replacing existing content.
    expect((await writeDoc("meta", "plans/Q3-2", "# Existing Doc\n")).ok).toBe(true);
    const created = await Promise.all(["First", "Second"].map((label) =>
      req(app, "POST", "/api/spaces/meta/widgets", {
        folder: "plans",
        name: "Q3",
        html: VALID_HTML.replace("<p>hi</p>", `<p>${label}</p>`),
      })
    ));
    expect(created.map((result) => result.status)).toEqual([201, 201]);
    expect(created.map((result) => result.json.widgetId).sort()).toEqual(["plans/q3-3", "plans/q3-4"]);
    const original = await req(app, "GET", "/api/spaces/meta/widgets/plans/q3/content?format=raw");
    expect(original.text).toBe(VALID_HTML);
    expect((await readDoc("meta", "plans/Q3-2")).data).toBe("# Existing Doc\n");
    for (const [index, result] of created.entries()) {
      const content = await req(app, "GET", `/api/spaces/meta/widgets/${result.json.widgetId}/content?format=raw`);
      expect(content.text).toBe(VALID_HTML.replace("<p>hi</p>", `<p>${["First", "Second"][index]}</p>`));
    }
    await recordDocAlias("meta", "old-plans", "plans", "prefix");
    const movedFolder = await req(app, "POST", "/api/spaces/meta/widgets", {
      folder: "old-plans", name: "Q3", html: VALID_HTML,
    });
    expect(movedFolder.status).toBe(409);
    expect(movedFolder.json.error).toContain("reserved");
  });

  it("keeps record permission enforcement per nested widget (no cross-widget reach)", async () => {
    await req(app, "POST", "/api/spaces/meta/widgets", { id: "plans/q3", name: "Q3", html: VALID_HTML, permissions: { records: { tasks: { read: true } } } });
    await req(app, "POST", "/api/spaces/meta/widgets", { id: "plans/other", name: "Other", html: VALID_HTML });

    const allowed = await req(app, "POST", "/api/spaces/meta/widgets/plans/q3/records/tasks/query", {});
    // 200 or 400 depending on collection existence; the point is it is NOT a 403/404 routing failure.
    expect([200, 400]).toContain(allowed.status);

    const denied = await req(app, "POST", "/api/spaces/meta/widgets/plans/other/records/tasks/query", {});
    expect(denied.status).toBe(403);
    expect(denied.json.missingPermission).toBe("permissions.records.tasks.read");
  });
});
