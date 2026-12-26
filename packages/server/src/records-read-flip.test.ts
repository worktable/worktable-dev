import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { recordIndex } from "./record-index.ts";
import { buildRecordFile, writeRecord } from "./record-store.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { recordsRouter } from "./routes/records.ts";
import { ownerIdentity } from "./auth.ts";

function buildTestApp() {
  const app = new Hono();
  app.onError((err, c) => c.json({ error: err.message, code: "INTERNAL_ERROR" }, 500));
  app.use("*", async (c, next) => {
    c.set("identity", ownerIdentity());
    return next();
  });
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

const QUERY_BATTERY: unknown[] = [
  {},
  { includeArchived: true },
  { where: { status: "open" } },
  { where: { status: { in: ["open", "blocked"] } } },
  { where: { title: { contains: "bridge" } } },
  { where: { due: { gte: "2026-02-01", lte: "2026-12-31" } } },
  { where: { priority: { gt: 1 } }, orderBy: "priority", order: "desc" },
  { search: "bridge" },
  { orderBy: "priority" },
  { orderBy: "priority", order: "desc", limit: 2 },
  { limit: 1 },
];

async function seedCollection() {
  await req(app, "POST", "/api/spaces", { name: "Meta" });
  await req(app, "POST", "/api/spaces/meta/records", {
    id: "tasks",
    name: "Launch Tasks",
    fields: { title: { type: "string", required: true }, priority: { type: "number" }, due: { type: "date" } },
  });
  const tiedUpdatedAt = "2026-01-01T00:00:00.000Z";
  for (const record of [
    buildRecordFile({ id: "fix-the-bridge", collectionId: "tasks", data: { title: "Fix the bridge", status: "open", priority: 3, due: "2026-03-01" } }),
    buildRecordFile({ id: "paint-the-shed", collectionId: "tasks", data: { title: "Paint the shed", status: "done", priority: 3, due: "2026-01-15" } }),
    buildRecordFile({ id: "bridge-inspection", collectionId: "tasks", data: { title: "Bridge inspection", status: "blocked", priority: 10, due: "2026-06-30" } }),
  ]) {
    record.updatedAt = tiedUpdatedAt;
    await writeRecord("meta", record);
  }
  const archived = buildRecordFile({ id: "old-task", collectionId: "tasks", data: { title: "Old bridge memo", priority: 7 } });
  archived.archive = { archivedAt: new Date().toISOString(), archivedBy: "user" };
  await writeRecord("meta", archived);
  // One corrupt file on disk, excluded-but-diagnosed by both read paths.
  writeFileSync(join(workspaceDir, "spaces", "meta", "records", "tasks", "corrupt.yaml"), "data: [broken\n  x: {\n");
}

describe("record read flip (index vs file scan)", () => {
  beforeEach(async () => {
    workspaceDir = mkdtempSync(join(tmpdir(), "worktable-flip-ws-"));
    appDir = mkdtempSync(join(tmpdir(), "worktable-flip-app-"));
    mkdirSync(join(workspaceDir, "spaces"), { recursive: true });
    setWorkspaceRootOverride(workspaceDir);
    setAppDirOverride(appDir);
    app = buildTestApp();
    await seedCollection();
  });

  afterEach(() => {
    delete process.env["WORKTABLE_RECORDS_INDEX"];
    recordIndex.stop();
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    for (const dir of [workspaceDir, appDir]) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("returns identical query results from the index and the file scan", async () => {
    recordIndex.start();
    await recordIndex.whenReady();
    expect(recordIndex.isReady()).toBe(true);

    const viaIndex: unknown[] = [];
    for (const query of QUERY_BATTERY) {
      const res = await req(app, "POST", "/api/spaces/meta/records/tasks/query", query);
      expect(res.status).toBe(200);
      viaIndex.push(res.json.records);
    }

    process.env["WORKTABLE_RECORDS_INDEX"] = "0";
    const viaFiles: unknown[] = [];
    for (const query of QUERY_BATTERY) {
      const res = await req(app, "POST", "/api/spaces/meta/records/tasks/query", query);
      expect(res.status).toBe(200);
      viaFiles.push(res.json.records);
    }

    expect(viaIndex).toEqual(viaFiles);
    expect((viaFiles[0] as Array<{ id: string }>).map((record) => record.id)).toEqual([
      "bridge-inspection",
      "fix-the-bridge",
      "paint-the-shed",
    ]);
    expect((viaFiles[8] as Array<{ id: string }>).map((record) => record.id)).toEqual([
      "fix-the-bridge",
      "paint-the-shed",
      "bridge-inspection",
    ]);
    // Sanity: the battery actually exercised data (not all empty).
    expect((viaIndex[0] as unknown[]).length).toBe(3);
  });
});
