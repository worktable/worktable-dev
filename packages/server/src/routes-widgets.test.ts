import { getHtmlAuthoringGuide } from "./widget-authoring.ts";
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
import { setDocumentLifecycleStepHookForTests } from "./document-lifecycle-journal.ts";
import { dispatchOperation } from "./mcp/dispatcher.ts";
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
    setDocumentLifecycleStepHookForTests(null);
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
    if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true });
  });

  it("creates, lists, reads, and serves sandboxed HTML widgets", async () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}body{background:var(--ad-bg);color:var(--ad-text)}</style></head><body><button>Open</button><script>document.body.dataset.ready='yes'</script></body></html>`;
    const createRes = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "open-items",
      name: "Open Items",
      description: "Tracks open work.",
      html,
    });

    expect(createRes.status).toBe(201);
    expect(createRes.json.widgetId).toBe("open-items");

    const metadata = await req(app, "GET", "/api/spaces/meta/widgets/open-items");
    expect(metadata.json.widget.kind).toBe("worktable.widget");
    expect(await readFile(join(testDir, "spaces", "meta", "docs", "open-items.html"), "utf8")).toBe(html);

    const listRes = await req(app, "GET", "/api/spaces/meta/widgets");
    expect(listRes.status).toBe(200);
    expect(listRes.json.widgets).toHaveLength(1);

    const contentRes = await req(app, "GET", "/api/spaces/meta/widgets/open-items/content?theme=dark");
    expect(contentRes.status).toBe(200);
    expect(contentRes.text).toContain('data-theme="dark"');
    expect(contentRes.headers.get("content-security-policy")).toContain("connect-src 'self';");
    expect(contentRes.text).toContain("window.worktable");
    expect(contentRes.text).toContain('data-worktable-runtime="host-smoothness"');
    expect(contentRes.text).toContain('data-worktable-runtime="sdk"');
    expect(contentRes.text).toContain("__worktableDiagnostics");
  });

  it("surfaces smoothness warnings for brittle widget patterns without blocking creation", async () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}</style></head><body><form><input name="title"><button>Save</button></form><script>localStorage.setItem('x','y'); fetch('/api/spaces/meta/records/tasks')</script></body></html>`;
    const createRes = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "brittle-patterns",
      name: "Brittle Patterns",
      html,
    });

    expect(createRes.status).toBe(201);
    const warningCodes = createRes.json.warnings.map((issue: { code: string }) => issue.code);
    expect(warningCodes).toContain("browser_storage");
    expect(warningCodes).toContain("direct_worktable_api_fetch");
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

  it("classifies polish-only validation feedback as hints", async () => {
    const createRes = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "polish-hints",
      name: "Polish Hints",
      html: "<!doctype html><html><head></head><body><button onclick=\"alert('hi')\">Hi</button></body></html>",
    });

    expect(createRes.status).toBe(201);
    const severitiesByCode = Object.fromEntries(createRes.json.warnings.map((issue: { code: string; severity: string }) => [issue.code, issue.severity]));
    expect(severitiesByCode.missing_viewport).toBe("hint");
    expect(severitiesByCode.inline_event_handler).toBe("hint");
    expect(severitiesByCode.missing_dark_theme).toBeUndefined();
  });

  it("teaches the served theme", () => {
    const guide = getHtmlAuthoringGuide("runtime");
    expect(guide).toContain("## Theme");
    expect(guide).not.toContain("The parent theme is available");
  });

  it("teaches slides on the preview surface only", () => {
    expect(getHtmlAuthoringGuide("runtime", { surface: "preview" })).toContain("## Slides");
    expect(getHtmlAuthoringGuide("runtime", { surface: "released" })).not.toContain("## Slides");
  });

  it("points pages that step outside the served theme back to it", async () => {
    const previous = process.env["WORKTABLE_MCP_PREVIEW"];
    delete process.env["WORKTABLE_MCP_PREVIEW"];
    try {
      const codes = async (id: string, style: string, body = "") => {
        const res = await req(app, "POST", "/api/spaces/meta/widgets", {
          id,
          name: id,
          html: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${style}</style></head><body${body}><p>Hi</p></body></html>`,
        });
        expect(res.status).toBe(201);
        return res.json.warnings.map((issue: { code: string }) => issue.code);
      };
      const outside = await codes(
        "outside-theme",
        "body{background:#fff;color:hsl(var(--foreground))}@media (prefers-color-scheme: dark){body{background:#000}}"
      );
      expect(outside).toEqual(expect.arrayContaining(["fixed_page_colors", "system_color_scheme", "wrapped_theme_color"]));
      // A page that only uses the theme needs no colors of its own.
      const themed = await codes("on-theme", "body{background:color-mix(in oklch,var(--background) 90%,transparent)}.card{background:var(--card)}");
      expect(themed.filter((code: string) => /theme|color|token/.test(code))).toEqual([]);
      expect(await codes("inline-fixed", "", ' style="background:#fff"')).toContain("fixed_page_colors");
      expect(await codes("inline-themed", "", ' style="background:var(--background)"')).not.toContain("fixed_page_colors");
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_MCP_PREVIEW"];
      else process.env["WORKTABLE_MCP_PREVIEW"] = previous;
    }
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

  it("reports exact missing widget permissions from runtime API failures", async () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}</style></head><body></body></html>`;
    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "runtime-permissions",
      name: "Runtime Permissions",
      html,
      permissions: { records: { tasks: { read: true } } },
    });

    const forbidden = await req(app, "DELETE", "/api/spaces/meta/widgets/runtime-permissions/records/tasks/example-task");
    expect(forbidden.status).toBe(403);
    expect(forbidden.json.missingPermission).toBe("permissions.records.tasks.delete");
    expect(forbidden.json.suggestedPermissions.records.tasks.delete).toBe(true);

    const contentRes = await req(app, "GET", "/api/spaces/meta/widgets/runtime-permissions/content?theme=light");
    const dom = new JSDOM(contentRes.text, {
      url: "http://localhost/api/spaces/meta/widgets/runtime-permissions/content",
      runScripts: "dangerously",
      beforeParse(window: Window) {
        // The runtime brokers API calls through the parent window via postMessage
        // (the sandboxed iframe can't fetch /api directly when exposed). Simulate
        // the parent broker: answer worktable.api.request with the 403 response.
        const win = window as unknown as {
          addEventListener: Window["addEventListener"];
          dispatchEvent: Window["dispatchEvent"];
          parent: Window;
          MessageEvent: typeof MessageEvent;
        };
        win.addEventListener("message", (event: MessageEvent) => {
          const data = event.data as { type?: string; id?: string } | undefined;
          if (data?.type !== "worktable.api.request" || typeof data.id !== "string") return;
          // Deliver the response with source=parent (as a real browser does for a
          // cross-frame post); the runtime only trusts responses from window.parent.
          // JSDOM's window.postMessage sets source=null, so construct the event.
          win.dispatchEvent(
            new win.MessageEvent("message", {
              data: { type: "worktable.api.response", id: data.id, ok: false, status: 403, body: forbidden.json },
              source: win.parent as unknown as MessageEventSource,
            })
          );
        });
      },
    } as ConstructorParameters<typeof JSDOM>[1]);

    await expect((dom.window as unknown as { worktable: { records: { delete: (collectionId: string, recordId: string) => Promise<unknown> } } }).worktable.records.delete("tasks", "example-task")).rejects.toThrow("This HTML doc has no delete access to Records in tasks");
    const diagnostics = (dom.window as unknown as { __worktableDiagnostics: Array<{ code: string; hint?: string; detail?: { missingPermission?: string } }> }).__worktableDiagnostics;
    expect(diagnostics.some((diagnostic) => diagnostic.code === "missing_widget_permission" && diagnostic.hint?.includes("permissions.records.tasks.delete") && diagnostic.detail?.missingPermission === "permissions.records.tasks.delete")).toBe(true);
  });

  it("allows external links but rejects external widget assets", async () => {
    const linkRes = await req(app, "POST", "/api/spaces/meta/widgets", {
      name: "Linked Widget",
      html: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><a href="https://example.com/reference">External reference</a></body></html>`,
    });

    expect(linkRes.status).toBe(201);

    const createRes = await req(app, "POST", "/api/spaces/meta/widgets", {
      name: "Bad Widget",
      html: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><script src="https://example.com/app.js"></script></head><body></body></html>`,
    });

    expect(createRes.status).toBe(400);
    expect(createRes.json.code).toBe("external_script");
    expect(createRes.json.warnings.some((issue: { code: string }) => issue.code === "external_script")).toBe(true);
  });

  it("patches, archives, restores, and deletes widgets without rewriting HTML", async () => {
    const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}body{background:var(--ad-bg);color:var(--ad-text)}</style></head><body><h1>Original</h1></body></html>`;
    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "lifecycle",
      name: "Lifecycle",
      html,
    });

    const patchRes = await req(app, "PATCH", "/api/spaces/meta/widgets/lifecycle", {
      name: "Lifecycle Renamed",
      description: "Updated metadata only.",
    });
    expect(patchRes.status).toBe(200);
    expect(patchRes.json.widget.name).toBe("Lifecycle Renamed");
    expect(await readFile(join(testDir, "spaces", "meta", "docs", "lifecycle.html"), "utf8")).toBe(html);

    const archiveRes = await req(app, "POST", "/api/spaces/meta/widgets/lifecycle/archive", { reason: "done" });
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.json.widget.archive.reason).toBe("done");

    const defaultList = await req(app, "GET", "/api/spaces/meta/widgets");
    expect(defaultList.json.widgets).toHaveLength(0);
    const allList = await req(app, "GET", "/api/spaces/meta/widgets?includeArchived=true");
    expect(allList.json.widgets).toHaveLength(1);

    const restoreRes = await req(app, "POST", "/api/spaces/meta/widgets/lifecycle/restore");
    expect(restoreRes.status).toBe(200);
    expect(restoreRes.json.widget.archive).toBeNull();

    const deleteRes = await req(app, "DELETE", "/api/spaces/meta/widgets/lifecycle");
    expect(deleteRes.status).toBe(200);
    expect((await req(app, "GET", "/api/spaces/meta/widgets/lifecycle")).status).toBe(404);
    const contentRes = await req(app, "GET", "/api/spaces/meta/widgets/lifecycle/content");
    expect(contentRes.status).toBe(404);
    expect((await req(app, "DELETE", "/api/spaces/meta/widgets/lifecycle")).status).toBe(404);
    expect((await req(app, "DELETE", "/api/spaces/missing/widgets/lifecycle")).status).toBe(404);
  });

  it("does not let queued bundle writers recreate a deleted generation", async () => {
    const generationHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>:root{--ad-bg:#fff;--ad-surface:#fff;--ad-text:#111;--ad-muted:#666;--ad-border:#ddd;--ad-accent:#2563eb}html[data-theme="dark"]{--ad-bg:#111;--ad-surface:#222;--ad-text:#fff;--ad-muted:#aaa;--ad-border:#333;--ad-accent:#8ab4ff}</style></head><body><p>generation</p></body></html>`;
    const created = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "lifecycle-race",
      name: "Lifecycle race",
      html: generationHtml,
    });
    expect(created.status).toBe(201);
    const versions = await req(
      app,
      "GET",
      "/api/spaces/meta/widgets/lifecycle-race/versions?all=true"
    );
    const versionId = versions.json.versions[0].id as string;

    let reachedDeletePreApply!: () => void;
    const deletePreApply = new Promise<void>((resolve) => {
      reachedDeletePreApply = resolve;
    });
    let continueDeletion!: () => void;
    const deletionCanContinue = new Promise<void>((resolve) => {
      continueDeletion = resolve;
    });
    setDocumentLifecycleStepHookForTests((step) => {
      if (step !== "share-revoked") return;
      reachedDeletePreApply();
      return deletionCanContinue;
    });

    const deletion = req(
      app,
      "DELETE",
      "/api/spaces/meta/widgets/lifecycle-race"
    );
    await deletePreApply;
    const stateWrite = req(
      app,
      "PUT",
      "/api/spaces/meta/widgets/lifecycle-race/state",
      { state: { stale: true } }
    );
    const archiveWrite = req(
      app,
      "POST",
      "/api/spaces/meta/widgets/lifecycle-race/archive",
      {}
    );
    const restUpdate = req(
      app,
      "PUT",
      "/api/spaces/meta/widgets/lifecycle-race",
      {
        name: "Stale REST update",
        html: generationHtml.replace("generation", "stale REST update"),
      }
    );
    const versionRestore = req(
      app,
      "POST",
      `/api/spaces/meta/widgets/lifecycle-race/versions/${versionId}/restore`,
      {}
    );
    const mcpUpdate = dispatchOperation("html.update", {
      spaceId: "meta",
      widgetId: "lifecycle-race",
      name: "Stale MCP update",
      html: generationHtml.replace("generation", "stale MCP update"),
    }).then(
      () => null,
      (error: unknown) => error
    );
    // Request-body parsing is asynchronous. Give every independent mutator one
    // event-loop turn to reach the generation lock before deletion continues.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    continueDeletion();

    const [deleted, state, archived, rest, restored, mcpError] = await Promise.all([
      deletion,
      stateWrite,
      archiveWrite,
      restUpdate,
      versionRestore,
      mcpUpdate,
    ]);
    expect(deleted.status).toBe(200);
    expect(state.status).toBe(404);
    expect(archived.status).toBe(404);
    expect(rest.status).toBe(404);
    expect(restored.status).toBe(404);
    expect((mcpError as Error | null)?.message).toMatch(/not found/i);
    expect(
      (await req(app, "GET", "/api/spaces/meta/widgets/lifecycle-race"))
        .status
    ).toBe(404);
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

  it("strips legacy workspace permissions sent by older clients instead of failing", async () => {
    const res = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "legacy-perms",
      name: "Legacy",
      html: "<!doctype html><html><head></head><body></body></html>",
      permissions: { workspaceRead: true, workspaceWrite: true, records: {} },
    });
    expect(res.status).toBe(201);
    const metadata = await req(app, "GET", "/api/spaces/meta/widgets/legacy-perms");
    expect(metadata.json.widget.permissions).not.toHaveProperty("workspaceRead");
    expect(metadata.json.widget.permissions).not.toHaveProperty("workspaceWrite");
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
