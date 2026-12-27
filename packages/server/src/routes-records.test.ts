import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setWorkspaceRootOverride } from "./workspace.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { recordsRouter } from "./routes/records.ts";
import { widgetsRouter } from "./routes/widgets.ts";
import { setAppDirOverride } from "./app-storage.ts";

function buildTestApp() {
  const app = new Hono();
  // Route behavior fixtures enter after the production identity boundary.
  app.use("*", async (c, next) => {
    c.set("identity", ownerIdentity());
    await next();
  });
  app.onError((err, c) => c.json({ error: err.message, code: "INTERNAL_ERROR" }, 500));
  app.route("/api/spaces", spacesRouter);
  app.route("/api/spaces/:spaceId/records", recordsRouter);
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
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

const testDir = join(tmpdir(), `worktable-record-routes-${Date.now()}`);
const testAppDir = join(tmpdir(), `worktable-record-routes-app-${Date.now()}`);

describe("record REST routes", () => {
  let app: Hono;

  beforeEach(async () => {
    const spacesDir = join(testDir, "spaces");
    mkdirSync(spacesDir, { recursive: true });
    mkdirSync(testAppDir, { recursive: true });
    setWorkspaceRootOverride(testDir);
    setAppDirOverride(testAppDir);
    app = buildTestApp();
    await req(app, "POST", "/api/spaces", { name: "Meta" });
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
    if (existsSync(testAppDir)) rmSync(testAppDir, { recursive: true, force: true });
  });

  it("does not lose updates under concurrent patches to the same record", async () => {
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "counters",
      name: "Counters",
      fields: { title: { type: "string", required: true } },
    });
    await req(app, "POST", "/api/spaces/meta/records/counters", { id: "c", data: { title: "c", a: 0, b: 0 } });
    await Promise.all([
      req(app, "PATCH", "/api/spaces/meta/records/counters/c", { data: { a: 1 } }),
      req(app, "PATCH", "/api/spaces/meta/records/counters/c", { data: { b: 1 } }),
    ]);
    const read = await req(app, "GET", "/api/spaces/meta/records/counters/c");
    // With the read-modify-write held under one lock, both patches survive.
    expect(read.json.record.data.a).toBe(1);
    expect(read.json.record.data.b).toBe(1);
  });

  it("never overwrites an existing record id, even when creates race", async () => {
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "notes",
      name: "Notes",
      fields: { title: { type: "string", required: true }, body: { type: "text" } },
    });
    const first = await req(app, "POST", "/api/spaces/meta/records/notes", { id: "same", data: { title: "First", body: "kept" }, metadata: { source: "a" } });
    expect(first.status).toBe(201);
    await req(app, "POST", "/api/spaces/meta/records/notes/same/archive", { reason: "parked" });

    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => req(app, "POST", "/api/spaces/meta/records/notes", { id: "same", data: { title: `Writer ${i}` } }))
    );
    expect(results.map((r) => r.status)).toEqual([409, 409, 409, 409, 409]);
    expect(results[0]!.json.code).toBe("CONFLICT");
    expect(results[0]!.json.record.data.title).toBe("First");

    const stored = await req(app, "GET", "/api/spaces/meta/records/notes/same");
    expect(stored.json.record.data).toEqual({ title: "First", body: "kept" });
    expect(stored.json.record.metadata).toEqual({ source: "a" });
    expect(stored.json.record.createdAt).toBe(first.json.record.createdAt);
    expect(stored.json.record.archive?.reason).toBe("parked");

    // Creating a collection that exists is refused, and keeps its fields.
    const again = await req(app, "POST", "/api/spaces/meta/records?ifAbsent=true", { name: "Notes", fields: {} });
    expect(again.status).toBe(409);
    const kept = await req(app, "GET", "/api/spaces/meta/records/notes?includeRecords=false");
    expect(Object.keys(kept.json.schema.fields)).toEqual(["title", "body"]);
  });

  it("keeps a unique field's values unique across creates, updates and schema changes", async () => {
    await req(app, "POST", "/api/spaces/meta/records", { id: "posts", name: "Posts", fields: { title: { type: "string" }, url: { type: "url", unique: true } } });
    const first = await req(app, "POST", "/api/spaces/meta/records/posts", { id: "p1", data: { title: "One", url: "https://example.com/1" } });
    expect(first.status).toBe(201);

    // Parallel creates under different ids with the same url: one record.
    const racing = await Promise.all(
      ["p2", "p3", "p4"].map((id) => req(app, "POST", "/api/spaces/meta/records/posts", { id, data: { title: id, url: "https://example.com/2" } }))
    );
    expect(racing.filter((r) => r.status === 201)).toHaveLength(1);
    const again = await req(app, "POST", "/api/spaces/meta/records/posts", { id: "p9", data: { title: "Dup", url: "https://example.com/1" } });
    expect(again.status).toBe(409);
    expect(again.json.error).toBe("Record p1 already has this url");
    expect(again.json.record.id).toBe("p1");
    // A retry naming a record gets that record, whichever one holds the url.
    const taken = racing.find((r) => r.status === 201)!.json.recordId;
    const retry = await req(app, "POST", "/api/spaces/meta/records/posts", { id: taken, data: { title: "Retry", url: "https://example.com/1" } });
    expect(retry.status).toBe(409);
    expect(retry.json.record.id).toBe(taken);

    const clash = await req(app, "PATCH", "/api/spaces/meta/records/posts/p1", { data: { url: "https://example.com/2" } });
    expect(clash.status).toBe(400);
    expect(clash.json.error).toContain("Field url must be unique");
    const sameValue = await req(app, "PATCH", "/api/spaces/meta/records/posts/p1", { data: { url: "https://example.com/1", title: "One again" } });
    expect(sameValue.status).toBe(200);

    await req(app, "POST", "/api/spaces/meta/records", { id: "loose", name: "Loose", fields: { url: { type: "url" } } });
    await req(app, "POST", "/api/spaces/meta/records/loose", { id: "a", data: { url: "https://example.com/x" } });
    await req(app, "POST", "/api/spaces/meta/records/loose", { id: "b", data: { url: "https://example.com/x" } });
    const tighten = await req(app, "POST", "/api/spaces/meta/records", { id: "loose", fields: { url: { type: "url", unique: true } } });
    expect(tighten.status).toBe(400);
    expect(tighten.json.error).toContain("Field url can't be unique yet: 1 value(s) are held by more than one record");
    const multi = await req(app, "POST", "/api/spaces/meta/records", { id: "tags", fields: { tags: { type: "multi_select", values: ["a"], unique: true } } });
    expect(multi.status).toBe(400);
  });

  it("gates schema changes on existing rows (conforming-row check, per-record diagnostics)", async () => {
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string", required: true }, estimate: { type: "string" } },
    });
    await req(app, "POST", "/api/spaces/meta/records/tasks", { data: { title: "One", estimate: "large" } });
    await req(app, "POST", "/api/spaces/meta/records/tasks", { data: { title: "Two" } });

    // Retyping estimate string→number breaks record One; the change is
    // rejected and the diagnostic names the record.
    const retype = await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string", required: true }, estimate: { type: "number" } },
    });
    expect(retype.status).toBe(400);
    expect(retype.json.error).toContain("would break 1 existing record");
    expect(retype.json.error).toContain("one");

    // Adding a required field to a populated collection breaks every row.
    const addRequired = await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string", required: true }, estimate: { type: "string" }, owner: { type: "string", required: true } },
    });
    expect(addRequired.status).toBe(400);
    expect(addRequired.json.error).toContain("would break 2 existing record(s)");

    // An optional addition conforms and passes.
    const addOptional = await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string", required: true }, estimate: { type: "string" }, owner: { type: "string" } },
    });
    expect(addOptional.status).toBe(200);

    // Pre-existing drift (a file-edited row invalid under the OLD schema)
    // must not hold unrelated changes hostage.
    const { readFile: read, writeFile: write } = await import("node:fs/promises");
    const path = join(testDir, "spaces", "meta", "records", "tasks", "one.yaml");
    await write(path, (await read(path, "utf8")).replace('title: "One"', "title: 42"));
    const unrelated = await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string", required: true }, estimate: { type: "string" }, owner: { type: "string" }, notes: { type: "text" } },
    });
    expect(unrelated.status).toBe(200);

    // Unrelated drift cannot MASK new breakage on a different field: the
    // gate compares per field, not whole-schema first-error.
    const maskedRetype = await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string", required: true }, estimate: { type: "number" }, owner: { type: "string" }, notes: { type: "text" } },
    });
    expect(maskedRetype.status).toBe(400);
    expect(maskedRetype.json.error).toContain("estimate");

    // Metadata-only updates (name/description) never trigger the row scan.
    const rename = await req(app, "POST", "/api/spaces/meta/records", { id: "tasks", name: "Task List", description: "All the tasks" });
    expect(rename.status).toBe(200);
    expect(rename.json.collection.name).toBe("Task List");
  });

  it("lets permitted widgets read and write records through the bridge", async () => {
    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "task-app",
      name: "Task App",
      html: "<!doctype html><html><head></head><body></body></html>",
      permissions: { records: { tasks: { read: true, create: true, update: true } } },
    });

    const createRes = await req(app, "POST", "/api/spaces/meta/widgets/task-app/records/tasks", { data: { title: "Widget task" } });
    expect(createRes.status).toBe(201);

    const queryRes = await req(app, "POST", "/api/spaces/meta/widgets/task-app/records/tasks/query", {});
    expect(queryRes.status).toBe(200);
    expect(queryRes.json.records).toHaveLength(1);

    const forbidden = await req(app, "DELETE", "/api/spaces/meta/widgets/task-app/records/tasks/widget-task");
    expect(forbidden.status).toBe(403);
  });
});
