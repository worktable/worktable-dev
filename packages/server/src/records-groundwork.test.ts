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

const testDir = join(tmpdir(), `worktable-records-groundwork-${Date.now()}`);
const tasksDir = join(testDir, "spaces", "meta", "records", "tasks");

describe("records groundwork: query enforcement, tolerant reader, diagnostics", () => {
  let app: Hono;

  beforeEach(async () => {
    mkdirSync(join(testDir, "spaces"), { recursive: true });
    setWorkspaceRootOverride(testDir);
    app = buildTestApp();
    await req(app, "POST", "/api/spaces", { name: "Meta" });
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string", required: true }, status: { type: "enum", values: ["open", "done"] } },
    });
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
  });

  it("reads schemas from newer versions, skips validation for unknown field types, and preserves unknown keys on round-trip", async () => {
    const v2Schema = [
      "version: 2",
      'kind: "worktable.recordSchema"',
      "id: projects",
      "name: Projects",
      "viewsVersion: 3",
      "fields:",
      "  title:",
      "    type: string",
      "    required: true",
      "  owner:",
      "    type: relation",
      "    references: people",
      "    onDelete: setNull",
      'createdAt: "2026-01-01T00:00:00.000Z"',
      'updatedAt: "2026-01-01T00:00:00.000Z"',
      "createdBy: future-server",
      "",
    ].join("\n");
    mkdirSync(join(testDir, "spaces", "meta", "records", "projects"), { recursive: true });
    writeFileSync(join(testDir, "spaces", "meta", "records", "projects", "schema.yaml"), v2Schema);

    // The v2 collection is listed with its schema, not dropped.
    const list = await req(app, "GET", "/api/spaces/meta/records");
    const projects = list.json.collections.find((c: { id: string }) => c.id === "projects");
    expect(projects).toBeDefined();
    expect(projects.schema.version).toBe(2);

    // Records are writable: the unknown `relation` type skips type validation,
    // while `required` on a known type still enforces.
    const missingTitle = await req(app, "POST", "/api/spaces/meta/records/projects", { data: { owner: "someone" } });
    expect(missingTitle.status).toBe(400);
    const created = await req(app, "POST", "/api/spaces/meta/records/projects", { data: { title: "Atlas", owner: "someone" } });
    expect(created.status).toBe(201);

    // A schema upsert from this (older) server preserves the version and the
    // keys it doesn't understand instead of downgrading the file.
    const upsert = await req(app, "POST", "/api/spaces/meta/records", { id: "projects", name: "Projects (renamed)" });
    expect(upsert.status).toBe(200);
    const roundTripped = await readFile(join(testDir, "spaces", "meta", "records", "projects", "schema.yaml"), "utf8");
    expect(roundTripped).toContain("version: 2");
    expect(roundTripped).toContain("viewsVersion: 3");
    expect(roundTripped).toContain("onDelete:");
    expect(roundTripped).toContain("Projects (renamed)");
  });

  it("preserves unknown record-file keys and newer versions across updates", async () => {
    const v2Record = [
      "version: 2",
      'kind: "worktable.record"',
      "id: alpha",
      "collectionId: tasks",
      'createdAt: "2026-01-01T00:00:00.000Z"',
      'updatedAt: "2026-01-01T00:00:00.000Z"',
      "createdBy: future-server",
      "computedRank: 7",
      "data:",
      "  title: Alpha",
      "",
    ].join("\n");
    writeFileSync(join(tasksDir, "alpha.yaml"), v2Record);

    const read = await req(app, "GET", "/api/spaces/meta/records/tasks/alpha");
    expect(read.status).toBe(200);
    expect(read.json.record.version).toBe(2);

    const update = await req(app, "PATCH", "/api/spaces/meta/records/tasks/alpha", { data: { status: "open" } });
    expect(update.status).toBe(200);
    const yaml = await readFile(join(tasksDir, "alpha.yaml"), "utf8");
    expect(yaml).toContain("version: 2");
    expect(yaml).toContain("computedRank: 7");
    expect(yaml).toContain('status: "open"');
  });
});
