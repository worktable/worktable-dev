import { ownerIdentity } from "./auth.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { recordIndex } from "./record-index.ts";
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

let workspaceDir: string;
let appDir: string;
let app: Hono;

async function seed() {
  await req(app, "POST", "/api/spaces", { name: "Meta" });
  await req(app, "POST", "/api/spaces/meta/records", { id: "projects", name: "Projects", fields: { title: { type: "string", required: true } } });
  await req(app, "POST", "/api/spaces/meta/records", {
    id: "tasks",
    name: "Tasks",
    fields: {
      title: { type: "string", required: true },
      project: { type: "relation", references: "projects", onDelete: "restrict" },
      reviewers: { type: "relation", references: "people", many: true, onDelete: "setNull" },
      mention: { type: "relation", references: "people", onDelete: "setNull" },
    },
  });
  await req(app, "POST", "/api/spaces/meta/records", { id: "people", name: "People", fields: { name: { type: "string", required: true } } });
  await req(app, "POST", "/api/spaces/meta/records/projects", { data: { title: "Atlas" } });
  await req(app, "POST", "/api/spaces/meta/records/people", { data: { name: "Ada" } });
  await req(app, "POST", "/api/spaces/meta/records/people", { data: { name: "Grace" } });
  await req(app, "POST", "/api/spaces/meta/records/tasks", {
    data: { title: "Fix bridge", project: "atlas", reviewers: ["ada", "grace"], mention: "ada" },
  });
}

describe("record relations: refs, delete policies, integrity warnings", () => {
  beforeEach(async () => {
    workspaceDir = mkdtempSync(join(tmpdir(), "worktable-rel-ws-"));
    appDir = mkdtempSync(join(tmpdir(), "worktable-rel-app-"));
    mkdirSync(join(workspaceDir, "spaces"), { recursive: true });
    setWorkspaceRootOverride(workspaceDir);
    setAppDirOverride(appDir);
    app = buildTestApp();
    recordIndex.start();
    await recordIndex.whenReady();
    await seed();
  });

  afterEach(() => {
    recordIndex.stop();
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    for (const dir of [workspaceDir, appDir]) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("setNull never wipes a field that no longer points at the deleted record", async () => {
    const { buildRecordFile } = await import("./record-store.ts");
    const { stringifyCanonicalYaml } = await import("./yaml.ts");
    const { writeFileSync } = await import("node:fs");
    await req(app, "POST", "/api/spaces/meta/records/people", { data: { name: "Bob" } });
    // Retarget mention ada -> bob by writing the file directly WITHOUT letting
    // the index ingest it (a simulated missed watcher event): the index still
    // holds the stale ada edge, but the file is the truth.
    const existing = (await req(app, "GET", "/api/spaces/meta/records/tasks/fix-bridge")).json.record;
    const retargeted = buildRecordFile({ id: "fix-bridge", collectionId: "tasks", data: { ...existing.data, mention: "bob" }, existing });
    writeFileSync(join(workspaceDir, "spaces", "meta", "records", "tasks", "fix-bridge.yaml"), stringifyCanonicalYaml(retargeted));

    // A restricted target can't be deleted while something points at it.
    expect((await req(app, "DELETE", "/api/spaces/meta/records/projects/atlas")).status).toBe(409);
    const deleted = await req(app, "DELETE", "/api/spaces/meta/records/people/ada");
    expect(deleted.status).toBe(200);
    const task = (await req(app, "GET", "/api/spaces/meta/records/tasks/fix-bridge")).json.record;
    // The stale edge must not null the retargeted field; the list field (which
    // really did contain ada) is still filtered.
    expect(task.data.mention).toBe("bob");
    expect(task.data.reviewers).toEqual(["grace"]);
  });

  it("onDelete setNull clears single references and filters id lists", async () => {
    const deleted = await req(app, "DELETE", "/api/spaces/meta/records/people/ada");
    expect(deleted.status).toBe(200);
    const task = (await req(app, "GET", "/api/spaces/meta/records/tasks/fix-bridge")).json.record;
    expect(task.data.mention).toBeNull();
    expect(task.data.reviewers).toEqual(["grace"]);
    expect(recordIndex.listInboundRefs("meta", "people", "ada")).toEqual([]);

    // A restricted record can be deleted once nothing points at it.
    expect((await req(app, "DELETE", "/api/spaces/meta/records/projects/atlas")).status).toBe(409);
    await req(app, "PATCH", "/api/spaces/meta/records/tasks/fix-bridge", { data: { project: null } });
    expect((await req(app, "DELETE", "/api/spaces/meta/records/projects/atlas")).status).toBe(200);
  });
});
