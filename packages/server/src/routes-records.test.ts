import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setWorkspaceRootOverride } from "./workspace.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { recordsRouter } from "./routes/records.ts";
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
});
