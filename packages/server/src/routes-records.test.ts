import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setWorkspaceRootOverride } from "./workspace.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { recordsRouter } from "./routes/records.ts";
import { widgetsRouter } from "./routes/widgets.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { recordIndex } from "./record-index.ts";
import { buildRecordFile } from "./record-store.ts";
import { stringifyCanonicalYaml } from "./yaml.ts";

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
  const contentType = res.headers.get("content-type") ?? "";
  return { status: res.status, text, json: contentType.includes("json") && text ? JSON.parse(text) : null, headers: res.headers };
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
    recordIndex.stop();
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
    if (existsSync(testAppDir)) rmSync(testAppDir, { recursive: true, force: true });
  });

  it("creates schemas, validates records, queries, updates, and deletes", async () => {
    const schemaRes = await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: {
        title: { type: "string", required: true },
        status: { type: "enum", values: ["open", "done"] },
      },
    });
    expect(schemaRes.status).toBe(201);

    const badRes = await req(app, "POST", "/api/spaces/meta/records/tasks", { data: { status: "open" } });
    expect(badRes.status).toBe(400);

    const createRes = await req(app, "POST", "/api/spaces/meta/records/tasks", { data: { title: "Build bridge", status: "open" } });
    expect(createRes.status).toBe(201);
    expect(createRes.json.record.id).toBe("build-bridge");

    const yaml = await readFile(join(testDir, "spaces", "meta", "records", "tasks", "build-bridge.yaml"), "utf8");
    expect(yaml).toContain('kind: "worktable.record"');

    const queryRes = await req(app, "POST", "/api/spaces/meta/records/tasks/query", { where: { status: "open" } });
    expect(queryRes.status).toBe(200);
    expect(queryRes.json.records).toHaveLength(1);

    const updateRes = await req(app, "PATCH", "/api/spaces/meta/records/tasks/build-bridge", { data: { status: "done" } });
    expect(updateRes.status).toBe(200);
    expect(updateRes.json.record.data.status).toBe("done");

    const deleteRes = await req(app, "DELETE", "/api/spaces/meta/records/tasks/build-bridge");
    expect(deleteRes.status).toBe(200);
  });

  it("reports projection drift and reconciles missed creates without editing canonical YAML", async () => {
    await req(app, "POST", "/api/spaces/meta/records", { id: "tasks", name: "Tasks" });
    await req(app, "POST", "/api/spaces/meta/records/tasks", { id: "indexed", data: { title: "Indexed" } });
    recordIndex.start();
    await recordIndex.whenReady();

    const missed = buildRecordFile({ id: "missed", collectionId: "tasks", data: { title: "Missed" } });
    const missedPath = join(testDir, "spaces", "meta", "records", "tasks", "missed.yaml");
    const canonicalYaml = stringifyCanonicalYaml(missed);
    writeFileSync(missedPath, canonicalYaml);

    // A full check (the periodic sweep's or a reconciliation's) finds the
    // file the watcher missed.
    expect(await recordIndex.collectionHealth("meta", "tasks")).toMatchObject({ state: "drifted", canonicalFileCount: 2, indexedFileCount: 1 });

    const originalHealth = recordIndex.collectionHealth.bind(recordIndex);
    recordIndex.collectionHealth = async () => { throw new Error("request paths must not rescan canonical files"); };
    try {
      const health = await req(app, "GET", "/api/spaces/meta/records/tasks?includeRecords=false");
      expect(health.status).toBe(200);
      expect(health.json.projection).toMatchObject({ state: "drifted", canonicalFileCount: 2, indexedFileCount: 1 });

      const staleQuery = await req(app, "POST", "/api/spaces/meta/records/tasks/query", {});
      expect(staleQuery.json.records).toHaveLength(1);
      expect(staleQuery.json.warnings[0]).toContain("1 of 2 canonical files are indexed");
    } finally {
      recordIndex.collectionHealth = originalHealth;
    }

    const reconciled = await req(app, "POST", "/api/spaces/meta/records/tasks/reconcile");
    expect(reconciled.status).toBe(200);
    expect(reconciled.json.projection).toMatchObject({ state: "ready", canonicalFileCount: 2, indexedFileCount: 2, changedRecordCount: 1 });
    expect(await readFile(missedPath, "utf8")).toBe(canonicalYaml);

    const currentQuery = await req(app, "POST", "/api/spaces/meta/records/tasks/query", {});
    expect(currentQuery.json.records.map((record: { id: string }) => record.id).sort()).toEqual(["indexed", "missed"]);
    expect(currentQuery.json.warnings).toBeUndefined();
  });

  it("rejects strict creates (ifAbsent=true) for existing collections instead of upserting", async () => {
    const first = await req(app, "POST", "/api/spaces/meta/records?ifAbsent=true", {
      id: "tasks",
      name: "Tasks",
      description: "Original",
    });
    expect(first.status).toBe(201);

    const collision = await req(app, "POST", "/api/spaces/meta/records?ifAbsent=true", {
      name: "Tasks",
      description: "Impostor",
    });
    expect(collision.status).toBe(409);
    expect(collision.json.code).toBe("CONFLICT");

    // The existing schema is untouched by the rejected create.
    const read = await req(app, "GET", "/api/spaces/meta/records/tasks?includeRecords=false");
    expect(read.json.schema.description).toBe("Original");

    // Without the flag the route keeps its upsert contract.
    const upsert = await req(app, "POST", "/api/spaces/meta/records", { id: "tasks", name: "Tasks", description: "Updated" });
    expect(upsert.status).toBe(200);
    expect(upsert.json.collection.description).toBe("Updated");

    // A schemaless collection (records, no schema.yaml) is still an existing
    // collection: a strict create must not silently adopt it.
    const looseRecord = await req(app, "POST", "/api/spaces/meta/records/loose", { data: { note: "no schema here" } });
    expect(looseRecord.status).toBe(201);
    const adopt = await req(app, "POST", "/api/spaces/meta/records?ifAbsent=true", { id: "loose", name: "Loose" });
    expect(adopt.status).toBe(409);
    expect(adopt.json.code).toBe("CONFLICT");
  });

  it("archives and restores records through the REST routes", async () => {
    await req(app, "POST", "/api/spaces/meta/records", { id: "tasks", name: "Tasks" });
    const created = await req(app, "POST", "/api/spaces/meta/records/tasks", { data: { title: "Keep me" } });
    const recordId = created.json.recordId;

    const archived = await req(app, "POST", `/api/spaces/meta/records/tasks/${recordId}/archive`, { reason: "done with it" });
    expect(archived.status).toBe(200);
    expect(archived.json.record.archive.archivedBy).toBe("user");
    expect(archived.json.record.archive.reason).toBe("done with it");

    // Archived records leave the default read and query, and return via includeArchived.
    const defaultList = await req(app, "GET", "/api/spaces/meta/records/tasks");
    expect(defaultList.json.records).toHaveLength(0);
    const withArchived = await req(app, "GET", "/api/spaces/meta/records/tasks?includeArchived=true");
    expect(withArchived.json.records).toHaveLength(1);

    const restored = await req(app, "POST", `/api/spaces/meta/records/tasks/${recordId}/restore`);
    expect(restored.status).toBe(200);
    expect(restored.json.record.archive).toBeNull();
    const afterRestore = await req(app, "GET", "/api/spaces/meta/records/tasks");
    expect(afterRestore.json.records).toHaveLength(1);

    // Missing records 404 instead of minting archive state.
    const missing = await req(app, "POST", "/api/spaces/meta/records/tasks/nope/archive", {});
    expect(missing.status).toBe(404);
  });

  it("restamps drifted identity on archive so the addressed file is the one written", async () => {
    await req(app, "POST", "/api/spaces/meta/records", { id: "tasks", name: "Tasks" });
    const created = await req(app, "POST", "/api/spaces/meta/records/tasks", { data: { title: "Drifter" } });
    const recordId = created.json.recordId;

    // Simulate a manual edit that leaves a stale embedded identity.
    const { readFile: read, writeFile: write } = await import("node:fs/promises");
    const path = join(testDir, "spaces", "meta", "records", "tasks", `${recordId}.yaml`);
    await write(
      path,
      (await read(path, "utf8")).replace('collectionId: "tasks"', 'collectionId: "elsewhere"').replace(`id: "${recordId}"`, 'id: "someone-else"')
    );

    const archived = await req(app, "POST", `/api/spaces/meta/records/tasks/${recordId}/archive`, {});
    expect(archived.status).toBe(200);
    expect(archived.json.record.id).toBe(recordId);
    expect(archived.json.record.collectionId).toBe("tasks");
    // The addressed file was updated in place; nothing was written elsewhere.
    expect((await read(path, "utf8")).includes("archivedAt")).toBe(true);
    expect(existsSync(join(testDir, "spaces", "meta", "records", "elsewhere"))).toBe(false);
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

  it("derives unique ids for concurrent creates with the same title", async () => {
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "notes",
      name: "Notes",
      fields: { title: { type: "string", required: true } },
    });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => req(app, "POST", "/api/spaces/meta/records/notes", { data: { title: "Same Title" } }))
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    const ids = new Set(results.map((r) => r.json.record.id));
    expect(ids.size).toBe(5);
    const list = await req(app, "POST", "/api/spaces/meta/records/notes/query", {});
    expect(list.json.records).toHaveLength(5);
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
  });

  it("names records by the collection's title field", async () => {
    const bad = await req(app, "POST", "/api/spaces/meta/records", { id: "quotes", name: "Quotes", titleField: "missing", fields: { quote: { type: "text" } } });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toContain('titleField "missing" is not a field');
    const ok = await req(app, "POST", "/api/spaces/meta/records", { id: "quotes", name: "Quotes", titleField: "summary", fields: { summary: { type: "text" }, url: { type: "url" } } });
    expect(ok.status).toBe(201);
    expect(ok.json.collection.titleField).toBe("summary");
    const created = await req(app, "POST", "/api/spaces/meta/records/quotes", { data: { summary: "Agents lose team context", url: "https://example.com/a" } });
    expect(created.json.record.id).toBe("agents-lose-team-context");
    const cleared = await req(app, "POST", "/api/spaces/meta/records", { id: "quotes", titleField: null });
    expect(cleared.json.collection.titleField).toBeUndefined();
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

  it("lets an existing id win over a unique match, and matches odd field keys exactly", async () => {
    await req(app, "POST", "/api/spaces/meta/records", { id: "links", name: "Links", fields: { 'ref"id': { type: "string", unique: true }, "ref\\id": { type: "string" } } });
    await req(app, "POST", "/api/spaces/meta/records/links", { id: "a", data: { 'ref"id': "one" } });
    await req(app, "POST", "/api/spaces/meta/records/links", { id: "b", data: { 'ref"id': "two" } });
    // A retry naming record a returns a, even with b's value.
    const retry = await req(app, "POST", "/api/spaces/meta/records/links", { id: "a", data: { 'ref"id': "two" } });
    expect(retry.status).toBe(409);
    expect(retry.json.record.id).toBe("a");
    const dup = await req(app, "POST", "/api/spaces/meta/records/links", { id: "c", data: { 'ref"id': "one" } });
    expect(dup.status).toBe(409);
    expect(dup.json.record.id).toBe("a");
    // Another key that differs only by the quote isn't unique and doesn't clash.
    const other = await req(app, "POST", "/api/spaces/meta/records/links", { id: "d", data: { 'ref"id': "three", "ref\\id": "one" } });
    expect(other.status).toBe(201);
  });
});
