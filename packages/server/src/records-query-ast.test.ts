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
import { writeEarlierRecordSchema } from "./test-support/earlier-record-schema.ts";
import { buildRecordCollectionSchema } from "./record-store.ts";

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

const testDir = join(tmpdir(), `worktable-query-ast-${Date.now()}`);
let app: Hono;

async function query(body: unknown) {
  return req(app, "POST", "/api/spaces/meta/records/tasks/query", body);
}

async function seed() {
  await req(app, "POST", "/api/spaces", { name: "Meta" });
  await req(app, "POST", "/api/spaces/meta/records", { id: "projects", name: "Projects", fields: { title: { type: "string" }, status: { type: "select", values: ["active", "done"] } } });
  await req(app, "POST", "/api/spaces/meta/records", {
    id: "tasks",
    name: "Tasks",
    fields: {
      title: { type: "string", required: true },
      status: { type: "select", values: ["open", "blocked", "done"] },
      priority: { type: "number" },
      project: { type: "relation", references: "projects" },
      projects: { type: "relation", references: "projects", many: true },
      tags: { type: "multi_select", values: ["a", "b", "c"] },
    },
  });
  await req(app, "POST", "/api/spaces/meta/records/projects", { data: { title: "Atlas", status: "active" } });
  await req(app, "POST", "/api/spaces/meta/records/projects", { data: { title: "Beacon", status: "done" } });
  const tasks = [
    { title: "T1", status: "open", priority: 3, project: "atlas", projects: ["atlas", "beacon"], tags: ["a"] },
    { title: "T2", status: "open", priority: 1, project: "beacon", projects: ["atlas"], tags: ["a", "b"] },
    { title: "T3", status: "blocked", priority: 5, project: "atlas" },
    { title: "T4", status: "done", priority: 2 },
    { title: "T5", status: "open", priority: 4, project: "atlas", tags: ["c"] },
  ];
  for (const data of tasks) await req(app, "POST", "/api/spaces/meta/records/tasks", { data });
}

describe("record query AST", () => {
  beforeEach(async () => {
    mkdirSync(join(testDir, "spaces"), { recursive: true });
    setWorkspaceRootOverride(testDir);
    app = buildTestApp();
    await seed();
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
  });

  it("distinguishes range boundaries, negative matches, scalar contains, and non-empty fields", async () => {
    const cases = [
      {
        where: { field: "priority", op: "gt", value: 4 },
        expected: ["T3"],
      },
      {
        where: { field: "priority", op: "gte", value: 5 },
        expected: ["T3"],
      },
      {
        where: { field: "priority", op: "lt", value: 2 },
        expected: ["T2"],
      },
      {
        where: { field: "priority", op: "lte", value: 2 },
        expected: ["T2", "T4"],
      },
      {
        where: { field: "status", op: "neq", value: "open" },
        expected: ["T3", "T4"],
      },
      {
        where: { field: "missing", op: "neq", value: "anything" },
        expected: ["T1", "T2", "T3", "T4", "T5"],
      },
      {
        where: { field: "title", op: "contains", value: "2" },
        expected: ["T2"],
      },
      {
        where: { field: "tags", op: "has", value: "a" },
        expected: ["T1", "T2"],
      },
      {
        // Exactly the value, never a part of it.
        where: { field: "project", op: "has", value: "atl" },
        expected: [],
      },
      {
        where: { field: "project", op: "isEmpty", value: false },
        expected: ["T1", "T2", "T3", "T5"],
      },
      {
        where: {
          and: [
            { or: [{ field: "status", op: "in", value: ["blocked"] }, { status: "open" }] },
            { field: "priority", op: "gte", value: 3 },
            { not: { field: "title", op: "eq", value: "T5" } },
          ],
        },
        expected: ["T1", "T3"],
      },
    ] as const;

    for (const { where, expected } of cases) {
      const res = await query({ where });
      expect(res.status).toBe(200);
      expect(
        res.json.records
          .map((record: { data: { title: string } }) => record.data.title)
          .sort(),
      ).toEqual([...expected].sort());
    }

    const totals = await query({
      where: { status: "open" },
      aggregate: { groupBy: "status", select: { n: { fn: "count" }, total: { fn: "sum", field: "priority" } } },
    });
    expect(totals.json.groups).toEqual([{ key: "open", n: 3, total: 8 }]);

    await req(app, "POST", "/api/spaces/meta/records/tasks", {
      data: { title: "T6", status: "open", tags: [] },
    });
    const multiValueNeq = await query({
      where: { field: "projects.status", op: "neq", value: "active" },
    });
    expect(
      multiValueNeq.json.records
        .map((record: { data: { title: string } }) => record.data.title)
        .sort(),
    ).toEqual(["T3", "T4", "T5", "T6"]);
    const multiValueEq = await query({
      where: { field: "projects.status", op: "eq", value: "active" },
    });
    expect(
      multiValueEq.json.records
        .map((record: { data: { title: string } }) => record.data.title)
        .sort(),
    ).toEqual(["T1", "T2"]);
  });

  it("paginates with multi-sort keyset cursors (no gaps, no duplicates)", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await query({ orderBy: [{ field: "status" }, { field: "priority", dir: "desc" }], limit: 2, ...(cursor ? { cursor } : {}) });
      expect(res.status).toBe(200);
      seen.push(...res.json.records.map((r: { data: { title: string } }) => r.data.title));
      cursor = res.json.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    // Select fields sort in option order (open, blocked, done); within
    // status, priority desc.
    expect(seen).toEqual(["T5", "T1", "T2", "T3", "T4"]);
  });

  it("reads a field named like the record's own keys from the field", async () => {
    // Collections saved before such keys were refused can have one.
    await writeEarlierRecordSchema("meta", buildRecordCollectionSchema({
      id: "jobs",
      name: "Jobs",
      fields: { title: { type: "string" }, kind: { type: "select", values: ["build", "review"] } },
    }));
    for (const [title, kind] of [["J1", "review"], ["J2", "build"], ["J3", "build"]]) {
      expect((await req(app, "POST", "/api/spaces/meta/records/jobs", { data: { title, kind } })).status).toBe(201);
    }
    const ask = (body: unknown) => req(app, "POST", "/api/spaces/meta/records/jobs/query", body);
    const titles = (res: { json: { records: { data: { title: string } }[] } }) => res.json.records.map((r) => r.data.title);
    expect(titles(await ask({ where: { kind: "build" }, orderBy: "title" }))).toEqual(["J2", "J3"]);
    expect(titles(await ask({ where: { field: "kind", op: "eq", value: "review" } }))).toEqual(["J1"]);
    expect(titles(await ask({ orderBy: [{ field: "kind" }, { field: "title" }] }))).toEqual(["J2", "J3", "J1"]);
    const grouped = await ask({ aggregate: { groupBy: "kind", select: { n: { fn: "count" } } } });
    expect(grouped.json.groups).toHaveLength(2);
    expect(grouped.json.groups).toEqual(expect.arrayContaining([{ key: "review", n: 1 }, { key: "build", n: 2 }]));
  });

  it("rejects malformed AST input loudly", async () => {
    expect((await query({ where: { field: "status", op: "matches", value: "x" } })).status).toBe(400);
    expect((await query({ where: { field: "status", op: "in", value: "open" } })).status).toBe(400);
    // {and: "nope"} is a LEGACY filter now (scalar value -> field named "and");
    // a tree-shaped and with malformed children is still rejected.
    expect((await query({ where: { and: [123] } })).status).toBe(400);
    // Empty connectives are rejected: vacuous truth would make {and: []} and
    // {or: []} silently behave in opposite ways.
    expect((await query({ where: { and: [] } })).status).toBe(400);
    expect((await query({ where: { or: [] } })).status).toBe(400);
    // Tree nodes with extra keys are rejected, never silently narrowed.
    expect((await query({ where: { and: [{ field: "status", op: "eq", value: "open" }], status: "open" } })).status).toBe(400);
    expect((await query({ where: { field: "status", op: "eq", value: "open", bogus: 1 } })).status).toBe(400);
    expect((await query({ cursor: "garbage!" })).status).toBe(400);
    // Malformed operators in a flat map are rejected too.
    expect((await query({ where: { status: { in: "open" } } })).status).toBe(400);
  });

  it("compiles flat filters so they combine with every query feature and page", async () => {
    const expanded = await query({ where: { status: "open" }, expand: { project: true }, select: ["title"] });
    expect(expanded.status).toBe(200);
    expect(expanded.json.records.map((r: { data: { title: string } }) => r.data.title).sort()).toEqual(["T1", "T2", "T5"]);
    expect(Object.keys(expanded.json.expanded.projects).sort()).toEqual(["atlas", "beacon"]);

    const counted = await query({ where: { status: "open" }, aggregate: { select: { n: { fn: "count" } } } });
    expect(counted.json.groups).toEqual([{ n: 3 }]);

    // Flat filters also work as children of a predicate tree.
    const nested = await query({ where: { and: [{ status: "open" }, { priority: { gte: 3 } }] }, select: ["title"] });
    expect(nested.status).toBe(200);
    expect(nested.json.records.map((r: { data: { title: string } }) => r.data.title).sort()).toEqual(["T1", "T5"]);

    // A plain limit pages with a cursor until every record has been seen.
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await query({ limit: 2, ...(cursor ? { cursor } : {}) });
      for (const record of res.json.records) seen.add(record.id);
      cursor = res.json.nextCursor;
      if (!cursor) break;
    }
    expect(seen.size).toBe(5);
  });

  it("gates widget cross-collection reach on target-collection read permission", async () => {
    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "task-widget",
      name: "Task Widget",
      html: "<!doctype html><html><head></head><body></body></html>",
      permissions: { records: { tasks: { read: true } } },
    });
    const bridge = "/api/spaces/meta/widgets/task-widget/records/tasks/query";
    const denied = await req(app, "POST", bridge, { expand: { project: true } });
    expect(denied.status).toBe(403);
    expect(denied.json.missingPermission).toBe("permissions.records.projects.read");
    const deniedPath = await req(app, "POST", bridge, { where: { field: "project.status", op: "eq", value: "active" } });
    expect(deniedPath.status).toBe(403);

    await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "full-widget",
      name: "Full Widget",
      html: "<!doctype html><html><head></head><body></body></html>",
      permissions: { records: { tasks: { read: true }, projects: { read: true } } },
    });
    const allowed = await req(app, "POST", "/api/spaces/meta/widgets/full-widget/records/tasks/query", { expand: { project: true } });
    expect(allowed.status).toBe(200);
    expect(allowed.json.expanded.projects.atlas).toBeDefined();
  });
});
