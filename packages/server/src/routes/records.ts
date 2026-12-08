import { requireScope, restWriteActor } from "../auth.ts";
import { Hono } from "hono";
import { z } from "zod";
import { CanonicalIdSchema, type RecordChange, type RecordFile } from "@worktable/types";
import { readSpace } from "../store.ts";
import { agentNamesByPrincipal } from "../agent-connection-store.ts";
import { buildRecordCollectionSchema, createRecord, deleteRecord, getRecordDiagnostics, listIntegrityWarnings, listRecordCollections, listRecords, queryRecords, readRecord, readRecordChanges, readRecordCollectionSchema, RecordQueryError, RECORD_REVERT_LIMIT, revertRecordChanges, setRecordArchive, undoRecordChange, updateRecord, writeRecordCollectionSchema } from "../record-store.ts";
import { recordIndex, recordIndexEnabled } from "../record-index.ts";
import { noteRecordMutated } from "../search-index.ts";
import { wsManager } from "../ws.ts";
import { filesEnabled } from "../files-enabled.ts";
import { importIntoRecords, proposeImport } from "../records-import.ts";

export const recordsRouter = new Hono();

/** Changes a history read returns unless asked for more, and the most it returns. */
const RECORD_HISTORY_PAGE = 100;
const RECORD_HISTORY_PAGE_MAX = 500;

// Loose on purpose, mirroring the store's tolerant reader: unknown per-field
// keys and unknown TYPES from a newer Worktable must round-trip through this
// route unharmed — a strict object here silently stripped newer metadata on
// every save, and a closed type enum made any schema containing a newer type
// uneditable. Known-type validation happens in the store at write time.
const FieldSchema = z.looseObject({
  type: z.string().min(1),
  // Display name, separate from the slug key (renaming it touches schema.yaml only).
  name: z.string().optional(),
  required: z.boolean().optional(),
  values: z.array(z.string()).optional(),
  references: z.string().optional(),
  description: z.string().optional(),
  many: z.boolean().optional(),
  inverse: z.string().optional(),
  onDelete: z.enum(["restrict", "setNull", "none"]).optional(),
  unit: z.string().optional(),
});

const CollectionSchema = z.object({
  id: z.string().optional(),
  name: z.string().min(1).optional(),
  description: z.string().optional(),
  wellKnownType: z.string().optional(),
  fields: z.record(z.string(), FieldSchema).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  titleField: z.string().nullable().optional(),
  createdBy: z.string().optional(),
});

const CreateRecordSchema = z.object({
  id: z.string().optional(),
  data: z.record(z.string(), z.unknown()),
  metadata: z.record(z.string(), z.unknown()).optional(),
  createdBy: z.string().optional(),
});

const UpdateRecordSchema = z.object({
  data: z.record(z.string(), z.unknown()).optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  updatedBy: z.string().optional(),
});

async function ensureSpace(spaceId: string) {
  const { data: space, error } = await readSpace(spaceId);
  return error || !space ? error ?? "Space not found" : null;
}

/**
 * A Space's record collections, as GET /api/spaces/:spaceId/records sends
 * them and the sidebar bundle carries them.
 */
export async function listSpaceCollections(spaceId: string) {
  const error = await ensureSpace(spaceId);
  if (error) return { error } as const;
  return { collections: await listRecordCollections(spaceId) } as const;
}

recordsRouter.get("/", requireScope("records:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const result = await listSpaceCollections(spaceId);
  if ("error" in result) return c.json({ error: result.error, code: "NOT_FOUND" }, 404);
  return c.json(result);
});

recordsRouter.post("/", requireScope("records:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const error = await ensureSpace(spaceId);
  if (error) return c.json({ error, code: "NOT_FOUND" }, 404);
  const body = await c.req.json().catch(() => null);
  const parsed = CollectionSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const id = parsed.data.id ?? ((parsed.data.name ?? "collection").toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "collection");
  const existing = await readRecordCollectionSchema(spaceId, id);
  // ifAbsent=true is the strict-create contract (used by the web UI): the
  // default upsert would let a colliding name silently edit the existing
  // collection's schema. The store enforces it under the schema write lock,
  // so racing creates cannot both pass.
  const ifAbsent = c.req.query("ifAbsent") === "true";
  if (existing.data && ifAbsent) {
    return c.json({ error: `Collection "${id}" already exists`, code: "CONFLICT" }, 409);
  }
  const schema = buildRecordCollectionSchema({ id, name: parsed.data.name ?? id, description: parsed.data.description, wellKnownType: parsed.data.wellKnownType, fields: parsed.data.fields, metadata: parsed.data.metadata, titleField: parsed.data.titleField, createdBy: restWriteActor(c, parsed.data.createdBy), existing: existing.data ?? undefined });
  const result = await writeRecordCollectionSchema(spaceId, schema, { ifAbsent });
  if (result.conflict) return c.json({ error: result.error ?? `Collection "${id}" already exists`, code: "CONFLICT" }, 409);
  if (result.error || !result.data) return c.json({ error: result.error ?? "Write failed", code: "VALIDATION_ERROR" }, 400);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_collection_update", spaceId, collectionId: id, data: result.data });
  return c.json({ collection: result.data }, existing.data ? 200 : 201);
});

recordsRouter.get("/:collectionId", requireScope("records:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const error = await ensureSpace(spaceId);
  if (error) return c.json({ error, code: "NOT_FOUND" }, 404);
  const includeArchived = c.req.query("includeArchived") === "true";
  // includeRecords=false is the metadata read (schema + health) for clients
  // that page rows through /query — it must not list or hash the collection.
  // With the record index ready, diagnostics, integrity and health all come
  // from the projection. Without it, listRecords is the file scan that
  // refreshes the diagnostics cache, so it still runs.
  const includeRecords = c.req.query("includeRecords") !== "false";
  const records = includeRecords || !recordIndexEnabled() || !recordIndex.isReady()
    ? await listRecords(spaceId, collectionId, { includeArchived })
    : null;
  const schema = await readRecordCollectionSchema(spaceId, collectionId);
  const diagnostics = await getRecordDiagnostics(spaceId, collectionId);
  const integrity = await listIntegrityWarnings(spaceId, collectionId);
  const projection = await recordIndex.projectionHealth(spaceId, collectionId);
  return c.json({
    ...(includeRecords ? { records } : {}),
    schema: schema.data,
    diagnostics,
    integrityWarnings: integrity.warnings,
    integrityWarningsComplete: integrity.complete,
    projection,
  });
});

const ImportBody = z.strictObject({
  path: z.string().min(1).max(4096),
  dryRun: z.boolean().optional(),
  columns: z
    .array(
      z.strictObject({
        column: z.string().min(1),
        field: z.string().min(1),
        type: z.enum(["text", "number", "date", "boolean"]),
      })
    )
    .max(200)
    .optional(),
  idColumn: z.string().optional(),
  titleColumn: z.string().optional(),
  name: z.string().trim().min(1).max(200).optional(),
});

// Import a CSV, TSV or JSONL file in the Space into a collection: with
// dryRun, the proposed fields; with columns, those columns imported, by the
// rules agents' imports keep.
// Reading the file needs documents:read, as an agent's import does.
recordsRouter.post("/:collectionId/import", requireScope("records:write"), requireScope("documents:read"), async (c) => {
  if (!filesEnabled()) return c.json({ error: "Not found" }, 404);
  const parsed = ImportBody.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) {
    return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  }
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  try {
    if (parsed.data.dryRun || !parsed.data.columns) {
      return c.json({ proposal: await proposeImport(spaceId, parsed.data.path, collectionId) });
    }
    const result = await importIntoRecords({
      spaceId,
      path: parsed.data.path,
      collectionId,
      columns: parsed.data.columns,
      ...(parsed.data.idColumn ? { idColumn: parsed.data.idColumn } : {}),
      ...(parsed.data.titleColumn ? { titleColumn: parsed.data.titleColumn } : {}),
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
      createdBy: restWriteActor(c),
    });
    wsManager.broadcast(spaceId, { type: "record_collection_update", spaceId, collectionId });
    return c.json(result);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : String(error) }, 400);
  }
});

recordsRouter.post("/:collectionId/query", requireScope("records:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const error = await ensureSpace(spaceId);
  if (error) return c.json({ error, code: "NOT_FOUND" }, 404);
  const body = await c.req.json().catch(() => ({}));
  try {
    return c.json(await queryRecords(spaceId, collectionId, body ?? {}));
  } catch (err) {
    if (err instanceof RecordQueryError) return c.json({ error: err.message, code: "VALIDATION_ERROR" }, 400);
    throw err;
  }
});

recordsRouter.post("/:collectionId/reconcile", requireScope("records:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const error = await ensureSpace(spaceId);
  if (error) return c.json({ error, code: "NOT_FOUND" }, 404);
  if (!recordIndexEnabled() || !recordIndex.isReady()) {
    return c.json({ error: "The record projection is unavailable or still indexing", code: "PROJECTION_DISABLED" }, 503);
  }
  const projection = await recordIndex.reconcileCollection(spaceId, collectionId);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_collection_update", spaceId, collectionId });
  return c.json({ ok: true, projection });
});

recordsRouter.post("/:collectionId", requireScope("records:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const body = await c.req.json().catch(() => null);
  const parsed = CreateRecordSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const result = await createRecord(spaceId, collectionId, { ...parsed.data, createdBy: restWriteActor(c, parsed.data.createdBy) });
  if (result.error || !result.data) return c.json({ error: result.error ?? "Write failed", code: "VALIDATION_ERROR" }, 400);
  // An explicit id never overwrites: answer with the stored record unchanged.
  if (!result.created) return c.json({ error: result.matchedBy ? `Record ${result.data.id} already has this ${result.matchedBy}` : `Record ${result.data.id} already exists; update it instead`, code: "CONFLICT", record: result.data }, 409);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId: result.data.id, data: result.data });
  return c.json({ record: result.data, recordId: result.data.id }, 201);
});

recordsRouter.get("/:collectionId/:recordId", requireScope("records:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const recordId = c.req.param("recordId") ?? "";
  const { data, error } = await readRecord(spaceId, collectionId, recordId);
  if (error || !data) return c.json({ error: error ?? "Record not found", code: "NOT_FOUND" }, 404);
  return c.json({ record: data });
});

// What one Activity line covers: for each of its records, the changes the
// line's calls made, newest first. Asked for when a person opens the line. A
// record no longer there is left out.
const ActivityChangesSchema = z.object({
  records: z.array(z.string().min(1)).min(1).max(50),
  calls: z.array(z.string().min(1)).min(1).max(50),
});
/** Changes the route returns for each record, at most. */
const ACTIVITY_CHANGES_PER_RECORD = 20;

recordsRouter.post("/:collectionId/changes", requireScope("records:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const parsed = ActivityChangesSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const { records } = parsed.data;
  const calls = new Set(parsed.data.calls);
  const names = await agentNamesByPrincipal().catch(() => new Map<string, string>());
  const found: { id: string; record: RecordFile; changes: RecordChange[] }[] = [];
  for (const id of new Set(records)) {
    const [{ data: record }, { data: changes }] = await Promise.all([
      readRecord(spaceId, collectionId, id),
      readRecordChanges(spaceId, collectionId, id),
    ]);
    if (!record || !changes) continue;
    const made = changes
      .filter((change) => change.call !== undefined && calls.has(change.call))
      .slice(0, ACTIVITY_CHANGES_PER_RECORD)
      .map((change) =>
        change.by.kind === "agent" && names.has(change.by.id)
          ? { ...change, by: { ...change.by, name: names.get(change.by.id)! } }
          : change
      );
    found.push({ id, record, changes: made });
  }
  return c.json({ records: found });
});

// A record's kept changes, newest first. Asked for when a person opens its
// history, never with the record or its collection.
recordsRouter.get("/:collectionId/:recordId/history", requireScope("records:read"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const recordId = c.req.param("recordId") ?? "";
  const { data, error } = await readRecordChanges(spaceId, collectionId, recordId);
  if (error || !data) return c.json({ error: error ?? "Record not found", code: "NOT_FOUND" }, 404);
  // The newest first, a page of them: `total` says how many there are, and
  // `before` asks for the changes older than the one it names. A change that
  // is no longer kept has nothing older left, so it answers with none.
  const asked = Number(c.req.query("limit") ?? RECORD_HISTORY_PAGE);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, RECORD_HISTORY_PAGE_MAX) : RECORD_HISTORY_PAGE;
  const before = c.req.query("before");
  const from = before === undefined ? 0 : data.findIndex((change) => change.id === before) + 1 || data.length;
  // Agents show under the names they have now, as in Activity.
  const names = await agentNamesByPrincipal().catch(() => new Map<string, string>());
  const changes = data.slice(from, from + limit).map((change) =>
    change.by.kind === "agent" && names.has(change.by.id)
      ? { ...change, by: { ...change.by, name: names.get(change.by.id)! } }
      : change
  );
  return c.json({ changes, total: data.length });
});

// Put records back the way they were before some of their kept changes, named
// by the calls that made them (an Activity line) or by id. With dryRun, what
// would go back and what would be left, writing nothing. People only.
const RevertSchema = z.object({
  records: z
    .array(
      z.object({
        id: CanonicalIdSchema,
        // Lines picked together can name many calls; each is only looked up.
        calls: z.array(z.string().min(1)).min(1).max(500).optional(),
        changes: z.array(z.string().min(1)).min(1).max(500).optional(),
      })
    )
    .min(1)
    .max(RECORD_REVERT_LIMIT),
  dryRun: z.boolean().optional(),
});

recordsRouter.post("/:collectionId/revert", requireScope("records:write"), async (c) => {
  if (c.get("identity")?.principal?.type === "agent") {
    return c.json({ error: "Agents write an earlier value back as an ordinary change.", code: "FORBIDDEN" }, 403);
  }
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const parsed = RevertSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const { data, error } = await revertRecordChanges(
    spaceId,
    collectionId,
    parsed.data.records.map((item) => ({
      recordId: item.id,
      ...(item.changes ? { changes: item.changes } : {}),
      ...(item.calls ? { calls: item.calls } : {}),
    })),
    restWriteActor(c),
    parsed.data.dryRun === true
  );
  if (error || !data) return c.json({ error: error ?? "Revert failed", code: "VALIDATION_ERROR" }, 400);
  const reverted = data.filter((item) => item.reverted && item.record);
  if (reverted.length > 0) {
    noteRecordMutated();
    for (const item of reverted) {
      wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId: item.id, data: item.record });
    }
  }
  return c.json({ records: data });
});

// Put a record back the way it was before one of its kept changes. A person
// undoes; an agent writes the earlier value back as an ordinary change.
recordsRouter.post("/:collectionId/:recordId/history/:changeId/undo", requireScope("records:write"), async (c) => {
  if (c.get("identity")?.principal?.type === "agent") {
    return c.json({ error: "Agents write an earlier value back as an ordinary change.", code: "FORBIDDEN" }, 403);
  }
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const recordId = c.req.param("recordId") ?? "";
  const changeId = c.req.param("changeId") ?? "";
  const result = await undoRecordChange(spaceId, collectionId, recordId, changeId, restWriteActor(c));
  if (result.error || !result.data) return c.json({ error: result.error ?? "Undo failed", code: "CONFLICT" }, 409);
  if (!result.unchanged) {
    noteRecordMutated();
    wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId, data: result.data });
  }
  return c.json({ record: result.data });
});

recordsRouter.patch("/:collectionId/:recordId", requireScope("records:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const recordId = c.req.param("recordId") ?? "";
  const body = await c.req.json().catch(() => null);
  const parsed = UpdateRecordSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.message, code: "VALIDATION_ERROR" }, 400);
  const result = await updateRecord(spaceId, collectionId, recordId, { ...parsed.data, updatedBy: restWriteActor(c, parsed.data.updatedBy) });
  if (result.error || !result.data) return c.json({ error: result.error ?? "Update failed", code: "VALIDATION_ERROR" }, 400);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId, data: result.data });
  return c.json({ record: result.data });
});

// Archive/restore mirror the widget routes: archived records stay on disk
// and in queries behind includeArchived, unlike delete.
recordsRouter.post("/:collectionId/:recordId/archive", requireScope("records:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const recordId = c.req.param("recordId") ?? "";
  const body = await c.req.json().catch(() => ({}));
  const reason = typeof body?.reason === "string" ? body.reason : undefined;
  const archivedBy = typeof body?.archivedBy === "string" ? body.archivedBy : undefined;
  const result = await setRecordArchive(spaceId, collectionId, recordId, { archivedBy: restWriteActor(c, archivedBy), ...(reason ? { reason } : {}) });
  if (result.error || !result.data) return c.json({ error: result.error ?? "Archive failed", code: "NOT_FOUND" }, 404);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId, data: result.data });
  return c.json({ ok: true, record: result.data });
});

recordsRouter.post("/:collectionId/:recordId/restore", requireScope("records:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const recordId = c.req.param("recordId") ?? "";
  const result = await setRecordArchive(spaceId, collectionId, recordId, null, restWriteActor(c));
  if (result.error || !result.data) return c.json({ error: result.error ?? "Restore failed", code: "NOT_FOUND" }, 404);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_update", spaceId, collectionId, recordId, data: result.data });
  return c.json({ ok: true, record: result.data });
});

recordsRouter.delete("/:collectionId/:recordId", requireScope("records:write"), async (c) => {
  const spaceId = c.req.param("spaceId") ?? "";
  const collectionId = c.req.param("collectionId") ?? "";
  const recordId = c.req.param("recordId") ?? "";
  const result = await deleteRecord(spaceId, collectionId, recordId);
  if (result.error) return c.json({ error: result.error, code: "CONFLICT" }, 409);
  noteRecordMutated();
  wsManager.broadcast(spaceId, { type: "record_deleted", spaceId, collectionId, recordId });
  return c.json({ ok: true });
});
