import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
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

const testDir = join(tmpdir(), `worktable-schema-v2-${Date.now()}`);

describe("record schema v2: new field types, read-lift, version stamping", () => {
  let app: Hono;

  beforeEach(async () => {
    mkdirSync(join(testDir, "spaces"), { recursive: true });
    setWorkspaceRootOverride(testDir);
    app = buildTestApp();
    await req(app, "POST", "/api/spaces", { name: "Meta" });
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true });
  });

  it("validates the new field types on write", async () => {
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: {
        status: { type: "select", values: ["open", "done"] },
        tags: { type: "multi_select", values: ["red", "blue"] },
        project: { type: "relation", references: "projects" },
        owners: { type: "relation", references: "people", many: true },
        homepage: { type: "url" },
        contact: { type: "email" },
        due: { type: "date" },
        at: { type: "datetime" },
      },
    });
    const cases: [Record<string, unknown>, number][] = [
      [{ due: "2026-10-19" }, 201],
      [{ due: "2026-9-1" }, 201],
      [{ due: "Sep 1" }, 400],
      [{ due: "2026-02-30" }, 400],
      [{ at: "2026-10-19T08:45:13.365Z" }, 201],
      [{ at: "2026-10-19T08:45" }, 201],
      [{ at: "2026-9-1T08:45" }, 201],
      [{ at: "yesterday" }, 400],
      // A date has no time, and a date-time needs one.
      [{ due: "2026-10-19T08:45:00Z" }, 400],
      [{ at: "2026-10-19" }, 400],
      [{ at: "2026-10-19T25:00" }, 400],
      [{ status: "open" }, 201],
      [{ status: "nope" }, 400],
      [{ tags: ["red", "blue"] }, 201],
      [{ tags: ["red", "green"] }, 400],
      [{ tags: "red" }, 400],
      [{ project: "atlas-rebuild" }, 201],
      [{ project: "Not A Canonical Id!" }, 400],
      [{ owners: ["ada", "grace"] }, 201],
      [{ owners: "ada" }, 400],
      [{ homepage: "https://example.com/x" }, 201],
      [{ homepage: "not a url" }, 400],
      [{ contact: "ada@example.com" }, 201],
      [{ contact: "not-an-email" }, 400],
    ];
    for (const [data, expected] of cases) {
      const res = await req(app, "POST", "/api/spaces/meta/records/tasks", { data: { title: "t", ...data } });
      expect(res.status).toBe(expected);
    }
  });

  it("validates only the fields an update changes", async () => {
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Tasks",
      fields: { title: { type: "string" }, due: { type: "date" } },
    });
    await req(app, "POST", "/api/spaces/meta/records/tasks", { id: "old", data: { title: "Old" } });
    // A value written before the rule (or by hand) stays readable and does
    // not block edits to other fields.
    const path = join(testDir, "spaces", "meta", "records", "tasks", "old.yaml");
    writeFileSync(path, readFileSync(path, "utf8").replace('title: "Old"', 'title: "Old"\n  due: "Sep 1"'));
    const edit = await req(app, "PATCH", "/api/spaces/meta/records/tasks/old", { data: { title: "Renamed" } });
    expect(edit.status).toBe(200);
    expect(edit.json.record.data).toEqual({ title: "Renamed", due: "Sep 1" });
    const badDate = await req(app, "PATCH", "/api/spaces/meta/records/tasks/old", { data: { due: "Oct 2" } });
    expect(badDate.status).toBe(400);
  });
});
