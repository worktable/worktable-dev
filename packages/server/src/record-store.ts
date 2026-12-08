import { captureWorkSaved, currentAnalyticsContext, isAnalyticsMaintenance } from "./analytics.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import { existsSync } from "node:fs";
import { actorFromAttribution, recordActivity } from "./activity-log.ts";
import { assertSpaceAccess } from "./team-policy.ts";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { reserveStorage, StorageLimitError } from "./storage-limit.ts";
import { dirname, join } from "node:path";
import { CanonicalIdSchema, isReservedRecordFieldKey, normalizeRecordFieldType, recordTitleFieldKey, TITLE_FIELD_TYPES, parseDocumentReference, RecordCollectionSchemaSchema, RecordFileSchema, RecordQuerySchema, requiresSchemaV2, WidgetIdSchema, type ActivityActor, type RecordChange, type RecordCollectionSchema, type RecordValueChange, type RecordCollectionSummary, type RecordDiagnostic, type RecordFile, type RecordQuery, type RecordQueryResult } from "@worktable/types";
import { readDocAliases, resolveDocAliasIn } from "./doc-aliases.ts";
import { compareFieldValues, compareForOrder, fieldValue, isMissing, recordMatchesSearch, RecordQueryShapeError, referencedCollections, runQueryV2 } from "./record-query.ts";
import { notifyRecordChanged } from "./record-events.ts";
import { changesSince, forgetRecordHistory, noteRecordChange, readRecordHistory } from "./record-history.ts";
import { recordRevision } from "./record-revision.ts";
import { agentNamesByPrincipal } from "./agent-connection-store.ts";
import { recordIndex, recordIndexEnabled } from "./record-index.ts";
import { atomicWriteText, deduplicateSlug, ensureSpaceDirectories, getSpacesBaseDir, slugify, withStoreWriteLock } from "./store.ts";
import { parseCanonicalYaml, stringifyCanonicalYaml } from "./yaml.ts";

export type { RecordQuery } from "@worktable/types";

export class RecordQueryError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid record query: ${issues.join("; ")}`);
    this.name = "RecordQueryError";
    this.issues = issues;
  }
}

// The single validation gate for record queries. Every read path (REST, widget
// bridge, MCP) flows through listRecords, which calls this — so caps like the
// max limit cannot be bypassed by a caller that skips route-level validation.
export function parseRecordQuery(input: unknown): RecordQuery {
  const parsed = RecordQuerySchema.safeParse(input ?? {});
  if (!parsed.success) {
    throw new RecordQueryError(parsed.error.issues.map((issue) => `${issue.path.join(".") || "query"}: ${issue.message}`));
  }
  return parsed.data;
}

function isCanonicalId(id: string): boolean {
  return CanonicalIdSchema.safeParse(id).success;
}

function invalidIdError(kind: string, id: string): string {
  return `Invalid ${kind} id: ${id}. Ids use lowercase letters, digits and hyphens, starting and ending with a letter or digit (for example "ds-3f2a9c")`;
}

function spaceDir(spaceId: string): string {
  assertSpaceAccess(spaceId);
  return join(getSpacesBaseDir(), spaceId);
}

function recordsDir(spaceId: string): string {
  return join(spaceDir(spaceId), "records");
}

function collectionDir(spaceId: string, collectionId: string): string {
  return join(recordsDir(spaceId), collectionId);
}

function schemaPath(spaceId: string, collectionId: string): string {
  return join(collectionDir(spaceId, collectionId), "schema.yaml");
}

/** The per-field properties that affect record VALIDATION (name,
 *  description, unit, inverse, and onDelete do not — onDelete matters at
 *  delete time, not write time). The gate scans rows only when one of
 *  these changes. */
function validationProjection(field: RecordCollectionSchema["fields"][string]): Record<string, unknown> {
  return {
    type: field.type,
    required: field.required ?? false,
    values: field.values ?? null,
    references: field.references ?? null,
    many: field.many ?? false,
    unique: field.unique ?? false,
  };
}

/** True when an existing field's new rules accept every value the old rules
 *  accepted (more select options, or no longer required), so no stored record
 *  can break and the gate can skip its row scan. */
function onlyLoosens(prev: Record<string, unknown>, next: Record<string, unknown>): boolean {
  if (prev.type !== next.type || prev.references !== next.references || prev.many !== next.many) return false;
  if (next.required && !prev.required) return false;
  if (next.unique && !prev.unique) return false;
  if (next.values === null) return true;
  if (prev.values === null) return false;
  const allowed = new Set(next.values as string[]);
  return (prev.values as string[]).every((value) => allowed.has(value));
}

/** Lock shared by record writes and schema writes: the conforming-row gate
 *  must not race a record landing between its scan and the schema write.
 *  Lock ordering is acyclic: record writers hold their per-record (or
 *  #create) lock, THEN this gate; the schema writer holds this gate, THEN
 *  the schema file lock — record writers never take the schema file lock. */
function schemaGateKey(spaceId: string, collectionId: string): string {
  return `${collectionDir(spaceId, collectionId)}#schema-gate`;
}

/** Held around every create and update, from reading the schema and the
 *  duplicate check through the write, and by schema writes. Taking it
 *  whatever the schema says means a write can't check against a schema
 *  without unique fields while a schema write makes one unique. It is taken
 *  before any other record lock, so the ordering stays acyclic. */
function uniqueLockKey(spaceId: string, collectionId: string): string {
  return `${collectionDir(spaceId, collectionId)}#unique`;
}

const UNIQUE_FIELD_TYPES = new Set(["string", "text", "url", "email", "person", "number", "date", "datetime", "select"]);

function uniqueFieldKeys(schema: RecordCollectionSchema | null | undefined): string[] {
  return Object.entries(schema?.fields ?? {}).filter(([, field]) => field.unique).map(([key]) => key);
}

/** Runs `fn` under the unique lock with the schema read inside it. */
async function withUniqueLock<T>(spaceId: string, collectionId: string, fn: (schema: RecordCollectionSchema | null) => Promise<T>): Promise<T> {
  return withStoreWriteLock(uniqueLockKey(spaceId, collectionId), async () => fn((await readRecordCollectionSchema(spaceId, collectionId)).data));
}

/** The first unique field whose value in `data` another record already
 *  holds (archived records count). Empty values never clash. */
async function findUniqueClash(
  spaceId: string,
  collectionId: string,
  schema: RecordCollectionSchema | null,
  data: Record<string, unknown>,
  options: { excludeId?: string; onlyKeys?: ReadonlySet<string> } = {},
): Promise<{ field: string; recordId: string } | null> {
  // Without a ready index, one file scan serves every unique field.
  let scanned: RecordFile[] | null = null;
  for (const field of uniqueFieldKeys(schema)) {
    if (options.onlyKeys && !options.onlyKeys.has(field)) continue;
    const value = data[field];
    if (typeof value !== "string" && typeof value !== "number") continue;
    if (value === "") continue;
    let ids = recordIndexEnabled() ? recordIndex.findIdsByFieldValue(spaceId, collectionId, field, value) : null;
    if (!ids) {
      scanned ??= await listRecords(spaceId, collectionId, { includeArchived: true });
      ids = scanned.filter((record) => record.data[field] === value).map((record) => record.id);
    }
    const other = ids.find((id) => id !== options.excludeId);
    if (other) return { field, recordId: other };
  }
  return null;
}

function recordPath(spaceId: string, collectionId: string, recordId: string): string {
  return join(collectionDir(spaceId, collectionId), `${recordId}.yaml`);
}

async function readYamlFile(path: string): Promise<unknown> {
  return parseCanonicalYaml(await Bun.file(path).text());
}

async function writeTextFile(path: string, value: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await withStoreWriteLock(path, () => atomicWriteText(path, value));
}

async function ensureRecordDirs(spaceId: string, collectionId?: string): Promise<void> {
  await ensureSpaceDirectories(spaceId);
  await mkdir(collectionId ? collectionDir(spaceId, collectionId) : recordsDir(spaceId), { recursive: true });
}

export function buildRecordCollectionSchema(input: {
  id: string;
  name?: string;
  description?: string;
  fields?: RecordCollectionSchema["fields"];
  wellKnownType?: string;
  createdBy?: string;
  metadata?: Record<string, unknown>;
  /** A field key to name records by; null clears it; undefined keeps it. */
  titleField?: string | null;
  existing?: RecordCollectionSchema;
}): RecordCollectionSchema {
  const now = new Date().toISOString();
  const fields = input.fields ?? input.existing?.fields ?? {};
  const titleField = input.titleField === undefined ? input.existing?.titleField : input.titleField ?? undefined;
  // The stored title field is dropped here so a cleared one stays cleared.
  const existing: Partial<RecordCollectionSchema> = { ...input.existing };
  delete existing.titleField;
  return {
    // Spread the existing schema first so keys (and versions) written by a newer
    // Worktable survive an edit from this one instead of being silently dropped.
    ...existing,
    ...(titleField ? { titleField } : {}),
    // Stamp the lowest version the fields actually require: collections using
    // only v1 types stay version 1 (readable on every Worktable ever shipped);
    // v2 types/metadata bump to 2. Never downgrade a newer server's stamp.
    version: Math.max(input.existing?.version ?? 1, requiresSchemaV2(fields) ? 2 : 1),
    kind: "worktable.recordSchema",
    id: input.id,
    name: input.name ?? input.existing?.name ?? input.id,
    description: input.description ?? input.existing?.description,
    wellKnownType: input.wellKnownType ?? input.existing?.wellKnownType,
    fields,
    createdAt: input.existing?.createdAt ?? now,
    updatedAt: now,
    createdBy: input.existing?.createdBy ?? input.createdBy ?? "user",
    updatedBy: input.existing ? input.createdBy ?? "user" : undefined,
    metadata: input.metadata ?? input.existing?.metadata ?? {},
  };
}

export function buildRecordFile(input: {
  id: string;
  collectionId: string;
  data: Record<string, unknown>;
  createdBy?: string;
  metadata?: Record<string, unknown>;
  existing?: RecordFile;
}): RecordFile {
  const now = new Date().toISOString();
  return {
    // Same tolerance rule as buildRecordCollectionSchema: preserve unknown keys
    // and the version stamped by a newer Worktable across read-modify-writes.
    ...(input.existing ?? {}),
    version: input.existing?.version ?? 1,
    kind: "worktable.record",
    id: input.id,
    collectionId: input.collectionId,
    createdAt: input.existing?.createdAt ?? now,
    updatedAt: now,
    createdBy: input.existing?.createdBy ?? input.createdBy ?? "user",
    updatedBy: input.existing ? input.createdBy ?? "user" : undefined,
    archive: input.existing?.archive ?? null,
    metadata: input.metadata ?? input.existing?.metadata ?? {},
    data: input.data,
  };
}

async function collectionIds(spaceId: string): Promise<string[]> {
  if (!isCanonicalId(spaceId)) return [];
  const dir = recordsDir(spaceId);
  if (!existsSync(dir)) return [];
  return (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && isCanonicalId(entry.name))
    .map((entry) => entry.name);
}

export async function listRecordCollections(spaceId: string): Promise<RecordCollectionSummary[]> {
  assertSpaceAccess(spaceId, "read");
  const summaries: RecordCollectionSummary[] = [];
  for (const collectionId of await collectionIds(spaceId)) {
    // The index counts rows without loading them; the file scan is the fallback.
    const count = (recordIndexEnabled() ? recordIndex.countCollection(spaceId, collectionId) : null) ??
      (await listRecords(spaceId, collectionId, { includeArchived: false })).length;
    const schema = await readRecordCollectionSchema(spaceId, collectionId);
    summaries.push({
      id: collectionId,
      name: schema.data?.name ?? collectionId,
      description: schema.data?.description,
      count,
      ...(schema.data ? { schema: schema.data } : {}),
    });
  }
  return summaries.sort((a, b) => a.name.localeCompare(b.name));
}

/** Collection display names by id, without counting or listing records. */
export async function listRecordCollectionNames(spaceId: string): Promise<Map<string, string>> {
  assertSpaceAccess(spaceId, "read");
  const names = new Map<string, string>();
  for (const collectionId of await collectionIds(spaceId)) {
    names.set(collectionId, (await readRecordCollectionSchema(spaceId, collectionId)).data?.name ?? collectionId);
  }
  return names;
}

export async function readRecordCollectionSchema(spaceId: string, collectionId: string): Promise<{ data: RecordCollectionSchema | null; error: string | null }> {
  assertSpaceAccess(spaceId, "read");
  if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
  if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
  const path = schemaPath(spaceId, collectionId);
  if (!existsSync(path)) return { data: null, error: null };
  try {
    return { data: RecordCollectionSchemaSchema.parse(await readYamlFile(path)), error: null };
  } catch (error) {
    return { data: null, error: `Failed to parse record schema: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Why new fields can't use these keys, naming each one. */
function reservedFieldKeysError(keys: string[]): string {
  const named = keys.map((key) => `"${key}"`).join(", ");
  return `${keys.length === 1 ? "Field key" : "Field keys"} ${named} ${keys.length === 1 ? "is a name" : "are names"} records use for themselves. Choose another key; the field's display name can still say ${keys.length === 1 ? "it" : "them"}.`;
}

export async function writeRecordCollectionSchema(
  spaceId: string,
  schema: RecordCollectionSchema,
  opts?: { ifAbsent?: boolean }
): Promise<{ data: RecordCollectionSchema | null; error: string | null; conflict?: boolean }> {
  assertSpaceAccess(spaceId, "edit");
  if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
  const parsed = RecordCollectionSchemaSchema.safeParse(schema);
  if (!parsed.success) return { data: null, error: parsed.error.message };
  for (const [name, spec] of Object.entries(parsed.data.fields)) {
    // Contradictory policy: deleting the target must clear the field, but the
    // field may not be empty. Rejecting at schema save keeps deletes decidable.
    if (normalizeRecordFieldType(spec.type) === "relation" && spec.onDelete === "setNull" && spec.required) {
      return { data: null, error: `Field ${name} cannot be required with onDelete: setNull — deleting its target must be able to clear it` };
    }
    if (spec.unique && !UNIQUE_FIELD_TYPES.has(normalizeRecordFieldType(spec.type))) {
      return { data: null, error: `Field ${name} can't be unique: only single text, number, date and select fields can be` };
    }
  }
  const titleField = parsed.data.titleField;
  if (titleField !== undefined) {
    const spec = parsed.data.fields[titleField];
    if (!spec) return { data: null, error: `titleField "${titleField}" is not a field of this collection` };
    if (!(TITLE_FIELD_TYPES as readonly string[]).includes(normalizeRecordFieldType(spec.type))) {
      return { data: null, error: `titleField "${titleField}" must be a text, URL, email, person or select field` };
    }
  }
  await ensureRecordDirs(spaceId, parsed.data.id);
  const path = schemaPath(spaceId, parsed.data.id);
  // The whole gate + write runs under the collection's SCHEMA GATE lock,
  // which record writes also take (writeRecordInner): a record created or
  // edited between the conforming-row scan and the schema write would
  // otherwise slip past the gate and land newly invalid.
  let conflict = false;
  let gateError: string | null = null;
  // What the write changed, for Activity: a new collection, or new fields.
  let noted: "collection.added" | "collection.changed" | null = null;
  await withStoreWriteLock(uniqueLockKey(spaceId, parsed.data.id), () => withStoreWriteLock(schemaGateKey(spaceId, parsed.data.id), async () => {
    // Strict-create (ifAbsent) conflicts come FIRST: a duplicate create must
    // 409 per its contract, not surface the gate's 400 about rows it was
    // never allowed to adopt. The check runs inside the gate lock, so two
    // racing creates cannot both pass and the answer cannot change before
    // the write below. A collection exists when its schema file does OR its
    // directory has any content — schemaless collections are real
    // collections and a strict create must not silently adopt them (the dir
    // itself is no signal: ensureRecordDirs above just created it).
    if (opts?.ifAbsent) {
      const entries = existsSync(path) ? ["schema.yaml"] : await readdir(dirname(path)).catch(() => []);
      if (entries.length > 0) {
        conflict = true;
        return;
      }
    }
    // Conforming-row gate (the storage decision's "schema evolution routes
    // through one gate"): a field change that would break EXISTING records
    // is rejected with per-record diagnostics, never applied silently.
    // Evaluated PER FIELD: only fields whose validation-relevant properties
    // changed are scanned, so (a) display-only edits (name, description,
    // unit, inverse, onDelete) skip the row scan entirely instead of holding
    // the gate lock over a full listRecords, and (b) a row's unrelated
    // pre-existing drift on some OTHER field cannot mask new breakage
    // (whole-schema validation returns only the first error). A null
    // previous schema counts as "everything conformed", so the FIRST schema
    // on a schemaless collection is gated too. Applies to every API caller
    // (REST + MCP) via this single writer; direct file edits still bypass
    // by design and surface as diagnostics.
    const previous = (await readRecordCollectionSchema(spaceId, parsed.data.id)).data;
    // A field can't take a name the record uses for itself. A collection
    // that already has one keeps it, so its data and edits go on working.
    const reserved = Object.keys(parsed.data.fields).filter((key) =>
      isReservedRecordFieldKey(key) && !(previous && Object.hasOwn(previous.fields, key)));
    if (reserved.length > 0) {
      gateError = reservedFieldKeysError(reserved);
      return;
    }
    const changedKeys = Object.keys(parsed.data.fields).filter((key) => {
      const next = validationProjection(parsed.data.fields[key]!);
      const prev = previous?.fields[key] ? validationProjection(previous.fields[key]!) : null;
      return JSON.stringify(next) !== JSON.stringify(prev) && !(prev && onlyLoosens(prev, next));
    });
    if (changedKeys.length > 0) {
      // File-truth scan, same rule as delete-policy resolution: listRecords
      // can serve the index, and a just-edited YAML file the watcher hasn't
      // ingested yet would evade the gate. Unreadable files are pre-existing
      // damage (already surfaced as diagnostics) and don't block the change.
      const rows: RecordFile[] = [];
      const dir = collectionDir(spaceId, parsed.data.id);
      if (existsSync(dir)) {
        for (const entry of await readdir(dir, { withFileTypes: true })) {
          if (!entry.isFile() || !entry.name.endsWith(".yaml") || entry.name === "schema.yaml") continue;
          const rowId = entry.name.replace(/\.yaml$/, "");
          if (!isCanonicalId(rowId)) continue;
          const { data: row } = await readRecord(spaceId, parsed.data.id, rowId);
          if (row) rows.push(row);
        }
      }
      const broken: { recordId: string; error: string }[] = [];
      for (const row of rows) {
        for (const key of changedKeys) {
          const newError = validateAgainstSchema(row.data, { ...parsed.data, fields: { [key]: parsed.data.fields[key]! } });
          if (!newError) continue;
          // Same single-field failure under the OLD spec = pre-existing
          // drift on THIS field; a brand-new field has no old constraint.
          const oldSpec = previous?.fields[key];
          const oldError = oldSpec ? validateAgainstSchema(row.data, { ...previous!, fields: { [key]: oldSpec } }) : null;
          if (oldError) continue;
          broken.push({ recordId: row.id, error: newError });
          break;
        }
      }
      if (broken.length > 0) {
        const preview = broken.slice(0, 5).map((entry) => `${entry.recordId}: ${entry.error}`).join("; ");
        gateError = `Schema change would break ${broken.length} existing record(s) — fix the records first or loosen the change. ${preview}${broken.length > 5 ? "; …" : ""}`;
        return;
      }
      // A field made unique must not already hold the same value twice.
      for (const key of changedKeys) {
        if (!parsed.data.fields[key]!.unique || previous?.fields[key]?.unique) continue;
        const holders = new Map<string, string[]>();
        for (const row of rows) {
          const value = row.data[key];
          if ((typeof value !== "string" && typeof value !== "number") || value === "") continue;
          const ids = holders.get(String(value)) ?? [];
          ids.push(row.id);
          holders.set(String(value), ids);
        }
        const shared = [...holders.entries()].filter(([, ids]) => ids.length > 1);
        if (shared.length > 0) {
          const preview = shared.slice(0, 3).map(([value, ids]) => `"${value.slice(0, 80)}" in ${ids.slice(0, 3).join(", ")}`).join("; ");
          gateError = `Field ${key} can't be unique yet: ${shared.length} value(s) are held by more than one record. Fix the duplicates first. ${preview}${shared.length > 3 ? "; …" : ""}`;
          return;
        }
      }
    }
    await withStoreWriteLock(path, async () => {
      await mkdir(dirname(path), { recursive: true });
      await atomicWriteText(path, stringifyCanonicalYaml(parsed.data));
    });
    if (!previous) noted = "collection.added";
    else if (!isDeepStrictEqual(previous.fields, parsed.data.fields) || previous.titleField !== parsed.data.titleField) noted = "collection.changed";
  }));
  if (gateError) {
    return { data: null, error: gateError };
  }
  if (conflict) {
    return { data: null, error: `Collection "${parsed.data.id}" already exists`, conflict: true };
  }
  if (noted) recordActivity({ spaceId, action: noted, target: { kind: "collection", collectionId: parsed.data.id } });
  notifyRecordChanged({ kind: "collection", spaceId, collectionId: parsed.data.id });
  return { data: parsed.data, error: null };
}

// ISO 8601 shapes; month and day may be unpadded. A date has no time; a
// date-time needs one (seconds, fraction and offset optional).
const ISO_DATE = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const ISO_DATETIME = /^(\d{4})-(\d{1,2})-(\d{1,2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):?(\d{2}))?$/;

function isCalendarDate(year: number, month: number, day: number): boolean {
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day;
}

function isIsoDate(value: string, type: "date" | "datetime"): boolean {
  if (type === "date") {
    const match = ISO_DATE.exec(value);
    return !!match && isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
  }
  const match = ISO_DATETIME.exec(value);
  if (!match) return false;
  const [hour, minute, second] = [Number(match[4]), Number(match[5]), Number(match[6] ?? 0)];
  const [offsetHour, offsetMinute] = [Number(match[7] ?? 0), Number(match[8] ?? 0)];
  return isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3])) &&
    hour <= 23 && minute <= 59 && second <= 60 && offsetHour <= 23 && offsetMinute <= 59;
}

/** The error for fields a schema doesn't declare, or null. A collection that
 *  declares no fields yet is schemaless in practice. */
export function undeclaredFieldsError(keys: Iterable<string>, schema: RecordCollectionSchema | null, collectionId: string): string | null {
  if (!schema || Object.keys(schema.fields).length === 0) return null;
  const undeclared = [...keys].filter((key) => !Object.hasOwn(schema.fields, key));
  if (undeclared.length === 0) return null;
  const one = undeclared.length === 1;
  return `${one ? "Field" : "Fields"} ${undeclared.map((key) => `"${key}"`).join(", ")} ${one ? "is" : "are"} not in the schema of collection "${collectionId}". Check the spelling, or add ${one ? "it" : "them"} with upsert_collection first. Declared fields: ${Object.keys(schema.fields).join(", ")}.`;
}

/** A Space-relative file path: no leading slash, no .., no query or fragment. */
function isRecordFilePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    !value.startsWith("/") &&
    !/[\0?#\\]/.test(value) &&
    value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
}

/** Check record data against the schema. `onlyKeys` limits the check to the
 *  fields a write changes, so an update to one field is not refused over an
 *  unrelated stored value that a later schema or a hand edit made invalid. */
function validateAgainstSchema(data: Record<string, unknown>, schema: RecordCollectionSchema | null, onlyKeys?: ReadonlySet<string>): string | null {
  if (!schema) return null;
  for (const [field, spec] of Object.entries(schema.fields)) {
    if (onlyKeys && !onlyKeys.has(field)) continue;
    const value = data[field];
    const type = normalizeRecordFieldType(spec.type);
    const emptyRequiredSelection = Array.isArray(value) && value.length === 0 && (
      type === "multi_select" || ((type === "relation" || type === "document" || type === "file") && spec.many)
    );
    if (spec.required && (value === undefined || value === null || value === "" || emptyRequiredSelection)) return `Missing required field: ${field}`;
    if (value === undefined || value === null) continue;
    // Read-lift: v1 spellings (enum, reference) validate with their original,
    // looser rules below; the normalized type drives everything else.
    if ((type === "string" || type === "text" || type === "person") && typeof value !== "string") return `Field ${field} must be a string`;
    if (type === "number" && typeof value !== "number") return `Field ${field} must be a number`;
    if (type === "boolean" && typeof value !== "boolean") return `Field ${field} must be a boolean`;
    if (type === "select") {
      if (typeof value !== "string") return spec.type === "enum" ? `Field ${field} must be an enum string` : `Field ${field} must be a select string`;
      if (spec.values && !spec.values.includes(value)) return `Field ${field} must be one of: ${spec.values.join(", ")}`;
    }
    if (type === "multi_select") {
      if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) return `Field ${field} must be an array of strings`;
      if (spec.values) {
        const invalid = (value as string[]).find((entry) => !spec.values!.includes(entry));
        if (invalid !== undefined) return `Field ${field} values must be one of: ${spec.values.join(", ")}`;
      }
    }
    if ((type === "date" || type === "datetime") && (typeof value !== "string" || !isIsoDate(value, type))) {
      return `Field ${field} must be an ISO 8601 ${type === "date" ? "date (YYYY-MM-DD)" : "date-time (YYYY-MM-DDTHH:MM:SSZ)"}`;
    }
    if (type === "url") {
      if (typeof value !== "string") return `Field ${field} must be a URL string`;
      try {
        new URL(value);
      } catch {
        return `Field ${field} must be a valid URL`;
      }
    }
    if (type === "email" && (typeof value !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) return `Field ${field} must be a valid email address`;
    if (type === "relation") {
      if (spec.type === "reference") {
        // v1 reference only ever required a string — keep that contract for
        // existing data; canonical-id enforcement applies to v2 relations only.
        if (typeof value !== "string") return `Field ${field} must be a record id string`;
      } else if (spec.many) {
        if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !isCanonicalId(entry))) return `Field ${field} must be an array of record ids`;
      } else if (typeof value !== "string" || !isCanonicalId(value)) {
        return `Field ${field} must be a record id`;
      }
    }
    if (type === "document") {
      const values = spec.many ? value : [value];
      if (!Array.isArray(values)) return `Field ${field} must be ${spec.many ? "an array of document paths" : "a document path"}`;
      for (const entry of values) {
        const parsed = parseDocumentReference(entry);
        if ("error" in parsed) return `Field ${field} ${parsed.error}`;
        if (parsed.path !== entry) return `Field ${field} must use canonical document path ${parsed.path}`;
      }
    }
    if (type === "file") {
      // A file in the Space, by its path with its extension, as the file's
      // page and every link name it.
      const values = spec.many ? value : [value];
      if (!Array.isArray(values)) return `Field ${field} must be ${spec.many ? "an array of file paths" : "a file path"}`;
      for (const entry of values) {
        if (!isRecordFilePath(entry)) {
          return `Field ${field} must be a file path in the Space, such as design/logo.png`;
        }
      }
    }
    if (type === "json") {
      // json is the structured escape hatch: accept any value, but make the type
      // intentional rather than a silent no-op by rejecting non-serializable input.
      try {
        JSON.stringify(value);
      } catch {
        return `Field ${field} must be JSON-serializable`;
      }
    }
  }
  return null;
}

/** Check record data against its collection schema without writing, the
 *  way a create (or, with onlyKeys, an update) would. Returns the error a
 *  write would return, or null. */
export async function checkRecordData(
  spaceId: string,
  collectionId: string,
  data: Record<string, unknown>,
  onlyKeys?: ReadonlySet<string>,
): Promise<string | null> {
  const { data: schema, error } = await readRecordCollectionSchema(spaceId, collectionId);
  if (error) return error;
  return checkRecordDataWithSchema(data, schema, onlyKeys);
}

/** checkRecordData against a schema in hand, such as one not yet written. */
export function checkRecordDataWithSchema(
  data: Record<string, unknown>,
  schema: RecordCollectionSchema | null,
  onlyKeys?: ReadonlySet<string>,
): string | null {
  const normalized = normalizeDocumentFields(data, schema, onlyKeys);
  if (normalized.error || !normalized.data) return normalized.error ?? "Invalid document field";
  return validateAgainstSchema(normalized.data, schema, onlyKeys);
}

function normalizeDocumentFields(data: Record<string, unknown>, schema: RecordCollectionSchema | null, onlyKeys?: ReadonlySet<string>): { data?: Record<string, unknown>; error?: string } {
  if (!schema) return { data };
  const normalized = { ...data };
  for (const [field, spec] of Object.entries(schema.fields)) {
    if (onlyKeys && !onlyKeys.has(field)) continue;
    if (normalizeRecordFieldType(spec.type) !== "document") continue;
    const value = normalized[field];
    if (value === undefined || value === null || value === "") continue;
    const entries = spec.many ? value : [value];
    if (!Array.isArray(entries)) return { error: `Field ${field} must be ${spec.many ? "an array of document paths" : "a document path"}` };
    const paths: string[] = [];
    for (const entry of entries) {
      const parsed = parseDocumentReference(entry);
      if ("error" in parsed) return { error: `Field ${field} ${parsed.error}` };
      paths.push(parsed.path);
    }
    normalized[field] = spec.many ? paths : paths[0];
  }
  return { data: normalized };
}

// Diagnostics for record files that exist on disk but can't be served (parse or
// schema failures). Refreshed on every collection scan so callers can surface
// "N files excluded" instead of results silently shrinking. Keyed per collection.
const scanDiagnostics = new Map<string, RecordDiagnostic[]>();
const loggedDiagnostics = new Set<string>();

function diagnosticsKey(spaceId: string, collectionId: string): string {
  return `${spaceId}/${collectionId}`;
}

function recordDiagnostic(diagnostics: RecordDiagnostic[], file: string, error: string, key: string): void {
  diagnostics.push({ file, error });
  const logKey = `${key}/${file}:${error}`;
  if (!loggedDiagnostics.has(logKey)) {
    loggedDiagnostics.add(logKey);
    console.warn(`[records] Excluding an unreadable record file in ${key}`);
  }
}

// Diagnostics are keyed by space/collection only, so tests that reuse ids across
// temp workspaces must clear them between cases (wired into test-setup.ts).
export function resetRecordDiagnosticsForTests(): void {
  scanDiagnostics.clear();
  loggedDiagnostics.clear();
}

// With the record index ready, returns the current diagnostics from it.
// Otherwise returns the diagnostics from the most recent scan of the
// collection, scanning now if this collection has not been listed yet this
// process.
export async function getRecordDiagnostics(spaceId: string, collectionId: string): Promise<RecordDiagnostic[]> {
  assertSpaceAccess(spaceId, "read");
  const key = diagnosticsKey(spaceId, collectionId);
  const indexed = isCanonicalId(spaceId) && isCanonicalId(collectionId) && recordIndexEnabled()
    ? recordIndex.listDiagnostics(spaceId, collectionId)
    : null;
  if (indexed) {
    const schemaResult = await readRecordCollectionSchema(spaceId, collectionId);
    return cacheIndexDiagnostics(key, indexed, schemaResult.error);
  }
  if (!scanDiagnostics.has(key)) await listRecords(spaceId, collectionId, { includeArchived: true });
  return scanDiagnostics.get(key) ?? [];
}

function cacheIndexDiagnostics(key: string, indexed: { file: string; error: string }[], schemaError: string | null): RecordDiagnostic[] {
  const diagnostics: RecordDiagnostic[] = [];
  for (const diagnostic of indexed) recordDiagnostic(diagnostics, diagnostic.file, diagnostic.error, key);
  if (schemaError) recordDiagnostic(diagnostics, "schema.yaml", schemaError, key);
  scanDiagnostics.set(key, diagnostics);
  return diagnostics;
}

/**
 * Find at most one record while inspecting no more than `maxFiles` record
 * files. This is for best-effort lookups where a full collection scan would be
 * disproportionate; canonical queries should continue to use listRecords.
 */
export async function findRecordBounded(
  spaceId: string,
  collectionId: string,
  predicate: (record: RecordFile) => boolean,
  options: { includeArchived?: boolean; maxFiles: number }
): Promise<RecordFile | null> {
  assertSpaceAccess(spaceId, "read");
  if (!isCanonicalId(spaceId) || !isCanonicalId(collectionId)) return null;
  if (!Number.isFinite(options.maxFiles)) return null;
  const maxFiles = Math.max(0, Math.floor(options.maxFiles));
  if (maxFiles === 0) return null;
  const dir = collectionDir(spaceId, collectionId);
  if (!existsSync(dir)) return null;

  const entries = await readdir(dir, { withFileTypes: true });
  let inspected = 0;
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith(".yaml") || entry.name === "schema.yaml") continue;
    if (inspected >= maxFiles) break;
    inspected += 1;
    const result = await readRecord(spaceId, collectionId, entry.name.replace(/\.yaml$/, ""));
    if (!result.data || (!options.includeArchived && result.data.archive)) continue;
    if (predicate(result.data)) return result.data;
  }
  return null;
}

export async function listRecords(spaceId: string, collectionId: string, query: RecordQuery = {}): Promise<RecordFile[]> {
  assertSpaceAccess(spaceId, "read");
  const safeQuery = parseRecordQuery(query);
  if (!isCanonicalId(spaceId) || !isCanonicalId(collectionId)) return [];
  const key = diagnosticsKey(spaceId, collectionId);
  const dir = collectionDir(spaceId, collectionId);
  if (!existsSync(dir)) {
    // A collection that no longer exists has no records and no diagnostics —
    // drop any cached diagnostics, and heal the index: deleting a whole
    // directory emits no per-file watcher events, so without this its rows
    // would keep serving ghost records until a full rebuild.
    scanDiagnostics.delete(key);
    if (recordIndex.isStarted()) recordIndex.dropCollection(spaceId, collectionId);
    return [];
  }
  const schemaResult = await readRecordCollectionSchema(spaceId, collectionId);
  const fields = schemaResult.data?.fields;
  const documentFilterKeys = Object.keys(safeQuery.where ?? {}).filter(
    (field) => fields?.[field] && normalizeRecordFieldType(fields[field].type) === "document",
  );
  const aliases = documentFilterKeys.length > 0 ? (await readDocAliases(spaceId)).aliases : null;
  const resolveDocumentPath = aliases
    ? (path: string) => resolveDocAliasIn(aliases, path) ?? path
    : undefined;

  // Read path: the record index serves collection reads once its initial build
  // completes (rows are byte-equivalent to parsing the files, and filterRecords
  // below is the same code either way). Files remain the write path and the
  // fallback — WORKTABLE_RECORDS_INDEX=0 forces the file scan.
  if (recordIndexEnabled() && recordIndex.isReady()) {
    const rows = recordIndex.listCollection(spaceId, collectionId, safeQuery.includeArchived ?? false);
    if (rows) {
      cacheIndexDiagnostics(key, recordIndex.listDiagnostics(spaceId, collectionId) ?? [], schemaResult.error);
      return filterRecords(rows, safeQuery, fields, resolveDocumentPath);
    }
  }
  const entries = await readdir(dir, { withFileTypes: true });
  const diagnostics: RecordDiagnostic[] = [];
  let records: RecordFile[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".yaml") || entry.name === "schema.yaml") continue;
    const recordId = entry.name.replace(/\.yaml$/, "");
    const result = await readRecord(spaceId, collectionId, recordId);
    if (!result.data) {
      recordDiagnostic(diagnostics, entry.name, result.error ?? "Unreadable record file", key);
      continue;
    }
    if (!safeQuery.includeArchived && result.data.archive) continue;
    records.push(result.data);
  }
  if (schemaResult.error) recordDiagnostic(diagnostics, "schema.yaml", schemaResult.error, key);
  scanDiagnostics.set(key, diagnostics);
  records = filterRecords(records, safeQuery, fields, resolveDocumentPath);
  return records;
}

/**
 * Rebind the machine-local projection after a prepared space directory is
 * atomically published under its durable id. Store writes may already have
 * projected the records under the private preparation id, while filesystem
 * watchers cannot reliably infer a directory rename. Reconciliation keeps the
 * projection disposable and makes the newly published collection queryable
 * before startup releases workspace-facing requests.
 */
export async function reconcilePublishedRecordCollection(
  preparedSpaceId: string,
  publishedSpaceId: string,
  collectionId: string,
): Promise<void> {
  if (!recordIndexEnabled() || !recordIndex.isStarted()) return;
  await recordIndex.reconcileCollection(preparedSpaceId, collectionId);
  await recordIndex.reconcileCollection(publishedSpaceId, collectionId);
}

/** Remove machine-local rows for a private preparation that was discarded. */
export async function reconcileDiscardedRecordCollection(
  preparedSpaceId: string,
  collectionId: string,
): Promise<void> {
  if (!recordIndexEnabled() || !recordIndex.isStarted()) return;
  await recordIndex.reconcileCollection(preparedSpaceId, collectionId);
}

/**
 * What a reader from outside the Space may see of its Records, such as a
 * visitor holding a share link. queryRecords runs the whole query on the
 * view's rows and schema, so nothing outside them can reach a result.
 */
export interface RecordReadView {
  readonly spaceId: string;
  /** Rows contributing to this reader's totals, before paging or aggregation. */
  readonly onQueryRows?: (collectionId: string, rows: readonly RecordFile[]) => void;
  /** The collection's fields as the reader sees them, or null when the
   *  reader can't read it. Hidden and missing collections look the same. */
  fields(collectionId: string): FieldTypeMap | null;
  /** The rows the reader may see, as fresh records. Throws when the reader
   *  can't read the collection. */
  rows(collectionId: string): Promise<RecordFile[]>;
  /** The query to run in place of the reader's, or a throw when it names
   *  something the reader can't see. Opens a sealed cursor. */
  admit(collectionId: string, query: RecordQuery): RecordQuery;
  /** Binds a next-page cursor to this reader and the admitted query. */
  sealCursor(collectionId: string, query: RecordQuery, cursor: string): string;
}

// A reader with a view runs only on the view's rows and fields: no archived
// rows, no projection warnings (they count files the view hides), and no
// document aliases (a view shows no document fields).
async function queryRecordsInView(
  collectionId: string,
  input: unknown,
  view: RecordReadView,
  options: { authorizeCollection?: (collectionId: string) => void | Promise<void>; groupEachValue?: boolean },
): Promise<RecordQueryResult> {
  await options.authorizeCollection?.(collectionId);
  try {
    const query = view.admit(collectionId, parseRecordQuery(input));
    const result = await runQueryV2(
      await view.rows(collectionId),
      query,
      view.fields(collectionId) ?? undefined,
      async (targetCollectionId) => {
        await options.authorizeCollection?.(targetCollectionId);
        const rows = await view.rows(targetCollectionId);
        view.onQueryRows?.(targetCollectionId, rows);
        return new Map(rows.map((record) => [record.id, record]));
      },
      async (targetCollectionId) => view.fields(targetCollectionId) ?? undefined,
      { groupEachValue: options.groupEachValue, onQueryRows: view.onQueryRows ? (rows) => view.onQueryRows!(collectionId, rows) : undefined },
    );
    if (result.nextCursor) result.nextCursor = view.sealCursor(collectionId, query, result.nextCursor);
    return result;
  } catch (error) {
    if (error instanceof RecordQueryShapeError) throw new RecordQueryError([error.message]);
    throw error;
  }
}

// The full query surface. Every query runs the one documented evaluator: a
// flat where-map is compiled into its predicate tree, so any query that
// stops at a limit returns a nextCursor. Cross-collection lookups resolve
// through listRecords, so they use the index or the file scan exactly like
// the primary collection.
export async function queryRecords(
  spaceId: string,
  collectionId: string,
  input: unknown,
  options: {
    authorizeCollection?: (collectionId: string) => void | Promise<void>;
    /** Group list fields (multi_select, many relations) by each value. */
    groupEachValue?: boolean;
    /** Limit the query to what a reader from outside the Space may see. */
    view?: RecordReadView;
    /** Give each record its revision, taken before `select` narrows it. */
    revisions?: boolean;
    /** Only records written after this moment (an ISO time). */
    updatedAfter?: string;
  } = {},
): Promise<RecordQueryResult> {
  assertSpaceAccess(spaceId, "read");
  if (options.view) {
    if (options.view.spaceId !== spaceId) throw new Error("A record view belongs to one Space");
    return queryRecordsInView(collectionId, input, options.view, options);
  }
  await options.authorizeCollection?.(collectionId);
  const query = parseRecordQuery(input);
  const withProjectionWarnings = async (result: RecordQueryResult, collectionIds: string[]): Promise<RecordQueryResult> => {
    const drifted: { collectionId: string; indexedFileCount: number; canonicalFileCount: number }[] = [];
    for (const targetCollectionId of new Set(collectionIds)) {
      await options.authorizeCollection?.(targetCollectionId);
      // Full health compares exact file hashes and belongs to the explicit
      // health/reconciliation path. Queries reuse its last result so paging,
      // filtering, and relation expansion stay independent of collection size.
      const projection = recordIndex.cachedCollectionHealth(spaceId, targetCollectionId);
      if (projection?.state === "drifted") drifted.push({ collectionId: targetCollectionId, ...projection });
    }
    if (drifted.length === 0) return result;
    return {
      ...result,
      warnings: [
        ...(result.warnings ?? []),
        ...drifted.map((projection) =>
          `Record projection for collection "${projection.collectionId}" is incomplete: ${projection.indexedFileCount} of ${projection.canonicalFileCount} canonical files are indexed. Results may be incomplete until reconciliation finishes.`),
      ],
    };
  };
  const schema = (await readRecordCollectionSchema(spaceId, collectionId)).data;
  const listed = await listRecords(spaceId, collectionId, { includeArchived: query.includeArchived ?? false });
  const after = options.updatedAfter === undefined ? null : Date.parse(options.updatedAfter);
  const rows = after === null || Number.isNaN(after) ? listed : listed.filter((record) => Date.parse(record.updatedAt) > after);
  try {
    // Document references compare through aliases. Load them only when this
    // collection has a document field, or the query reaches another
    // collection (a one-hop path may land on one there).
    const needsAliases =
      Object.values(schema?.fields ?? {}).some((field) => normalizeRecordFieldType(field.type) === "document") ||
      referencedCollections(query, schema?.fields).length > 0;
    const aliases = needsAliases ? (await readDocAliases(spaceId)).aliases : null;
    // The caller's includeArchived flag governs every row the query touches:
    // expand targets, relation-path lookups, and backlink sources follow the
    // same visibility rule as the primary collection.
    const result = await runQueryV2(
      rows,
      query,
      schema?.fields,
      async (targetCollectionId) => {
        await options.authorizeCollection?.(targetCollectionId);
        const targetRows = await listRecords(spaceId, targetCollectionId, { includeArchived: query.includeArchived ?? false });
        return new Map(targetRows.map((record) => [record.id, record]));
      },
      async (targetCollectionId) => {
        await options.authorizeCollection?.(targetCollectionId);
        return (await readRecordCollectionSchema(spaceId, targetCollectionId)).data?.fields;
      },
      {
        ...(aliases ? { resolveDocumentPath: (path: string) => resolveDocAliasIn(aliases, path) ?? path } : {}),
        groupEachValue: options.groupEachValue,
        revisions: options.revisions,
      },
    );
    return withProjectionWarnings(result, [collectionId, ...referencedCollections(query, schema?.fields)]);
  } catch (error) {
    if (error instanceof RecordQueryShapeError) throw new RecordQueryError([error.message]);
    throw error;
  }
}

// Collections a query reaches beyond its own — the widget bridge permission-
// gates each one before running the query.
export async function queryTargetCollections(spaceId: string, collectionId: string, input: unknown): Promise<string[]> {
  assertSpaceAccess(spaceId, "read");
  const query = parseRecordQuery(input);
  const schema = (await readRecordCollectionSchema(spaceId, collectionId)).data;
  try {
    return referencedCollections(query, schema?.fields);
  } catch (error) {
    if (error instanceof RecordQueryShapeError) throw new RecordQueryError([error.message]);
    throw error;
  }
}

type FieldTypeMap = RecordCollectionSchema["fields"];

function filterRecords(
  records: RecordFile[],
  query: RecordQuery,
  fields?: FieldTypeMap,
  resolveDocumentPath?: (path: string) => string,
): RecordFile[] {
  let next = records;
  if (query.where) {
    next = next.filter((record) => Object.entries(query.where ?? {}).every(([key, expected]) => {
      const rawValue = fieldValue(record, key, fields);
      const fieldType = fields?.[key]?.type;
      const documentField = fieldType && normalizeRecordFieldType(fieldType) === "document";
      const resolveValue = (value: unknown): unknown => {
        if (!documentField || !resolveDocumentPath) return value;
        if (typeof value === "string") return resolveDocumentPath(value);
        if (Array.isArray(value)) {
          return value.map((entry) => typeof entry === "string" ? resolveDocumentPath(entry) : entry);
        }
        return value;
      };
      const value = resolveValue(rawValue);
      if (expected && typeof expected === "object" && !Array.isArray(expected)) {
        const ops = expected as Record<string, unknown>;
        const opKeys = ["in", "contains", "gt", "gte", "lt", "lte"];
        if (opKeys.some((k) => k in ops)) {
          // Apply every recognized operator with AND semantics so a range like
          // { gte, lte } bounds both ends. (The old code returned on the first
          // operator and silently ignored the rest.) A malformed operand (e.g.
          // `in` without an array, `contains` without a string) excludes the
          // record rather than matching everything.
          if ("in" in ops && (!Array.isArray(ops.in) || !ops.in.map(resolveValue).includes(value))) return false;
          if ("contains" in ops && (typeof ops.contains !== "string" || !String(value ?? "").toLowerCase().includes(ops.contains.toLowerCase()))) return false;
          // Range comparisons require BOTH a present field value and a present
          // operand. A missing field (null/undefined) must not satisfy any bound:
          // toComparable maps it to "" which would sort below numeric bounds and
          // wrongly pass lt/lte, and a null operand would otherwise match-all.
          // This restores the prior Number()/NaN exclusion behavior.
          if ("gt" in ops && (isMissing(value) || isMissing(ops.gt) || !(compareForOrder(value, ops.gt, fieldType) > 0))) return false;
          if ("gte" in ops && (isMissing(value) || isMissing(ops.gte) || !(compareForOrder(value, ops.gte, fieldType) >= 0))) return false;
          if ("lt" in ops && (isMissing(value) || isMissing(ops.lt) || !(compareForOrder(value, ops.lt, fieldType) < 0))) return false;
          if ("lte" in ops && (isMissing(value) || isMissing(ops.lte) || !(compareForOrder(value, ops.lte, fieldType) <= 0))) return false;
          return true;
        }
      }
      return value === resolveValue(expected);
    }));
  }
  if (query.search) {
    const needle = query.search;
    next = next.filter((record) => recordMatchesSearch(record, needle));
  }
  if (typeof query.orderBy === "string") {
    const key = query.orderBy;
    const dir = query.order === "desc" ? -1 : 1;
    next = [...next].sort((a, b) => compareFieldValues(fieldValue(a, key, fields), fieldValue(b, key, fields), fields?.[key]) * dir || a.id.localeCompare(b.id));
  } else {
    next = [...next].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }
  if (typeof query.limit === "number") next = next.slice(0, Math.max(0, query.limit));
  return next;
}

export async function readRecord(spaceId: string, collectionId: string, recordId: string): Promise<{ data: RecordFile | null; error: string | null }> {
  assertSpaceAccess(spaceId, "read");
  if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
  if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
  if (!isCanonicalId(recordId)) return { data: null, error: invalidIdError("record", recordId) };
  const path = recordPath(spaceId, collectionId, recordId);
  if (!existsSync(path)) return { data: null, error: `Record not found: ${recordId}` };
  try {
    return { data: RecordFileSchema.parse(await readYamlFile(path)), error: null };
  } catch (error) {
    return { data: null, error: `Failed to parse record: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** A record's kept changes, newest first: who changed what, and what it replaced. */
export async function readRecordChanges(spaceId: string, collectionId: string, recordId: string): Promise<{ data: RecordChange[] | null; error: string | null }> {
  assertSpaceAccess(spaceId, "read");
  if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
  if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
  if (!isCanonicalId(recordId)) return { data: null, error: invalidIdError("record", recordId) };
  if (!existsSync(recordPath(spaceId, collectionId, recordId))) return { data: null, error: `Record not found: ${recordId}` };
  return { data: await readRecordHistory(spaceId, collectionId, recordId), error: null };
}

/**
 * A page of a record's kept changes, newest first, with agents under the
 * names they have now, as in Activity. `total` says how many are kept, and
 * `before` asks for the changes older than the one it names: a change that is
 * no longer kept has nothing older left, so it answers with none. A page also
 * stops, after its first change, at `maxBytes` of them; `next` names the last
 * change of a page that left older ones out. `fromStart` says the kept changes
 * reach back to the record being added: otherwise it changed before the
 * oldest one kept, earlier than changes were kept or than they are kept for.
 */
export async function readRecordChangesPage(
  spaceId: string,
  collectionId: string,
  recordId: string,
  page: { before?: string; limit: number; maxBytes?: number }
): Promise<{ data: { changes: RecordChange[]; total: number; next?: string; fromStart: boolean } | null; error: string | null }> {
  const { data, error } = await readRecordChanges(spaceId, collectionId, recordId);
  if (error || !data) return { data: null, error: error ?? "Record not found" };
  const from = page.before === undefined ? 0 : data.findIndex((change) => change.id === page.before) + 1 || data.length;
  const names = await agentNamesByPrincipal().catch(() => new Map<string, string>());
  const changes: RecordChange[] = [];
  let bytes = 0;
  for (const kept of data.slice(from, from + page.limit)) {
    const change = kept.by.kind === "agent" && names.has(kept.by.id) ? { ...kept, by: { ...kept.by, name: names.get(kept.by.id)! } } : kept;
    if (page.maxBytes !== undefined) {
      bytes += Buffer.byteLength(JSON.stringify(change));
      if (changes.length > 0 && bytes > page.maxBytes) break;
    }
    changes.push(change);
  }
  const more = from + changes.length < data.length;
  return { data: { changes, total: data.length, ...(more && changes.length > 0 ? { next: changes.at(-1)!.id } : {}), fromStart: data.at(-1)?.kind === "added" }, error: null };
}

// Validate + persist a record WITHOUT acquiring the per-path write lock. Callers
// that already hold a lock across a read-modify-write (updateRecord) use this to
// avoid deadlocking the non-reentrant lock; writeRecord wraps it with the lock.
async function writeRecordInner(
  spaceId: string,
  record: RecordFile,
  opts?: WriteValidationOptions
): Promise<RecordWriteResult> {
  const parsed = RecordFileSchema.safeParse(record);
  if (!parsed.success) return { data: null, error: parsed.error.message };
  return withStoreWriteLock(schemaGateKey(spaceId, parsed.data.collectionId), () => writeRecordValidated(spaceId, parsed.data, opts));
}

interface WriteValidationOptions {
  skipDataValidation?: boolean;
  /** Validate only these data keys (an update's patch). */
  onlyKeys?: ReadonlySet<string>;
  /** Refuse data keys the schema doesn't declare (MCP writes). Checked under
   *  the schema gate, so a concurrent schema change can't slip one past. */
  strictFields?: boolean;
  /** The stored record an update started from. A write that would leave its
   *  data and metadata as they are, once checked, writes nothing. */
  existing?: RecordFile;
}

interface RecordWriteResult {
  data: RecordFile | null;
  error: string | null;
  /** The write changed nothing, so nothing was written. */
  unchanged?: boolean;
  /** An update's changed fields by key, a metadata entry as `metadata.<key>`. */
  changed?: string[];
  /** Refused because the record changed since the caller read it. */
  stale?: true;
}

async function writeRecordValidated(
  spaceId: string,
  record: RecordFile,
  opts?: WriteValidationOptions
): Promise<RecordWriteResult> {
  const parsed = { data: record };
  // Lifecycle-only writes (archive/restore) leave `data` untouched, so they
  // skip schema validation: a record whose data drifted invalid via a file
  // edit or schema change must still be archivable to get it out of the way.
  if (!opts?.skipDataValidation) {
    const { data: schema, error: schemaError } = await readRecordCollectionSchema(spaceId, parsed.data.collectionId);
    if (schemaError) return { data: null, error: schemaError };
    if (opts?.strictFields) {
      const undeclared = undeclaredFieldsError(opts.onlyKeys ?? Object.keys(parsed.data.data), schema, parsed.data.collectionId);
      if (undeclared) return { data: null, error: undeclared };
    }
    const normalized = normalizeDocumentFields(parsed.data.data, schema, opts?.onlyKeys);
    if (normalized.error || !normalized.data) return { data: null, error: normalized.error ?? "Invalid document field" };
    parsed.data.data = normalized.data;
    const validationError = validateAgainstSchema(parsed.data.data, schema, opts?.onlyKeys);
    if (validationError) return { data: null, error: validationError };
    // Compared after the checks, so a refused value is still refused and a
    // value that only normalizes to the stored one counts as unchanged.
    if (opts?.existing && isDeepStrictEqual(parsed.data.data, opts.existing.data) && isDeepStrictEqual(parsed.data.metadata, opts.existing.metadata)) {
      return { data: opts.existing, error: null, unchanged: true };
    }
  }
  await ensureRecordDirs(spaceId, parsed.data.collectionId);
  const path = recordPath(spaceId, parsed.data.collectionId, parsed.data.id);
  await mkdir(dirname(path), { recursive: true });
  const text = stringifyCanonicalYaml(parsed.data);
  // A record's data needs room under the storage limit, less what it
  // replaces; archiving and restoring only mark it, so they always pass.
  const room = opts?.skipDataValidation
    ? null
    : await reserveStorage({
        adds: Buffer.byteLength(text),
        replaces: async () => (await stat(path).catch(() => null))?.size ?? 0,
      });
  try {
    await atomicWriteText(path, text);
  } finally {
    room?.release();
  }
  notifyRecordChanged({ kind: "write", spaceId, record: parsed.data });
  return { data: parsed.data, error: null };
}

function captureRecordSaved(before: RecordFile | null, after: RecordFile): void {
  if (!currentAnalyticsContext() || isAnalyticsMaintenance(undefined, after.updatedBy ?? after.createdBy)) return;
  const hasValues = (data: Record<string, unknown> | undefined) => data && Object.values(data).some((value) => value !== null && value !== undefined && value !== "");
  if (!isDeepStrictEqual(before?.data, after.data) && (hasValues(before?.data) || hasValues(after.data))) captureWorkSaved("record");
}

export async function writeRecord(spaceId: string, record: RecordFile, opts?: WriteValidationOptions): Promise<{ data: RecordFile | null; error: string | null }> {
  assertSpaceAccess(spaceId, "edit");
  if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
  return withStoreWriteLock(recordPath(spaceId, record.collectionId, record.id), () => writeRecordInner(spaceId, record, opts));
}

/** Create a record. An explicit id that already exists is never overwritten:
 *  the stored record comes back unchanged with `created: false`, so callers
 *  that derive ids from a natural key get add-or-skip for free. Changing an
 *  existing record goes through updateRecord. */
export async function createRecord(spaceId: string, collectionId: string, input: { id?: string; data: Record<string, unknown>; metadata?: Record<string, unknown>; createdBy?: string; strictFields?: boolean }): Promise<{ data: RecordFile | null; error: string | null; created?: boolean; matchedBy?: string }> {
  // One write is one call: its change and its Activity line share an id.
  return batchRecordActivity(async () => {
    assertSpaceAccess(spaceId, "edit");
    if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
    if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
    // A unique field works like the id: a value another record already holds
    // returns that record unchanged instead of adding a second one. An id that
    // already exists wins, so a retry gets the record it named.
    const result = await withUniqueLock(spaceId, collectionId, async (schema) => {
      if (input.id && isCanonicalId(input.id) && existsSync(recordPath(spaceId, collectionId, input.id))) {
        return createRecordInner(spaceId, collectionId, input);
      }
      const clash = await findUniqueClash(spaceId, collectionId, schema, input.data);
      if (clash) {
        const { data: existing, error } = await readRecord(spaceId, collectionId, clash.recordId);
        if (!existing) return { data: null, error: error ?? `Record ${clash.recordId} could not be read` };
        return { data: existing, error: null, created: false, matchedBy: clash.field };
      }
      return createRecordInner(spaceId, collectionId, input);
    });
    if (result.data && result.created) {
      noteRecordActivity(spaceId, collectionId, "records.added", result.data.id);
      captureRecordSaved(null, result.data);
      await noteRecordChange(spaceId, { kind: "added", before: null, after: result.data, call: currentRecordCall() });
    }
    return result;
  });
}

type RecordActivityAction = "records.added" | "records.updated" | "records.removed" | "records.archived" | "records.restored";

interface RecordActivityCount {
  spaceId: string;
  collectionId: string;
  action: RecordActivityAction;
  /** Changes put back, and whose they were. */
  reverted?: { of?: ActivityActor };
  count: number;
  /** The records it covers, up to the first 50. */
  records: string[];
}

interface RecordCall {
  /** One id for every record the call changes, kept with each change. */
  id: string;
  counts: Map<string, RecordActivityCount>;
}

const recordActivityBatch = new AsyncLocalStorage<RecordCall>();

/** The id of the call changing many records at once, when there is one. */
function currentRecordCall(): string | undefined {
  return recordActivityBatch.getStore()?.id;
}

/** Run a call that changes many records, noting it in Activity once per
 *  collection and kind of change with its count, not once per record. What
 *  was written before a failure is still noted. */
export async function batchRecordActivity<T>(work: () => Promise<T>): Promise<T> {
  if (recordActivityBatch.getStore()) return work();
  const counts = new Map<string, RecordActivityCount>();
  const call = { id: `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`, counts };
  try {
    return await recordActivityBatch.run(call, work);
  } finally {
    for (const { spaceId, collectionId, action, reverted, count, records } of counts.values()) {
      recordActivity({ spaceId, action, target: { kind: "collection", collectionId }, count, records, calls: [call.id], ...(reverted ? { reverted } : {}) });
    }
  }
}

/** Record changes are noted per collection; readers combine a day's changes. */
function noteRecordActivity(
  spaceId: string,
  collectionId: string,
  action: RecordActivityAction,
  recordId: string,
  extra: { reverted?: { of?: ActivityActor } } = {}
): void {
  const { reverted } = extra;
  const batch = recordActivityBatch.getStore()?.counts;
  if (batch) {
    // Changes put back read apart from others, one line for each actor whose they were.
    const key = `${spaceId}\0${collectionId}\0${action}\0${reverted ? `reverted:${reverted.of?.id ?? ""}` : ""}`;
    const noted = batch.get(key);
    if (noted) {
      noted.count += 1;
      if (noted.records.length < 50) noted.records.push(recordId);
    } else batch.set(key, { spaceId, collectionId, action, ...(reverted ? { reverted } : {}), count: 1, records: [recordId] });
    return;
  }
  recordActivity({
    spaceId,
    action,
    target: { kind: "collection", collectionId },
    count: 1,
    records: [recordId],
    ...(reverted ? { reverted } : {}),
  });
}

async function createRecordInner(spaceId: string, collectionId: string, input: { id?: string; data: Record<string, unknown>; metadata?: Record<string, unknown>; createdBy?: string; strictFields?: boolean }): Promise<{ data: RecordFile | null; error: string | null; created?: boolean }> {
  if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
  if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
  await ensureRecordDirs(spaceId, collectionId);
  if (input.id) {
    const id = input.id;
    if (!isCanonicalId(id)) return { data: null, error: invalidIdError("record", id) };
    // The existence check and the write share the per-record lock, so two
    // agents creating the same id cannot both see it missing: exactly one
    // creates it and the other gets the stored record back.
    return withStoreWriteLock(recordPath(spaceId, collectionId, id), async () => {
      if (existsSync(recordPath(spaceId, collectionId, id))) {
        const { data: existing, error } = await readRecord(spaceId, collectionId, id);
        if (!existing) return { data: null, error: error ?? `Record ${id} already exists and could not be read` };
        return { data: existing, error: null, created: false };
      }
      const record = buildRecordFile({ id, collectionId, data: input.data, metadata: input.metadata, createdBy: input.createdBy });
      const written = await writeRecordInner(spaceId, record, { strictFields: input.strictFields });
      return written.data ? { ...written, created: true } : written;
    });
  }
  // Derive a unique slug under a collection-scoped lock so two concurrent creates
  // can't scan the same directory and land on the same id. writeRecord then takes
  // the (different) per-record-path lock, so there is no deadlock.
  return withStoreWriteLock(`${collectionDir(spaceId, collectionId)}#create`, async () => {
    const existing = await listRecords(spaceId, collectionId, { includeArchived: true });
    const schema = (await readRecordCollectionSchema(spaceId, collectionId)).data;
    const baseId = recordIdFromTitle(recordTitleValue(input.data, schema)) || randomRecordId();
    const id = await deduplicateSlug(baseId, existing.map((record) => record.id));
    const record = buildRecordFile({ id, collectionId, data: input.data, metadata: input.metadata, createdBy: input.createdBy });
    const written = await writeRecord(spaceId, record, { strictFields: input.strictFields });
    return written.data ? { ...written, created: true } : written;
  });
}

/** The value that names a record: its collection's title field (the same
 *  rule the web uses for a record's title), or title or name without one. */
function recordTitleValue(data: Record<string, unknown>, schema: RecordCollectionSchema | null): string | null {
  const titleKey = recordTitleFieldKey(schema);
  const keys = titleKey ? [titleKey, "title", "name"] : ["title", "name"];
  for (const key of keys) {
    const value = data[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

/** A readable id from a record's title: its first words, cut at a word
 *  boundary near 40 characters so a long summary doesn't become a long id. */
function recordIdFromTitle(title: string | null): string {
  const slug = slugify(title ?? "");
  if (slug.length <= RECORD_ID_LENGTH) return slug;
  const cut = slug.lastIndexOf("-", RECORD_ID_LENGTH);
  return (cut >= RECORD_ID_LENGTH / 2 ? slug.slice(0, cut) : slug.slice(0, RECORD_ID_LENGTH)).replace(/-+$/, "");
}

const RECORD_ID_LENGTH = 40;

/** An update with `ifData` found the record changed since it was read. */
export const RECORD_CHANGED = "Record changed since it was read";

/** An update with `ifRevision` met a record changed in a way its history can't name. */
export const RECORD_CHANGED_UNSEEN =
  "Nothing was written: this Record changed since you read it. Read it again, then make your change.";

/** A value as a refusal quotes it: short, on one line. */
function quoted(value: unknown): string {
  if (value === undefined || value === null || value === "") return "empty";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const line = text.replace(/\s+/g, " ").trim();
  return JSON.stringify(line.length > 80 ? `${line.slice(0, 79)}…` : line);
}

/**
 * Why an update that read the record at `revision` is refused: the fields it
 * writes that someone changed since, each with who changed it, when, and to
 * what. Null when nothing it writes changed, so it may go ahead.
 */
async function staleWrite(
  spaceId: string,
  collectionId: string,
  recordId: string,
  revision: string,
  current: string,
  keys: { data: string[]; metadata: string[] }
): Promise<string | null> {
  const since = await changesSince(spaceId, collectionId, recordId, revision, current);
  if (since === null) return RECORD_CHANGED_UNSEEN;
  const names = await agentNamesByPrincipal().catch(() => new Map<string, string>());
  const lines: string[] = [];
  const said = new Set<string>();
  // Newest first, so each field is told by its latest change.
  for (const change of since) {
    const who =
      (change.by.kind === "agent" ? names.get(change.by.id) : undefined) ??
      change.by.name ??
      (change.by.kind === "person" ? "a person" : change.by.kind === "agent" ? "an agent" : "Worktable");
    const tell = (label: string, value: { before?: unknown; after?: unknown; beforeTooLarge?: boolean; afterTooLarge?: boolean }) => {
      if (said.has(label)) return;
      said.add(label);
      const before = value.beforeTooLarge ? "a value too large to quote" : quoted(value.before);
      const after = value.afterTooLarge ? "a value too large to quote" : quoted(value.after);
      lines.push(`${label} was changed by ${who} at ${change.at}, from ${before} to ${after}`);
    };
    for (const key of keys.data) if (change.fields?.[key]) tell(key, change.fields[key]);
    for (const key of keys.metadata) if (change.metadata?.[key]) tell(`metadata.${key}`, change.metadata[key]);
    // A change too large to keep field by field may have touched any of them.
    if (change.detailTooLarge && !said.has("*")) {
      said.add("*");
      lines.push(`${who} changed too many fields at ${change.at} to say which`);
    }
  }
  if (lines.length === 0) return null;
  return `Nothing was written. Since you read this Record, ${lines.join("; ")}. Read it again and decide whether your change still applies.`;
}

/** A short id for a record with nothing to name it by. */
function randomRecordId(): string {
  return `rec-${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
}

/** Merge a patch into a record. A patch that leaves the record as it is
 *  writes nothing: the stored record comes back with `unchanged`, its
 *  "updated by" and time as they were, and Activity says nothing. */
export async function updateRecord(spaceId: string, collectionId: string, recordId: string, patch: { data?: Record<string, unknown>; metadata?: Record<string, unknown>; updatedBy?: string; strictFields?: boolean; ifData?: Record<string, unknown>; ifRevision?: string }): Promise<RecordWriteResult> {
  // One write is one call: its change and its Activity line share an id.
  return batchRecordActivity(async () => {
    assertSpaceAccess(spaceId, "edit");
    const result = await updateRecordInner(spaceId, collectionId, recordId, patch);
    if (result.data && !result.unchanged) noteRecordActivity(spaceId, collectionId, "records.updated", recordId);
    return result;
  });
}

async function updateRecordInner(spaceId: string, collectionId: string, recordId: string, patch: { data?: Record<string, unknown>; metadata?: Record<string, unknown>; updatedBy?: string; strictFields?: boolean; ifData?: Record<string, unknown>; ifRevision?: string }): Promise<RecordWriteResult> {
  if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
  if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
  if (!isCanonicalId(recordId)) return { data: null, error: invalidIdError("record", recordId) };
  const touched = new Set(Object.keys(patch.data ?? {}));
  // Hold the per-record lock across the whole read-modify-write so concurrent
  // patches can't read the same "before" state and lost-update each other.
  return withUniqueLock(spaceId, collectionId, (schema) => withStoreWriteLock(recordPath(spaceId, collectionId, recordId), async () => {
    const { data: existing, error } = await readRecord(spaceId, collectionId, recordId);
    if (error || !existing) return { data: null, error: error ?? `Record not found: ${recordId}` };
    // `ifData`: apply only while these fields still hold what the caller read.
    if (patch.ifData && Object.entries(patch.ifData).some(([key, value]) => JSON.stringify(existing.data[key]) !== JSON.stringify(value))) {
      return { data: null, error: RECORD_CHANGED, stale: true };
    }
    // `ifRevision`: the record as the caller read it. A change since to a
    // field this update writes refuses it; a change to any other field
    // doesn't. Checked under the record's lock, against what is stored now.
    const current = patch.ifRevision === undefined ? undefined : recordRevision(existing);
    if (patch.ifRevision !== undefined && current !== patch.ifRevision) {
      const stale = await staleWrite(spaceId, collectionId, recordId, patch.ifRevision, current!, {
        data: Object.keys(patch.data ?? {}),
        metadata: Object.keys(patch.metadata ?? {}),
      });
      if (stale) return { data: null, error: stale, stale: true };
    }
    const clash = await findUniqueClash(spaceId, collectionId, schema, patch.data ?? {}, { excludeId: recordId, onlyKeys: touched });
    if (clash) return { data: null, error: `Field ${clash.field} must be unique: record ${clash.recordId} already has this value` };
    // Data and metadata both merge key by key: a patch names what changes,
    // and keys it leaves out keep their stored values.
    const metadata = patch.metadata ? { ...existing.metadata, ...patch.metadata } : existing.metadata;
    const record = buildRecordFile({ id: recordId, collectionId, data: { ...existing.data, ...(patch.data ?? {}) }, metadata, createdBy: patch.updatedBy, existing });
    const written = await writeRecordInner(spaceId, record, { onlyKeys: touched, strictFields: patch.strictFields, existing });
    if (written.data && !written.unchanged) {
      captureRecordSaved(existing, written.data);
      // Under the record's lock, so its changes are kept in the order made.
      await noteRecordChange(spaceId, { kind: "changed", before: existing, after: written.data, call: currentRecordCall() });
      const differs = (before: Record<string, unknown>, after: Record<string, unknown>) =>
        [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((key) => !isDeepStrictEqual(before[key], after[key]));
      return {
        ...written,
        changed: [
          ...differs(existing.data, written.data.data),
          ...differs(existing.metadata, written.data.metadata).map((key) => `metadata.${key}`),
        ],
      };
    }
    return written;
  }));
}

interface InboundRelation {
  fromCollection: string;
  fromRecord: string;
  field: string;
  onDelete: "restrict" | "setNull" | "none";
}

// Every relation field elsewhere in the space that points at this record,
// with its declared delete policy. Deliberately file-truth, never the index:
// a drifted index could both falsely block (stale edge) and falsely allow
// (missed edge) a delete, and restrict is a safety promise. Deletes are rare —
// correctness over speed. The scan is bounded to collections whose schemas
// declare a relation into this one.
async function findInboundRelations(spaceId: string, collectionId: string, recordId: string): Promise<{ relations: InboundRelation[]; unverifiable: string[] }> {
  const policyOf = (schema: RecordCollectionSchema | null, field: string): InboundRelation["onDelete"] => {
    const declared = schema?.fields[field]?.onDelete;
    return declared === "restrict" || declared === "setNull" ? declared : "none";
  };

  const out: InboundRelation[] = [];
  // Files we could not read where a restrict policy might be at stake. The
  // delete fails closed on these: an unreadable schema could declare restrict
  // relations we cannot see, and an unreadable record in a restrict-declaring
  // collection could hold the blocking reference. Collections whose relations
  // into the target are only setNull/none don't fail closed — a skipped file
  // there just leaves a dangling id, which integrity warnings surface.
  const unverifiable: string[] = [];
  const spaceRecordsDir = recordsDir(spaceId);
  if (!existsSync(spaceRecordsDir)) return { relations: out, unverifiable };
  for (const collEntry of await readdir(spaceRecordsDir, { withFileTypes: true })) {
    if (!collEntry.isDirectory() || !isCanonicalId(collEntry.name)) continue;
    const fromCollection = collEntry.name;
    const schemaResult = await readRecordCollectionSchema(spaceId, fromCollection);
    if (schemaResult.error) {
      unverifiable.push(`${fromCollection}/schema.yaml`);
      continue;
    }
    const schema = schemaResult.data;
    if (!schema) continue;
    const relationFields = Object.entries(schema.fields)
      .filter(([, spec]) => normalizeRecordFieldType(spec.type) === "relation" && spec.references === collectionId)
      .map(([field]) => field);
    if (relationFields.length === 0) continue;
    const restrictAtStake = relationFields.some((field) => policyOf(schema, field) === "restrict");
    // readRecord is always file-backed — going through listRecords here would
    // serve index rows, defeating the file-truth guarantee.
    for (const fileEntry of await readdir(collectionDir(spaceId, fromCollection), { withFileTypes: true })) {
      if (!fileEntry.isFile() || !fileEntry.name.endsWith(".yaml") || fileEntry.name === "schema.yaml") continue;
      const fromRecord = fileEntry.name.replace(/\.yaml$/, "");
      if (!isCanonicalId(fromRecord)) continue;
      const { data: record, error } = await readRecord(spaceId, fromCollection, fromRecord);
      if (!record) {
        // A file listed but gone by read time is a concurrent delete, not an
        // unreadable file; only parse failures make the policy unknowable.
        if (restrictAtStake && error && !error.startsWith("Record not found")) unverifiable.push(`${fromCollection}/${fromRecord}.yaml`);
        continue;
      }
      for (const field of relationFields) {
        const value = record.data[field];
        const hit = Array.isArray(value) ? value.includes(recordId) : value === recordId;
        if (hit) out.push({ fromCollection, fromRecord: record.id, field, onDelete: policyOf(schema, field) });
      }
    }
  }
  return { relations: out, unverifiable };
}

// Dangling relation targets in this collection — records whose relation fields
// point at ids that no longer exist. Index-backed. `complete: false` means the
// warnings are UNKNOWN (index off or still building), not absent — callers
// must not read an empty list as a healthy collection in that state.
export async function listIntegrityWarnings(spaceId: string, collectionId: string): Promise<{ warnings: { recordId: string; field: string; target: string }[]; complete: boolean }> {
  assertSpaceAccess(spaceId, "read");
  if (!isCanonicalId(spaceId) || !isCanonicalId(collectionId)) return { warnings: [], complete: true };
  const dangling = recordIndexEnabled() ? recordIndex.listDanglingRefs(spaceId, collectionId) : null;
  if (!dangling) return { warnings: [], complete: false };
  return { warnings: dangling.map((ref) => ({ recordId: ref.fromRecord, field: ref.field, target: `${ref.toCollection}/${ref.toRecord}` })), complete: true };
}

/** Archive (or restore, with `archive: null`) a record. Same lock discipline
 *  as updateRecord: the read-modify-write holds the per-record lock so a
 *  concurrent data patch cannot lose the archive flip or vice versa. */
export async function setRecordArchive(
  spaceId: string,
  collectionId: string,
  recordId: string,
  archive: { archivedBy?: string; reason?: string } | null,
  restoredBy = "user"
): Promise<{ data: RecordFile | null; error: string | null }> {
  // One write is one call: its change and its Activity line share an id.
  return batchRecordActivity(async () => {
    assertSpaceAccess(spaceId, "edit");
    if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
    if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
    if (!isCanonicalId(recordId)) return { data: null, error: invalidIdError("record", recordId) };
    return withStoreWriteLock(recordPath(spaceId, collectionId, recordId), async () => {
      const { data: existing, error } = await readRecord(spaceId, collectionId, recordId);
      if (error || !existing) return { data: null, error: error ?? `Record not found: ${recordId}` };
      // Archiving an archived record, or restoring a live one, changes nothing.
      // Checked under the lock and never written, so of two calls at once the
      // second leaves who archived it, when and why as the first set them.
      if (Boolean(existing.archive) === Boolean(archive)) return { data: existing, error: null };
      return writeArchive(spaceId, collectionId, recordId, existing, archive, restoredBy);
    });
  });
}

/** Archive or restore `existing`, read under its record lock, and keep the change. */
async function writeArchive(
  spaceId: string,
  collectionId: string,
  recordId: string,
  existing: RecordFile,
  archive: { archivedBy?: string; reason?: string } | null,
  restoredBy: string,
  options: { undoes?: string; activity?: boolean } = {}
): Promise<{ data: RecordFile | null; error: string | null }> {
  const record: RecordFile = {
    ...existing,
    // Restamp identity from the ADDRESSED path: this lifecycle write is
    // meant to work on drifted files, and a stale embedded id/collectionId
    // (manual move or edit) would otherwise steer writeRecordInner to write
    // a different path than the one being archived.
    id: recordId,
    collectionId,
    updatedAt: new Date().toISOString(),
    updatedBy: archive ? archive.archivedBy ?? "user" : restoredBy,
    archive: archive
      ? {
          archivedAt: new Date().toISOString(),
          archivedBy: archive.archivedBy ?? "user",
          ...(archive.reason ? { reason: archive.reason } : {}),
        }
      : null,
  };
  const written = await writeRecordInner(spaceId, record, { skipDataValidation: true });
  if (written.data) {
    if (options.activity !== false) noteRecordActivity(spaceId, collectionId, archive ? "records.archived" : "records.restored", recordId);
    await noteRecordChange(spaceId, {
      kind: archive ? "archived" : "restored",
      before: existing,
      after: written.data,
      call: currentRecordCall(),
      ...(archive?.reason ? { reason: archive.reason } : {}),
      ...(options.undoes ? { undoes: options.undoes } : {}),
    });
  }
  return written;
}

/** Who made a kept change, as a refusal to `asker` names them. */
async function changeMaker(change: RecordChange, asker?: string): Promise<string> {
  if (asker !== undefined && actorFromAttribution(asker).id === change.by.id) return "You";
  const names = await agentNamesByPrincipal().catch(() => new Map<string, string>());
  return (
    (change.by.kind === "agent" ? names.get(change.by.id) : undefined) ??
    change.by.name ??
    (change.by.kind === "person" ? "a person" : change.by.kind === "agent" ? "an agent" : "Worktable")
  );
}

/** What reverting one record's changes does, or why it leaves the record as it is. */
export interface RecordRevert {
  id: string;
  /** The record as it is now, or as the revert left it. */
  record: RecordFile | null;
  /** What goes back, as changes from the record as it is now. */
  changes: RecordChange[];
  /** The kept changes it puts back, by id, so a confirm reverts exactly these. */
  undoes?: string[];
  /** Written: the record is back the way it was. */
  reverted?: boolean;
  /** Why the record is left as it is. */
  left?: string;
}

/**
 * Put a record back the way it was before some of its kept changes, as one
 * change by `by`. Every value they set goes back to what it held before the
 * earliest of them, or none does: part of it put back makes a record that
 * never was. Left as it is when anything else changed those values since
 * (even back to the same value, or on disk), when a value was too large to
 * keep, or when the values no longer fit the collection. An added record
 * can't be reverted yet: deleting it would not keep it anywhere.
 */
async function revertRecordInner(
  spaceId: string,
  collectionId: string,
  recordId: string,
  ids: ReadonlySet<string>,
  by: string,
  dryRun: boolean
): Promise<RecordRevert> {
  // Checked and written under the record's lock, where no other write can
  // come between the check and the revert.
  return withUniqueLock(spaceId, collectionId, (schema) => withStoreWriteLock(recordPath(spaceId, collectionId, recordId), async () => {
    const { data: existing, error } = await readRecord(spaceId, collectionId, recordId);
    const leave = (reason: string): RecordRevert => ({ id: recordId, record: existing ?? null, changes: [], left: reason });
    if (!existing) return leave(error ?? "It is no longer there.");
    // Newest first.
    const history = await readRecordHistory(spaceId, collectionId, recordId);
    const picked = history.flatMap((change, at) => (ids.has(change.id) ? [{ change, at }] : []));
    if (picked.length < ids.size) return leave("That change is no longer kept.");
    if (picked.some(({ change }) => change.kind === "added")) return leave("Adding a record can't be undone yet.");
    if (picked.some(({ change }) => change.detailTooLarge)) return leave("Too many fields changed to undo.");
    // Read by the person who asked, beside the history that says when.
    const changedSince = async (since: RecordChange[], touched: (change: RecordChange) => boolean, what: string, done = "changed") => {
      const last = since.find((change) => touched(change) || change.detailTooLarge);
      return `${last ? await changeMaker(last, by) : "Someone"} ${done} ${what} since, so this change can't be undone.`;
    };
    /** Changes made since `at` that are not being reverted. */
    const others = (at: number) => history.slice(0, at).filter((change) => !ids.has(change.id));
    // The newest change not being reverted that touched each value, or kept
    // no detail of what it touched, indexed once.
    const newestOther: Record<"fields" | "metadata", Map<string, number>> = { fields: new Map(), metadata: new Map() };
    let newestUnknown = Infinity;
    history.forEach((change, at) => {
      if (ids.has(change.id)) return;
      if (change.detailTooLarge) newestUnknown = Math.min(newestUnknown, at);
      for (const touches of ["fields", "metadata"] as const) {
        for (const key of Object.keys(change[touches] ?? {})) {
          if (!newestOther[touches].has(key)) newestOther[touches].set(key, at);
        }
      }
    });
    const data = { ...existing.data };
    const metadata = { ...existing.metadata };
    const back: Record<"fields" | "metadata", Record<string, RecordValueChange>> = { fields: {}, metadata: {} };
    for (const touches of ["fields", "metadata"] as const) {
      const target = touches === "fields" ? data : metadata;
      const name = (key: string) => (touches === "fields" ? schema?.fields[key]?.name ?? key : key);
      for (const key of new Set(picked.flatMap(({ change }) => Object.keys(change[touches] ?? {})))) {
        const setting = picked.filter(({ change }) => change[touches]?.[key]);
        const newest = setting[0]!;
        const oldest = setting.at(-1)!;
        if (setting.some(({ change }) => change[touches]![key]!.beforeTooLarge || change[touches]![key]!.afterTooLarge)) {
          return leave(`${name(key)} was too large to keep, so this change can't be undone.`);
        }
        const touchedSince = (change: RecordChange) => Boolean(change[touches]?.[key]);
        const changedLater = (newestOther[touches].get(key) ?? Infinity) < oldest.at || newestUnknown < oldest.at;
        const left = newest.change[touches]![key]!;
        const holds = Object.hasOwn(target, key);
        // Each picked change found what the one before it left: a change
        // between them that kept nothing, such as on disk, breaks the chain.
        const unbroken = setting.every(({ change }, index) => {
          const older = setting[index + 1];
          if (!older) return true;
          const found = change[touches]![key]!;
          const was = older.change[touches]![key]!;
          return (
            Object.hasOwn(found, "before") === Object.hasOwn(was, "after") &&
            (!Object.hasOwn(found, "before") || isDeepStrictEqual(found.before, was.after))
          );
        });
        if (
          !unbroken ||
          changedLater ||
          holds !== Object.hasOwn(left, "after") ||
          (holds && !isDeepStrictEqual(target[key], left.after))
        ) {
          return leave(await changedSince(others(oldest.at), touchedSince, name(key)));
        }
        const was = oldest.change[touches]![key]!;
        // Back to what it holds now: nothing to put back.
        if (Object.hasOwn(was, "before") === holds && (!holds || isDeepStrictEqual(was.before, target[key]))) continue;
        back[touches][key] = {
          ...(holds ? { before: target[key] } : {}),
          ...(Object.hasOwn(was, "before") ? { after: was.before } : {}),
        };
        if (Object.hasOwn(was, "before")) target[key] = was.before;
        else delete target[key];
      }
    }
    // Archived or restored: back to how it was before the earliest of them.
    const flipped = (change: RecordChange) => change.kind === "archived" || change.kind === "restored";
    const flips = picked.filter(({ change }) => flipped(change));
    let archive: boolean | undefined;
    if (flips.length > 0) {
      const since = others(flips.at(-1)!.at);
      const archived = flips[0]!.change.kind === "archived";
      // Archived and restored take turns; two alike in a row had one between them that kept nothing.
      const alternating = flips.every(({ change }, index) => index === 0 || change.kind !== flips[index - 1]!.change.kind);
      if (!alternating || since.some(flipped) || Boolean(existing.archive) !== archived) {
        return leave(await changedSince(since, flipped, "it", archived ? "restored" : "archived"));
      }
      // Before a restore, it was archived.
      const was = flips.at(-1)!.change.kind === "restored";
      if (was !== archived) archive = was;
    }
    const fieldsBack = Object.keys(back.fields).length + Object.keys(back.metadata).length > 0;
    const at = new Date().toISOString();
    const self = { kind: "person" as const, id: by };
    const changes: RecordChange[] = [
      ...(fieldsBack
        ? [{
            id: `${recordId}:values`,
            at,
            by: self,
            kind: "changed" as const,
            ...(Object.keys(back.fields).length > 0 ? { fields: back.fields } : {}),
            ...(Object.keys(back.metadata).length > 0 ? { metadata: back.metadata } : {}),
          }]
        : []),
      ...(archive === undefined ? [] : [{ id: `${recordId}:archive`, at, by: self, kind: archive ? ("archived" as const) : ("restored" as const) }]),
    ];
    if (changes.length === 0) return { id: recordId, record: existing, changes };
    const touched = new Set(Object.keys(back.fields));
    if (fieldsBack) {
      const clash = await findUniqueClash(spaceId, collectionId, schema, data, { excludeId: recordId, onlyKeys: touched });
      if (clash) return leave(`Record ${clash.recordId} already has this ${schema?.fields[clash.field]?.name ?? clash.field}, which must be unique.`);
    }
    if (fieldsBack) {
      // The checks a write makes, so what is offered is what will go back.
      const normalized = normalizeDocumentFields(data, schema, touched);
      const invalid = normalized.error ?? (normalized.data ? validateAgainstSchema(normalized.data, schema, touched) : "Invalid document field");
      if (invalid) return leave(`It no longer fits the collection: ${invalid}`);
    }
    const undoes = picked.map(({ change }) => change.id);
    if (dryRun) return { id: recordId, record: existing, changes, undoes };
    // Whose changes they were, when one actor made them all.
    const makers = new Set(picked.map(({ change }) => change.by.id));
    const of = makers.size === 1 ? picked[0]!.change.by : undefined;
    let current = existing;
    if (fieldsBack) {
      const record = buildRecordFile({ id: recordId, collectionId, data, metadata, createdBy: by, existing });
      // A record that can't fit under the storage limit is left; the rest still go.
      const written = await writeRecordInner(spaceId, record, { onlyKeys: touched, existing }).catch((error: unknown) => {
        if (error instanceof StorageLimitError) return { data: null, error: "There isn't room to put it back." };
        throw error;
      });
      if (!written.data) return leave(written.error ?? "It couldn't be saved.");
      if (!written.unchanged) {
        captureRecordSaved(existing, written.data);
        await noteRecordChange(spaceId, { kind: "changed", before: existing, after: written.data, call: currentRecordCall(), undoes: undoes[0] });
      }
      current = written.data;
    }
    // Noted once something is written; the archive mark after it takes no
    // room and checks nothing, so only a failing disk can stop it.
    noteRecordActivity(spaceId, collectionId, "records.updated", recordId, { reverted: of ? { of } : {} });
    if (archive !== undefined) {
      const written = await writeArchive(spaceId, collectionId, recordId, current, archive ? { archivedBy: by } : null, by, { undoes: undoes[0], activity: false });
      if (!written.data) return leave(written.error ?? "It couldn't be saved.");
      current = written.data;
    }
    return { id: recordId, record: current, changes, undoes, reverted: true };
  }));
}

/** Most records one revert takes. */
export const RECORD_REVERT_LIMIT = 50;

/**
 * Revert some of each record's kept changes, named by id or by the calls
 * that made them, as one call by a person. Each record goes back whole or
 * is left as it is with the reason; the rest still go. `dryRun` says what
 * would happen and writes nothing.
 */
export async function revertRecordChanges(
  spaceId: string,
  collectionId: string,
  items: readonly { recordId: string; changes?: readonly string[]; calls?: readonly string[] }[],
  by: string,
  dryRun = false
): Promise<{ data: RecordRevert[] | null; error: string | null }> {
  return batchRecordActivity(async () => {
    assertSpaceAccess(spaceId, "edit");
    if (!isCanonicalId(spaceId)) return { data: null, error: invalidIdError("space", spaceId) };
    if (!isCanonicalId(collectionId)) return { data: null, error: invalidIdError("collection", collectionId) };
    // Every id is checked before anything is written.
    const bad = items.find((item) => !isCanonicalId(item.recordId));
    if (bad) return { data: null, error: invalidIdError("record", bad.recordId) };
    const out: RecordRevert[] = [];
    for (const item of items.slice(0, RECORD_REVERT_LIMIT)) {
      const calls = new Set(item.calls ?? []);
      const ids = new Set(
        item.changes ??
          (await readRecordHistory(spaceId, collectionId, item.recordId))
            .filter((change) => change.call !== undefined && calls.has(change.call))
            .map((change) => change.id)
      );
      out.push(
        ids.size === 0
          ? { id: item.recordId, record: null, changes: [], left: "That change is no longer kept." }
          : await revertRecordInner(spaceId, collectionId, item.recordId, ids, by, dryRun)
      );
    }
    return { data: out, error: null };
  });
}

/** Put a record back the way it was before one of its kept changes. */
export async function undoRecordChange(
  spaceId: string,
  collectionId: string,
  recordId: string,
  changeId: string,
  by: string
): Promise<RecordWriteResult> {
  const { data, error } = await revertRecordChanges(spaceId, collectionId, [{ recordId, changes: [changeId] }], by);
  const result = data?.[0];
  if (error || !result) return { data: null, error: error ?? "That change is no longer kept." };
  if (result.left || !result.record) return { data: null, error: result.left ?? "That change is no longer kept." };
  return { data: result.record, error: null, ...(result.reverted ? {} : { unchanged: true }) };
}

export async function deleteRecord(spaceId: string, collectionId: string, recordId: string): Promise<{ error: string | null }> {
  // One write is one call: its change and its Activity line share an id.
  return batchRecordActivity(async () => {
    assertSpaceAccess(spaceId, "edit");
    const existed =
      isCanonicalId(spaceId) &&
      isCanonicalId(collectionId) &&
      isCanonicalId(recordId) &&
      existsSync(recordPath(spaceId, collectionId, recordId));
    const result = await deleteRecordInner(spaceId, collectionId, recordId);
    if (existed && !result.error) noteRecordActivity(spaceId, collectionId, "records.removed", recordId);
    return result;
  });
}

async function deleteRecordInner(spaceId: string, collectionId: string, recordId: string): Promise<{ error: string | null }> {
  if (!isCanonicalId(spaceId) || !isCanonicalId(collectionId) || !isCanonicalId(recordId)) return { error: null };
  // Idempotent: deleting a record that does not exist succeeds without policy
  // checks (a retry must not 409 on dangling references to the gone record).
  // Still notify, so a drifted index row for the missing file gets cleaned.
  if (!existsSync(recordPath(spaceId, collectionId, recordId))) {
    notifyRecordChanged({ kind: "delete", spaceId, collectionId, recordId });
    return { error: null };
  }
  // Enforce the schema-declared delete policies of every relation pointing at
  // this record before touching the file. Direct file deletions bypass this
  // (files are canonical); those surface later as integrity warnings instead.
  // Known boundary (by design): policy resolution and the file removal are
  // not one atomic step — a reference created in the window between them
  // becomes a dangling id surfaced by integrity warnings, exactly like a
  // direct file edit that bypasses the API. Closing the window would require
  // cross-file transactions, which the file-canonical architecture explicitly
  // does not promise.
  const { relations: inbound, unverifiable } = await findInboundRelations(spaceId, collectionId, recordId);
  if (unverifiable.length > 0) {
    return { error: `Cannot verify delete policies for ${recordId}: unreadable file(s) may hold restricting references (${unverifiable.slice(0, 5).join(", ")}). Fix or remove them first.` };
  }
  const blockers = inbound.filter((ref) => ref.onDelete === "restrict");
  if (blockers.length > 0) {
    const list = blockers.slice(0, 5).map((ref) => `${ref.fromCollection}/${ref.fromRecord}.${ref.field}`).join(", ");
    return { error: `Cannot delete ${recordId}: referenced by ${blockers.length} record(s) with onDelete: restrict (${list})` };
  }
  // Compute every setNull clear first and validate it against the referrer's
  // schema BEFORE applying any, so a doomed clear aborts the whole delete
  // instead of leaving the policy half-applied. Only fields that actually
  // still point at this record are touched — an edge the index remembers but
  // the file no longer confirms (drift) must not wipe a retargeted field.
  const clears: { ref: InboundRelation; next: unknown }[] = [];
  for (const ref of inbound.filter((entry) => entry.onDelete === "setNull")) {
    const { data: referrer } = await readRecord(spaceId, ref.fromCollection, ref.fromRecord);
    if (!referrer) continue;
    const value = referrer.data[ref.field];
    let next: unknown;
    if (Array.isArray(value)) {
      if (!value.includes(recordId)) continue;
      next = value.filter((entry) => entry !== recordId);
    } else if (value === recordId) {
      next = null;
    } else {
      continue;
    }
    const referrerSchema = (await readRecordCollectionSchema(spaceId, ref.fromCollection)).data;
    const validationError = validateAgainstSchema({ ...referrer.data, [ref.field]: next }, referrerSchema);
    if (validationError) {
      return { error: `Cannot delete ${recordId}: clearing ${ref.fromCollection}/${ref.fromRecord}.${ref.field} would fail validation (${validationError})` };
    }
    clears.push({ ref, next });
  }
  for (const { ref, next } of clears) {
    const result = await updateRecord(spaceId, ref.fromCollection, ref.fromRecord, { data: { [ref.field]: next }, updatedBy: "system:on-delete" });
    if (result.error) return { error: `Failed to clear reference ${ref.fromCollection}/${ref.fromRecord}.${ref.field}: ${result.error}` };
  }
  // Same per-path lock as writes and index ingests, so a delete can't
  // interleave with an in-flight ingest's read-then-upsert and resurrect
  // the row from a pre-delete file snapshot.
  await withStoreWriteLock(recordPath(spaceId, collectionId, recordId), async () => {
    await rm(recordPath(spaceId, collectionId, recordId), { force: true });
    notifyRecordChanged({ kind: "delete", spaceId, collectionId, recordId });
    // A deleted record is gone at once, and its history with it.
    await forgetRecordHistory(spaceId, collectionId, recordId);
  });
  return { error: null };
}

export async function readWidgetState(spaceId: string, widgetId: string): Promise<Record<string, unknown>> {
  assertSpaceAccess(spaceId, "read");
  if (!isCanonicalId(spaceId)) return {};
  const {
    isHtmlDocumentPath,
    readHtmlDocumentRuntimeStateV2,
    usesHtmlDocumentStorageV2,
  } = await import("./html-document-storage-v2.ts");
  const storageV2 = await usesHtmlDocumentStorageV2();
  if (storageV2) {
    if (!isHtmlDocumentPath(widgetId)) return {};
    return readHtmlDocumentRuntimeStateV2({ spaceId, path: widgetId });
  }
  if (!WidgetIdSchema.safeParse(widgetId).success) return {};
  const path = join(spaceDir(spaceId), "widgets", widgetId, "state.yaml");
  if (!existsSync(path)) return {};
  const parsed = await readYamlFile(path);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

export async function writeWidgetState(spaceId: string, widgetId: string, state: Record<string, unknown>): Promise<Record<string, unknown>> {
  assertSpaceAccess(spaceId, "edit");
  if (!isCanonicalId(spaceId)) throw new Error(invalidIdError("space", spaceId));
  const {
    isHtmlDocumentPath,
    usesHtmlDocumentStorageV2,
    writeHtmlDocumentRuntimeStateV2,
  } = await import("./html-document-storage-v2.ts");
  const storageV2 = await usesHtmlDocumentStorageV2();
  if (storageV2) {
    if (!isHtmlDocumentPath(widgetId))
      throw new Error(invalidIdError("widget", widgetId))
    return writeHtmlDocumentRuntimeStateV2({
      spaceId,
      path: widgetId,
      state,
    })
  }
  if (!WidgetIdSchema.safeParse(widgetId).success) throw new Error(invalidIdError("widget", widgetId));
  const path = join(spaceDir(spaceId), "widgets", widgetId, "state.yaml");
  await writeTextFile(path, stringifyCanonicalYaml(state));
  return state;
}
