import { withCrossProcessLock } from "./cross-process-lock.ts";
import { copyFile, link, lstat, mkdir, readFile, readdir, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import { effectiveArchiveOn } from "./lifetime-rules.ts";
import { constants, existsSync, lstatSync } from "node:fs";
import crypto from "node:crypto";
import { dirname, join, relative, sep } from "node:path";
import type { ArchiveInfo, DocLastSave, DocListEntry, DocSourceCategory, DocumentId, SpaceFile } from "@worktable/types";
import { SpaceFileSchema, sourceCategory } from "@worktable/types";
import {
  isRecognitionColor,
  spreadRecognitionColor,
  type RecognitionColor,
} from "@worktable/types/recognition";
import { assertWorkspaceAvailable } from "./workspace-safety.ts";
import { assertSpaceAccess, canAccessSpace, canCreateTeamSpace, currentRequestIdentity, registerTeamSpace, retireTeamSpacePolicy, TeamAccessError } from "./team-policy.ts";

// Moved to @worktable/types so the web UI shares the same categorization;
// re-exported to keep this module the server-side home of the concept.
export { sourceCategory };
export type { DocSourceCategory };
import {
  containsMermaidBlock,
  extractHeadings,
  extractMarkdownHeadings,
  getRichBlockTypes,
  prepareMarkdownStorageConversion,
} from "./markdown.ts";
import { canonicalizeBlocksForWrite, inheritBlockIds } from "./blocknote.ts";
import {
  checkRichTextBlocks,
  RICH_TEXT_SOURCE_BUDGET,
  richTextBlocksProblem,
} from "./rich-text-blocks.ts";
import { sourceIsDoc } from "./doc-source-kind.ts";
import { extractMarkdownMermaid } from "./mermaid-document.ts";

import { getSpacesDir, getVersionsDir, workspaceCacheKey } from "./workspace.ts";
import { refreshTeamStateForWrite } from "./team-database.ts";
import { ensureAppDir } from "./app-storage.ts";
import {
  automaticCheckpointLabel,
  listVersionEntries,
  markVersionCheckpoint,
  mintVersionId,
  readVersionSnapshot,
  versionKeyDir,
  withVersionKeyLock,
  writeVersionSnapshot,
} from "./version-store.ts";
import {
  noteDocProvenanceChanged,
  pruneDocKeyForCount,
} from "./version-retention.ts";
import { notifyDocContentChanged } from "./content-events.ts";
import { captureWorkSaved, currentAnalyticsContext, isAnalyticsMaintenance, hasAuthoredContent } from "./analytics.ts";
import {
  createDocAliasReservationLookup,
  docAliasReservationError,
  readDocAliases,
} from "./doc-aliases.ts";
import { withDocPathLock } from "./doc-path-lock.ts";
import { withDocGenerationLock } from "./doc-generation-lock.ts";
import {
  BUILTIN_DOCUMENT_FORMATS,
  isHiddenName,
  pathIsHidden,
} from "./document-format-registry.ts";
import {
  analyzeDocumentPath,
  HIDDEN_NAME_MESSAGE,
  type PathRefusal,
} from "./document-path.ts";
import { DOCUMENT_STORAGE_PROFILE_IDS } from "./document-storage-profile.ts";
import { notifyWorkspaceChangeAndWait } from "./workspace-events.ts";
import {
  beginSpaceWrite,
  documentSpaceForPath,
  endSpaceWrite,
  noteWorkspaceActivity,
} from "./workspace-read-model.ts";
import { FingerprintCache, readFileFingerprint } from "./file-fingerprint.ts";
import { canReuseDerived, type DerivedRevision } from "./derived-revision.ts";
import { noteDocumentEdited } from "./activity-log.ts";
import {
  invalidateHostedDocumentShares,
  invalidateHostedDocumentSharesForSpace,
} from "./share-lifecycle.ts";
import { logDocument, logError } from "./debug-log.ts";
import { noteDeletedItems } from "./deleted-item-events.ts";
import { noteStorageChange } from "./storage-usage.ts";
import { withAdmittedRoom, withStorageRoom, type StorageAdmission } from "./storage-limit.ts";
import { withVersionHeld } from "./version-holds.ts";

// ============================================================
// Paths
// ============================================================

export function getSpacesBaseDir(): string {
  return getSpacesDir();
}

function baseDir(): string {
  return getSpacesBaseDir();
}

function spaceDir(spaceId: string): string {
  assertSpaceAccess(spaceId);
  return join(baseDir(), spaceId);
}

function spacePath(spaceId: string): string {
  return join(spaceDir(spaceId), "space.json");
}


function docsDir(spaceId: string): string {
  return join(spaceDir(spaceId), "docs");
}

function docMetaPath(spaceId: string): string {
  return join(spaceDir(spaceId), "docs.meta.json");
}

// Doc version snapshots live in the shared version store (version-store.ts,
// kind "docs") — same disk layout as always: versions/<space>/docs/<path>/.

export function sanitizeDocPath(docPath: string): string {
  return docPath.replace(/\.\./g, "").replace(/^\/+/, "");
}

function generationMutationPathError(docPath: string): string | null {
  return sanitizeDocPath(docPath) === docPath &&
    analyzeDocumentPath(docPath).safe
    ? null
    : `Document path is not canonical: ${docPath}`;
}

function managedDocPathError(docPath: string): string | null {
  return sanitizeDocPath(docPath) === docPath
    ? null
    : `Document path cannot be created here: ${docPath}`;
}

/** File format on disk for a doc path */
export type DocFileFormat = "json" | "md";

interface DocMetaEntry {
  archived?: ArchiveInfo;
  provenance?: DocProvenance;
  collaborationCacheEpoch?: string;
  collaborationCacheEpochHistory?: string[];
  /** Temporary documents only: the explicit archive date. */
  archiveOn?: string;
  /** When archiveOn was last chosen; later content changes extend past it. */
  lifetimeSetAt?: string;
  /** When the document was created through Worktable. */
  createdAt?: string;
  /** Fields written by other components or newer versions are preserved. */
  [field: string]: unknown;
}

/** Lifetime facts for one document, as stored in docs.meta.json. */
export interface DocLifetimeFacts {
  archiveOn?: string;
  lifetimeSetAt?: string;
  createdAt?: string;
}

function isoTimestamp(value: unknown): string | undefined {
  return typeof value === "string" && !Number.isNaN(Date.parse(value))
    ? new Date(value).toISOString()
    : undefined;
}

function hasStoredValue(value: unknown): boolean {
  if (value === undefined) return false;
  return !Array.isArray(value) || value.length > 0;
}

interface DocMetaFile {
  version: 1;
  docs: Record<string, DocMetaEntry>;
}

export interface DocProvenance {
  updatedAt: string;
  updatedBy: string;
  source: string;
  versionId: string;
  contentHash: string;
}

export type DocCheckpointKind = "manual" | "source-transition" | "restore" | "system" | "review";

export interface DocVersionCheckpoint {
  meaningful: boolean;
  kind: DocCheckpointKind;
  label?: string;
  sourceCategory: DocSourceCategory;
  transition?: { from: DocSourceCategory; to: DocSourceCategory };
}

export interface DocVersionContext {
  updatedBy?: string;
  source?: string;
  reason?: string;
  checkpointLabel?: string;
  checkpoint?: boolean;
}

export interface DocVersionEntry {
  id: string;
  createdAt: string;
  createdBy: string;
  source: string;
  reason?: string;
  operation: "create" | "update" | "checkpoint";
  before?: { format: string | null; storedAs: string | null; contentHash: string | null } | null;
  after: { format: string | null; storedAs: string | null; contentHash: string; content?: unknown };
  checkpoint?: DocVersionCheckpoint;
}

export interface DocVersionSnapshot extends DocVersionEntry {
  type: "worktable.doc-version";
  version: 1;
  spaceId: string;
  docPath: string;
  before: { format: string | null; storedAs: string | null; contentHash: string | null; content: unknown } | null;
  after: { format: string | null; storedAs: string | null; contentHash: string; content: unknown };
}

const EMPTY_DOC_META: DocMetaFile = {
  version: 1,
  docs: {},
};

function normalizeArchiveInfo(value: unknown): ArchiveInfo | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate["archivedAt"] !== "string" ||
    typeof candidate["archivedBy"] !== "string"
  ) {
    return undefined;
  }
  const reason = typeof candidate["reason"] === "string"
    ? candidate["reason"]
    : undefined;
  return {
    archivedAt: candidate["archivedAt"],
    archivedBy: candidate["archivedBy"],
    reason,
  };
}

function normalizeDocProvenance(value: unknown): DocProvenance | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate["updatedAt"] !== "string" ||
    typeof candidate["updatedBy"] !== "string" ||
    typeof candidate["source"] !== "string" ||
    typeof candidate["versionId"] !== "string" ||
    typeof candidate["contentHash"] !== "string"
  ) {
    return undefined;
  }
  return {
    updatedAt: candidate["updatedAt"],
    updatedBy: candidate["updatedBy"],
    source: candidate["source"],
    versionId: candidate["versionId"],
    contentHash: candidate["contentHash"],
  };
}

export function stableHash(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// versionFilePath / read / write / markCheckpoint / automaticCheckpointLabel
// moved to version-store.ts (shared with widget versions).

/**
 * Resolve a doc path to its actual file on disk.
 * Tries .json first, then .md. Returns null if neither exists.
 */
// ============================================================
// Which `.json` files are Docs
// ============================================================
//
// Every read, write and list here takes a `.json` as a Doc only by the rule
// the catalog uses (doc-source-kind.ts): the inventory's claim, then its
// content. A plain file is never read, listed or written as a Doc, never
// shadows a Markdown Doc of the same name, and stays readable only through
// the file API and its scope. The checks read asynchronously.

/** Whether `docs/<path>.json` exists and is the Doc at `path`. */
async function jsonDocAt(spaceId: string, sanitized: string): Promise<boolean> {
  return (
    existsSync(join(docsDir(spaceId), `${sanitized}.json`)) &&
    (await sourceIsDoc(spaceDir(spaceId), `docs/${sanitized}.json`))
  );
}

/** A plain file holds `<path>.json`: no Doc may be written there. */
async function plainJsonAt(spaceId: string, sanitized: string): Promise<boolean> {
  return (
    existsSync(join(docsDir(spaceId), `${sanitized}.json`)) &&
    !(await sourceIsDoc(spaceDir(spaceId), `docs/${sanitized}.json`))
  );
}

async function resolveDocFile(
  spaceId: string,
  docPath: string
): Promise<{ path: string; format: DocFileFormat } | null> {
  const sanitized = sanitizeDocPath(docPath);
  // A hidden Doc stays on disk, but no read, list or write finds it.
  if (pathIsHidden(sanitized)) return null;
  if (await jsonDocAt(spaceId, sanitized)) {
    return { path: join(docsDir(spaceId), `${sanitized}.json`), format: "json" };
  }
  const mdPath = join(docsDir(spaceId), `${sanitized}.md`);
  if (existsSync(mdPath)) return { path: mdPath, format: "md" };
  return null;
}

/** Get the .json path for a doc (used for BlockNote writes) */
function docFilePathJson(spaceId: string, docPath: string): string {
  const sanitized = sanitizeDocPath(docPath);
  return join(docsDir(spaceId), `${sanitized}.json`);
}

/** Get the .md path for a doc (used for markdown writes) */
function docFilePathMd(spaceId: string, docPath: string): string {
  const sanitized = sanitizeDocPath(docPath);
  return join(docsDir(spaceId), `${sanitized}.md`);
}

export async function getDocPath(spaceId: string, docPath: string): Promise<string> {
  const resolved = await resolveDocFile(spaceId, docPath);
  return resolved?.path ?? docFilePathJson(spaceId, docPath);
}

// ============================================================
// Watcher suppression: skip watcher events for internal writes
// ============================================================

interface SuppressedDocReplay {
  spaceId: string;
  docPath: string;
}

type SuppressedDocReplaySource =
  | SuppressedDocReplay
  | (() => SuppressedDocReplay | null);

interface SuppressedPathState {
  count: number;
  observed: boolean;
  docReplay?: SuppressedDocReplaySource;
  pathReplay?: () => Promise<void> | void;
}

interface PendingDocReplay {
  spaceId: string;
  docPath: string;
}

const suppressedPaths = new Map<string, SuppressedPathState>();
const pendingDocReplays = new Map<string, PendingDocReplay>();

// Suppression brackets every internal write the watcher would otherwise echo,
// so it also tells the read model when a Space's documents are mid-write.
export function suppressPath(filePath: string): void {
  const state = suppressedPaths.get(filePath);
  if (state) state.count += 1;
  else suppressedPaths.set(filePath, { count: 1, observed: false });
  const spaceId = documentSpaceForPath(baseDir(), filePath);
  if (spaceId) beginSpaceWrite(spaceId);
  else noteWorkspaceActivity();
}

export function unsuppressPath(filePath: string): void {
  const state = suppressedPaths.get(filePath);
  if (!state) return;
  // The internal write is done: count it now rather than when (or if) the
  // watcher reports it.
  noteStorageChange(filePath);
  state.count -= 1;
  const spaceId = documentSpaceForPath(baseDir(), filePath);
  if (spaceId) endSpaceWrite(spaceId);
  else noteWorkspaceActivity();
  if (state.count > 0) return;
  suppressedPaths.delete(filePath);
  if (state.observed && state.docReplay) {
    const replay =
      typeof state.docReplay === "function"
        ? state.docReplay()
        : state.docReplay;
    if (replay) queueSuppressedDocReplay(replay);
  } else if (state.observed && state.pathReplay) {
    void Promise.resolve()
      .then(state.pathReplay)
      .catch((err) => {
        console.error("[store] replay suppressed path change failed:", logError(err));
      });
  }
}

export function isPathSuppressed(filePath: string): boolean {
  return (suppressedPaths.get(filePath)?.count ?? 0) > 0;
}

/** Record that the watcher saw an event which an internal write suppressed. */
export function notePathEventIfSuppressed(filePath: string): boolean {
  const state = suppressedPaths.get(filePath);
  if (!state || state.count <= 0) return false;
  state.observed = true;
  return true;
}

export function prepareSuppressedDocReplay(
  filePath: string,
  replay: SuppressedDocReplaySource
): void {
  const state = suppressedPaths.get(filePath);
  if (state) state.docReplay = replay;
}

export function prepareSuppressedPathReplay(
  filePath: string,
  replay: () => Promise<void> | void
): void {
  const state = suppressedPaths.get(filePath);
  if (state) state.pathReplay = replay;
}

function queueSuppressedDocReplay(replay: SuppressedDocReplay): void {
  const key = `${replay.spaceId}\0${replay.docPath}`;
  if (pendingDocReplays.has(key)) return;
  const batch: PendingDocReplay = {
    spaceId: replay.spaceId,
    docPath: replay.docPath,
  };
  pendingDocReplays.set(key, batch);
  void replaySuppressedDocChange(key, batch);
}

async function replaySuppressedDocChange(
  key: string,
  replay: PendingDocReplay
): Promise<void> {
  try {
    await withDocPathLock(replay.spaceId, async () => {
      // Both storage extensions and any internal write queued ahead of this
      // replay share one logical-document batch. Reading under the namespace
      // lock prevents a newer write's file from being compared with its old
      // provenance.
      if (pendingDocReplays.get(key) !== replay) return;
      pendingDocReplays.delete(key);
      const [current, provenance] = await Promise.all([
        readDoc(replay.spaceId, replay.docPath),
        getDocProvenance(replay.spaceId, replay.docPath),
      ]);
      const currentHash =
        current.data === null || current.error
          ? undefined
          : stableHash(current.data);
      // The namespace lock guarantees that current provenance belongs to the
      // latest completed internal write. Older expected hashes are unsafe:
      // an external editor can legitimately restore one while a newer write
      // is suppressed.
      if (currentHash && currentHash === provenance?.contentHash) {
        return;
      }
      await notifyWorkspaceChangeAndWait({
        type: "doc",
        spaceId: replay.spaceId,
        docPath: replay.docPath,
      });
    });
  } catch (err) {
    console.error("[store] replay suppressed doc change failed:", logError(err));
  }
}

// ============================================================
// Write lock: one concurrent write per file path
// ============================================================

const writeLocks = new Map<string, Promise<void>>();

/**
 * Serialize work on one store path. Paths inside a Space require edit access
 * unless a reader that only needs a consistent view passes "read".
 */
export async function withStoreWriteLock<T>(
  filePath: string,
  fn: () => Promise<T>,
  access: "read" | "edit" | "manage" = "edit"
): Promise<T> {
  const current = writeLocks.get(filePath) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((res) => {
    release = res;
  });
  writeLocks.set(filePath, next);
  await current;
  try {
    assertWorkspaceAvailable();
    const ownedPrefix = `${getSpacesDir()}${sep}`;
    const position = filePath.indexOf(ownedPrefix);
    if (position !== -1) {
      const spaceId = filePath.slice(position + ownedPrefix.length).split(sep)[0];
      if (spaceId && spaceId !== ".trash") {
        // Access is checked again at commit, so a change made while this
        // request waited for the lock applies to this write.
        if (access !== "read") refreshTeamStateForWrite();
        assertSpaceAccess(spaceId, access);
      }
    }
    return await fn();
  } finally {
    release();
    if (writeLocks.get(filePath) === next) {
      writeLocks.delete(filePath);
    }
  }
}

/** Acquire several store-file locks in canonical order for one transaction. */
export async function withStoreWriteLocks<T>(
  filePaths: string[],
  fn: () => Promise<T>,
  access: "read" | "edit" = "edit"
): Promise<T> {
  const ordered = [...new Set(filePaths)].sort((a, b) => a.localeCompare(b))
  const acquire = (index: number): Promise<T> => {
    const path = ordered[index]
    if (!path) return fn()
    return withStoreWriteLock(path, () => acquire(index + 1), access)
  }
  return acquire(0)
}

async function withWriteLock<T>(
  filePath: string,
  fn: () => Promise<T>
): Promise<T> {
  return withStoreWriteLock(filePath, fn);
}

// ============================================================
// Atomic write helper
// ============================================================

async function atomicWrite(filePath: string, data: unknown): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  const json = JSON.stringify(data, null, 2);
  await writeFile(tmpPath, json, "utf8");
  await rename(tmpPath, filePath);
}

async function atomicWriteAfterValidation(
  filePath: string,
  json: string,
  validateBeforePublish: () => Promise<boolean>
): Promise<boolean> {
  const tmpPath = `${filePath}.tmp`;
  let published = false;
  try {
    await writeFile(tmpPath, json, "utf8");
    if (!(await validateBeforePublish())) return false;
    await rename(tmpPath, filePath);
    published = true;
    return true;
  } finally {
    if (!published) await rm(tmpPath, { force: true });
  }
}

export async function atomicWriteText(filePath: string, text: string): Promise<void> {
  const tmpPath = `${filePath}.tmp`;
  await writeFile(tmpPath, text, "utf8");
  await rename(tmpPath, filePath);
}

/**
 * Canonicalize a BlockNote block array for a .json write. Every block write
 * funnels through here so on-disk content is in one normal form (stable
 * IDs, default props; props the schema does not define are kept on the
 * blocks that carry them) regardless of caller — agent MCP writes and edits, REST,
 * and restore. This makes content hashes reflect meaning rather than incidental
 * shape, so a semantic no-op (e.g. the browser's initial editor sync) produces
 * an identical hash and records no version. Falls back to the raw blocks if
 * canonicalization throws, so a write never fails on unexpected content.
 *
 * Returns `skipped: true` — nothing written — when the incoming content is
 * semantically identical to the existing blocks. The comparison canonicalizes
 * BOTH sides (the existing blocks adopt the incoming ids for matching
 * content), so it also holds for legacy id-less files: without that, an
 * idempotent rewrite of a legacy doc would mint fresh ids, hash differently,
 * and record a phantom version that flips provenance.
 */
async function prepareBlocksCanonical(
  blocks: unknown[],
  previousBlocks?: unknown[]
): Promise<{ skipped: boolean; content: unknown[] }> {
  let canonical: unknown[];
  try {
    const withIds = Array.isArray(previousBlocks)
      ? inheritBlockIds(blocks, previousBlocks)
      : blocks;
    canonical = await canonicalizeBlocksForWrite(withIds);

    if (Array.isArray(previousBlocks)) {
      const previousCanonicalHash = stableHash(
        await canonicalizeBlocksForWrite(inheritBlockIds(previousBlocks, canonical))
      );
      if (previousCanonicalHash === stableHash(canonical)) {
        return { skipped: true, content: canonical };
      }
    }
  } catch (err) {
    console.error("[store] canonicalizeBlocks failed, writing raw blocks:", logError(err));
    canonical = blocks;
  }
  return { skipped: false, content: canonical };
}

export async function ensureSpaceDirectories(spaceId: string): Promise<void> {
  await ensureSpaceDirs(spaceId);
}

// ============================================================
// Directory setup
// ============================================================

async function ensureSpaceDirs(spaceId: string): Promise<void> {
  await mkdir(spaceDir(spaceId), { recursive: true });
  await mkdir(docsDir(spaceId), { recursive: true });
}

// ============================================================
// Slug helpers
// ============================================================

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64)
    // Cutting at 64 can land on a hyphen; ids may not end in one.
    .replace(/-+$/, "");
}

/**
 * Slugify a doc path one segment at a time, preserving "/" folder boundaries
 * (the plain slugify would collapse the slashes). Empty segments are dropped.
 */
export function slugifyDocPath(docPath: string): string {
  return docPath
    .split("/")
    .map((segment) => slugify(segment))
    .filter((segment) => segment.length > 0)
    .join("/");
}

export async function deduplicateSlug(
  base: string,
  existingSlugs: string[]
): Promise<string> {
  // Compare case-insensitively so we don't hand back a slug that collides on
  // case-insensitive filesystems (macOS) with an existing one.
  const taken = new Set(existingSlugs.map((slug) => slug.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  let i = 2;
  while (taken.has(`${base}-${i}`.toLowerCase())) i++;
  return `${base}-${i}`;
}

// ============================================================
// Space operations
// ============================================================

/** Namespace reservations include hidden and incomplete entries, without exposing their metadata. */
export async function occupiedSpaceIds(): Promise<string[]> {
  const base = baseDir()
  if (!existsSync(base)) return []
  return (await readdir(base, {withFileTypes: true})).map(entry => entry.name)
}

/** A display name need not contain any ASCII letters or digits. */
export async function newSpaceId(name: string): Promise<string> {
  const base = slugify(name) || `space-${crypto.randomUUID().slice(0, 8)}`;
  return deduplicateSlug(base, await occupiedSpaceIds());
}

export async function listSpaces(): Promise<SpaceFile[]> {
  const base = baseDir();
  if (!existsSync(base)) return [];

  const entries = await readdir(base, { withFileTypes: true });
  const spaces: SpaceFile[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!canAccessSpace(entry.name)) continue;
    const result = await readSpace(entry.name);
    // The directory name is the portable space identity. Ignore mismatched
    // metadata so a prepared directory can carry its final manifest without
    // becoming visible before its atomic rename publishes it.
    if (result.data?.id === entry.name) spaces.push(result.data);
  }

  return spaces;
}

/**
 * Every published Space's id, creation time and color, whoever can read it:
 * colors tell Spaces apart for everyone, so they are spread across all of
 * them.
 */
async function spaceColorEntries(): Promise<
  { id: string; createdAt: string; color: unknown }[]
> {
  const base = baseDir();
  if (!existsSync(base)) return [];
  const entries: { id: string; createdAt: string; color: unknown }[] = [];
  for (const entry of await readdir(base, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    try {
      const raw = (await Bun.file(join(base, entry.name, "space.json")).json()) as {
        id?: unknown;
        createdAt?: unknown;
        settings?: { color?: unknown };
      };
      if (raw.id !== entry.name) continue;
      entries.push({
        id: entry.name,
        createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
        color: raw.settings?.color,
      });
    } catch {
      // Unpublished or unreadable Spaces take no part.
    }
  }
  return entries;
}

/** A Space's default color, spread from the colors the other Spaces have. */
export async function nextSpaceColor(spaceId: string): Promise<RecognitionColor> {
  const entries = await spaceColorEntries();
  return spreadRecognitionColor(
    entries.filter((entry) => entry.id !== spaceId).map((entry) => entry.color),
    spaceId
  );
}

/**
 * Gives each Space without a color one, in the order they were created and
 * spread the way new Spaces get theirs. A color that is no longer in the
 * palette counts as none. Spaces with a color keep it, so this changes
 * nothing once every Space has one.
 */
export async function assignMissingSpaceColors(): Promise<number> {
  const entries = (await spaceColorEntries()).sort(
    (left, right) =>
      left.createdAt.localeCompare(right.createdAt) ||
      left.id.localeCompare(right.id)
  );
  const inUse = entries
    .map((entry) => entry.color)
    .filter(isRecognitionColor);
  let assigned = 0;
  for (const entry of entries) {
    if (isRecognitionColor(entry.color)) continue;
    const color = spreadRecognitionColor(inUse, entry.id);
    const path = spacePath(entry.id);
    const written = await withWriteLock(path, async () => {
      const current = SpaceFileSchema.parse(await Bun.file(path).json());
      if (isRecognitionColor(current.settings?.["color"])) return false;
      await atomicWrite(path, {
        ...current,
        settings: { ...current.settings, color },
      });
      return true;
    });
    if (written) {
      inUse.push(color);
      assigned += 1;
    }
  }
  return assigned;
}

export async function readSpace(
  spaceId: string
): Promise<{ data: SpaceFile | null; error: string | null }> {
  if (!canAccessSpace(spaceId)) return { data: null, error: "Space not found" };
  const path = spacePath(spaceId);
  if (!existsSync(path)) {
    return { data: null, error: `Space not found: ${spaceId}` };
  }

  try {
    const raw = await Bun.file(path).json();
    const data = SpaceFileSchema.parse(raw);
    return { data, error: null };
  } catch (err) {
    return {
      data: null,
      error: `Failed to parse space: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export async function writeSpace(space: SpaceFile): Promise<void> {
  if (!space.id || space.id === "." || space.id === ".." || /[\\/\0]/.test(space.id)) throw new TeamAccessError("Invalid Space ID");
  const path = join(baseDir(), space.id, "space.json");
  // Refuse before reserving anything, so a denied creation leaves no folder.
  if (!existsSync(path) && !canCreateTeamSpace()) throw new TeamAccessError();
  // Space creation needs its own reservation: an unpublished file must not
  // leave behind a manager grant if filesystem creation fails. The lock lives
  // in app storage, so taking it never creates the Space's folder.
  const creationLock = join(
    ensureAppDir(),
    "space-locks",
    workspaceCacheKey(),
    `${space.id}.creation.lock`
  );
  await withCrossProcessLock(creationLock, { label: "Space creation" }, async () => {
    const existing = existsSync(path);
    let registered = false;
    let limited = false;
    if (existing) assertSpaceAccess(space.id, "edit");
    else {
      if (!canCreateTeamSpace()) throw new TeamAccessError();
      registered = registerTeamSpace(space.id);
      // Without Teams, a limited agent may work in the Space it made.
      const identity = currentRequestIdentity();
      if (identity) {
        const { addCreatedSpaceToAgentLimit } = await import("./agent-connection-store.ts");
        limited = await addCreatedSpaceToAgentLimit(identity, space.id);
      }
    }
    try {
      await ensureSpaceDirs(space.id);
      await withWriteLock(path, () => atomicWrite(path, space));
    } catch (error) {
      if (registered && !existsSync(path)) retireTeamSpacePolicy(space.id);
      if (limited && !existsSync(path)) {
        const { removeSpaceFromAgentLimits } = await import("./agent-connection-store.ts");
        await removeSpaceFromAgentLimits(space.id);
      }
      throw error;
    }
  });
}

/** Read and replace one existing Space while holding its file write lock. */
export async function mutateSpace(
  spaceId: string,
  mutation: (space: SpaceFile) => SpaceFile | null,
  access: "edit" | "manage" = "edit"
): Promise<{ data: SpaceFile | null; error: string | null }> {
  assertSpaceAccess(spaceId, access);
  const path = spacePath(spaceId);
  // The lock re-checks this access once it is held.
  return withStoreWriteLock(path, async () => {
    const current = await readSpace(spaceId);
    if (!current.data || current.error) return current;

    const candidate = mutation(current.data);
    if (!candidate) return current;
    if (candidate.id !== spaceId) {
      throw new Error("Space mutation changed its identity");
    }
    const updated = SpaceFileSchema.parse(candidate);
    await atomicWrite(path, updated);
    return { data: updated, error: null };
  }, access);
}

export const PREPARED_SPACE_MARKER = ".worktable-internal-seed";

/** Mark a uniquely owned directory so filesystem observers can ignore it. */
export async function markPreparedSpace(preparedId: string): Promise<void> {
  await writeFile(join(spaceDir(preparedId), PREPARED_SPACE_MARKER), preparedId, {
    flag: "wx",
  });
}

/** Write final metadata inside an unpublished, uniquely owned directory. */
export async function writePreparedSpace(
  preparedId: string,
  space: SpaceFile
): Promise<void> {
  const path = spacePath(preparedId);
  await ensureSpaceDirs(preparedId);
  await withWriteLock(path, () => atomicWrite(path, space));
}

interface PreparedFileSnapshot {
  relativePath: string;
  dev: number;
  ino: number;
  content: Buffer;
}

interface PreparedDirectorySnapshot {
  relativePath: string;
  dev: number;
  ino: number;
}

let preparedSpaceBeforeManifestHookForTests:
  | (() => void | Promise<void>)
  | null = null;

export function setPreparedSpaceBeforeManifestHookForTests(
  hook: (() => void | Promise<void>) | null
): void {
  preparedSpaceBeforeManifestHookForTests = hook;
}

async function snapshotPreparedPayload(source: string): Promise<{
  files: PreparedFileSnapshot[];
  directories: PreparedDirectorySnapshot[];
}> {
  const files: PreparedFileSnapshot[] = [];
  const directories: PreparedDirectorySnapshot[] = [];
  const visit = async (relativeDirectory: string): Promise<void> => {
    const directory = join(source, relativeDirectory);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relativePath = join(relativeDirectory, entry.name);
      if (
        !relativeDirectory &&
        (entry.name === "space.json" || entry.name === PREPARED_SPACE_MARKER)
      ) {
        continue;
      }
      const path = join(source, relativePath);
      const details = await stat(path);
      if (entry.isDirectory()) {
        directories.push({
          relativePath,
          dev: details.dev,
          ino: details.ino,
        });
        await visit(relativePath);
      } else if (entry.isFile()) {
        files.push({
          relativePath,
          dev: details.dev,
          ino: details.ino,
          content: await readFile(path),
        });
      } else {
        throw new Error(`Prepared space contains an unsupported entry: ${path}`);
      }
    }
  };
  await visit("");
  return { files, directories };
}

async function removeUnchangedPreparedPayload(
  destination: string,
  destinationIdentity: { dev: number; ino: number },
  payload: {
    files: PreparedFileSnapshot[];
    directories: PreparedDirectorySnapshot[];
  }
): Promise<void> {
  for (const file of payload.files) {
    const path = join(destination, file.relativePath);
    try {
      const details = await stat(path);
      if (
        !details.isFile() ||
        details.dev !== file.dev ||
        details.ino !== file.ino
      ) {
        continue;
      }
      const current = await readFile(path);
      if (current.equals(file.content)) await unlink(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  const deepestFirst = [...payload.directories].sort(
    (a, b) => b.relativePath.length - a.relativePath.length
  );
  for (const directory of deepestFirst) {
    const path = join(destination, directory.relativePath);
    try {
      const details = await stat(path);
      if (
        !details.isDirectory() ||
        details.dev !== directory.dev ||
        details.ino !== directory.ino
      ) {
        continue;
      }
      await rmdir(path);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
        throw error;
      }
    }
  }

  try {
    const details = await stat(destination);
    if (
      details.isDirectory() &&
      details.dev === destinationIdentity.dev &&
      details.ino === destinationIdentity.ino
    ) {
      await rmdir(destination);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST") {
      throw error;
    }
  }
}

/**
 * Claim a final space id without replacing any directory an external writer
 * created first. Payload directories move under that exclusive claim, while
 * space.json moves last so supported readers cannot observe a partial space.
 */
export async function publishPreparedSpace(
  preparedId: string,
  finalId: string
): Promise<boolean> {
  const source = spaceDir(preparedId);
  const destination = spaceDir(finalId);
  const payload = await snapshotPreparedPayload(source);
  try {
    await mkdir(destination);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }

  const destinationIdentity = await stat(destination);

  try {
    const entries = (await readdir(source, { withFileTypes: true })).map(
      (entry) => entry.name
    );
    if (!entries.includes("space.json")) {
      throw new Error(`Prepared space is missing space.json: ${preparedId}`);
    }
    for (const entry of entries) {
      if (entry === "space.json" || entry === PREPARED_SPACE_MARKER) continue;
      await rename(join(source, entry), join(destination, entry));
    }
    await preparedSpaceBeforeManifestHookForTests?.();
    // A hard link publishes the complete manifest atomically and, unlike
    // rename(), never replaces a manifest another filesystem writer created.
    // Some portable/network filesystems reject hard links, so fall back to an
    // exclusive copy with the same no-overwrite contract.
    const sourceManifest = join(source, "space.json");
    const destinationManifest = join(destination, "space.json");
    try {
      await link(sourceManifest, destinationManifest);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw error;
      await copyFile(sourceManifest, destinationManifest, constants.COPYFILE_EXCL);
    }
    // The link is the publication commit point: every payload is already in
    // place and the manifest is complete. Cleanup is best effort so a failure
    // cannot roll back directories while leaving a now-visible manifest.
    try {
      await unlink(sourceManifest);
      await unlink(join(source, PREPARED_SPACE_MARKER));
      await rmdir(source);
    } catch {
      // A leftover prepared directory carries a mismatched manifest id and is
      // therefore ignored by listSpaces; a later maintenance pass can remove it.
    }
    return true;
  } catch (error) {
    // A concurrent writer may have published a manifest or added content after
    // our directory claim. Remove only paths that are still the exact inode and
    // bytes prepared by this seed; modified or independently replaced content
    // is user-owned and remains in place.
    await removeUnchangedPreparedPayload(
      destination,
      destinationIdentity,
      payload
    );
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST" || code === "ENOTEMPTY") return false;
    throw error;
  }
}

/** Permanently remove an unpublished internal staging directory. */
export async function discardPreparedSpace(preparedId: string): Promise<void> {
  await rm(spaceDir(preparedId), { recursive: true, force: true });
}

/**
 * Remap manual sidebar order entries (settings.docOrder) after a rename so
 * docs keep their dragged position. Exact from->to mappings cover docs; the
 * prefix rule covers folder entries (the order array lists folder paths too).
 */
export async function migrateDocOrderPaths(
  spaceId: string,
  renamed: Array<{ from: string; to: string }>,
  prefix?: { from: string; to: string }
): Promise<void> {
  const map = new Map(renamed.map((r) => [r.from, r.to]));
  await mutateSpace(spaceId, (space) => {
    const order = space.settings["docOrder"];
    if (!Array.isArray(order)) return null;
    let changed = false;
    const next = order.map((entry) => {
      if (typeof entry !== "string") return entry;
      const direct = map.get(entry);
      if (direct !== undefined) {
        changed = changed || direct !== entry;
        return direct;
      }
      if (
        prefix &&
        (entry === prefix.from || entry.startsWith(prefix.from + "/"))
      ) {
        changed = true;
        return prefix.to + entry.slice(prefix.from.length);
      }
      return entry;
    });
    if (!changed) return null;
    return {
      ...space,
      settings: { ...space.settings, docOrder: next },
      updatedAt: new Date().toISOString(),
    };
  });
}

export function getSpaceArchiveInfo(space: Pick<SpaceFile, "settings">): ArchiveInfo | undefined {
  return normalizeArchiveInfo(space.settings["archive"]);
}

export async function setSpaceArchived(
  spaceId: string,
  archived: boolean,
  archivedBy = "user",
  reason?: string
): Promise<{ space: SpaceFile | null; error: string | null }> {
  // Archiving hides the Space from everyone, so it takes the same authority as
  // managing its access.
  const { data: updated, error } = await mutateSpace(spaceId, (space) => {
    const settings = { ...space.settings };
    if (archived) {
      settings["archive"] = {
        archivedAt: new Date().toISOString(),
        archivedBy,
        ...(reason ? { reason } : {}),
      };
    } else {
      delete settings["archive"];
    }
    return {
      ...space,
      settings,
      updatedAt: new Date().toISOString(),
    };
  }, "manage");
  if (error || !updated) {
    return { space: null, error: error ?? `Space not found: ${spaceId}` };
  }
  if (archived) {
    await invalidateHostedDocumentSharesForSpace(spaceId, "archived");
  }
  await notifyWorkspaceChangeAndWait({ type: "space", spaceId });
  return { space: updated, error: null };
}

/**
 * A deleted Space's history leaves the active namespace under the same name as
 * its trash entry, so a new Space that reuses the id starts without it. Both
 * then leave the workspace folder in the background (deleted-items.ts).
 */
async function retireSpaceHistory(spaceId: string, trashName: string): Promise<void> {
  const versions = getVersionsDir();
  const source = join(versions, spaceId);
  try {
    const info = await lstat(source);
    if (!info.isDirectory() || info.isSymbolicLink()) return;
  } catch {
    return;
  }
  try {
    await mkdir(join(versions, ".trash"), { recursive: true });
    await rename(source, join(versions, ".trash", trashName));
    noteStorageChange(source);
    noteStorageChange(join(versions, ".trash", trashName));
  } catch (err) {
    console.warn("[store] could not move a deleted Space's history:", logError(err));
  }
}

const SPACE_NOT_DELETED = "Worktable couldn't move this Space to the trash, so nothing was deleted";

/**
 * Move a Space into the trash. Refused, naming it, when something is mounted
 * in its folder (or the folder is a mount): what is mounted there isn't the
 * Space's to delete.
 */
export async function deleteSpace(spaceId: string): Promise<{ error: string | null }> {
  assertSpaceAccess(spaceId, "manage");
  const { removeWithinDevice, spaceDeleteRefusal, spacesFolderDevice } = await import("./deleted-items.ts");
  return withDocPathLock(spaceId, () =>
    withWriteLock(spacePath(spaceId), async () => {
      assertSpaceAccess(spaceId, "manage");
      const dir = spaceDir(spaceId);
      const refusal = await spaceDeleteRefusal(dir);
      if (refusal) return { error: refusal };
      const trashBase = join(baseDir(), ".trash");
      await mkdir(trashBase, { recursive: true });
      const trashName = `${spaceId}-${Date.now()}`;
      const trashDest = join(trashBase, trashName);
      try {
        await rename(dir, trashDest);
      } catch (error) {
        // Only a trash on another filesystem is a reason to delete in place.
        // Anything else, such as a mount made on the folder since the check
        // (EBUSY), leaves the Space as it is.
        if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
          return { error: SPACE_NOT_DELETED };
        }
        // Checked again just before deleting, and never across into another
        // filesystem, the folder's own included.
        const again = await spaceDeleteRefusal(dir);
        if (again) return { error: again };
        if (!(await removeWithinDevice(dir, await spacesFolderDevice(dir)))) {
          return { error: SPACE_NOT_DELETED };
        }
      }
      await retireSpaceHistory(spaceId, trashName);
      retireTeamSpacePolicy(spaceId);
      const { removeSpaceFromAgentLimits } = await import("./agent-connection-store.ts");
      await removeSpaceFromAgentLimits(spaceId).catch((error) =>
        console.error("[store] a deleted Space is still in an agent's Spaces:", logError(error))
      );
      await invalidateHostedDocumentSharesForSpace(spaceId, "removed");
      await notifyWorkspaceChangeAndWait({ type: "space", spaceId });
      noteDeletedItems();
      return { error: null };
    })
  );
}

// Parsed docs.meta.json by file fingerprint. Provenance and collaboration
// epochs make this file large and every list, open and save reads it, while it
// changes far less often. An outside edit or replacement changes the
// fingerprint; a file modified too recently to trust is parsed every time.
const docMetaCache = new FingerprintCache<DocMetaFile>(1_024);

/** Shared parsed docs.meta.json. Callers must not mutate it or its entries. */
async function readDocMetaFile(spaceId: string): Promise<DocMetaFile> {
  const path = docMetaPath(spaceId);
  // Metadata stays optional: a file that cannot be inspected is read the
  // tolerant way and not cached.
  const fingerprint = await readFileFingerprint(path).catch(() => undefined);
  if (fingerprint === null) {
    docMetaCache.delete(path);
    return { ...EMPTY_DOC_META, docs: {} };
  }
  const cached = fingerprint ? docMetaCache.get(path, fingerprint.key) : undefined;
  if (cached) return cached;
  const parsed = await parseDocMetaFile(path);
  if (parsed && fingerprint && !fingerprint.racy) {
    docMetaCache.set(path, fingerprint.key, parsed);
  } else {
    docMetaCache.delete(path);
  }
  return parsed ?? { ...EMPTY_DOC_META, docs: {} };
}

/** Null when the file could not be read, as opposed to read and found empty. */
async function parseDocMetaFile(path: string): Promise<DocMetaFile | null> {
  if (!existsSync(path)) return null;

  try {
    const raw = await Bun.file(path).json();
    if (!raw || typeof raw !== "object") return { ...EMPTY_DOC_META, docs: {} };
    const data = raw as { version?: unknown; docs?: unknown };
    const docs: Record<string, DocMetaEntry> = {};

    if (data.docs && typeof data.docs === "object") {
      for (const [docPath, value] of Object.entries(data.docs as Record<string, unknown>)) {
        const entry = value as Record<string, unknown>;
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
        // Keep fields this reader does not interpret; normalize the ones it does.
        const {
          archived: _archived,
          provenance: _provenance,
          collaborationCacheEpoch: _epoch,
          collaborationCacheEpochHistory: _history,
          previousCollaborationCacheEpoch: _previousEpoch,
          archiveOn: _archiveOn,
          lifetimeSetAt: _lifetimeSetAt,
          createdAt: _createdAt,
          ...preserved
        } = entry;
        const archiveOn = isoTimestamp(entry["archiveOn"]);
        const lifetimeSetAt = isoTimestamp(entry["lifetimeSetAt"]);
        const createdAt = isoTimestamp(entry["createdAt"]);
        if (Object.keys(preserved).length > 0) docs[docPath] = { ...preserved };
        if (archiveOn) {
          docs[docPath] = {
            ...(docs[docPath] ?? {}),
            archiveOn,
            ...(lifetimeSetAt ? { lifetimeSetAt } : {}),
          };
        }
        if (createdAt) docs[docPath] = { ...(docs[docPath] ?? {}), createdAt };
        const archived = normalizeArchiveInfo(entry?.["archived"]);
        const provenance = normalizeDocProvenance(entry?.["provenance"]);
        const collaborationCacheEpoch =
          typeof entry?.["collaborationCacheEpoch"] === "string" &&
          entry["collaborationCacheEpoch"].length > 0
            ? entry["collaborationCacheEpoch"]
            : undefined;
        const legacyPreviousEpoch =
          typeof entry?.["previousCollaborationCacheEpoch"] === "string"
            ? entry["previousCollaborationCacheEpoch"]
            : undefined;
        const collaborationCacheEpochHistory = [
          ...(Array.isArray(entry?.["collaborationCacheEpochHistory"])
            ? entry["collaborationCacheEpochHistory"].filter(
                (value): value is string =>
                  typeof value === "string" && value.length > 0
              )
            : []),
          ...(legacyPreviousEpoch ? [legacyPreviousEpoch] : []),
        ].filter((value, index, values) => values.indexOf(value) === index);
        if (archived) {
          docs[docPath] = { ...(docs[docPath] ?? {}), archived };
        }
        if (provenance) {
          docs[docPath] = { ...(docs[docPath] ?? {}), provenance };
        }
        if (collaborationCacheEpoch) {
          docs[docPath] = {
            ...(docs[docPath] ?? {}),
            collaborationCacheEpoch,
          };
        }
        if (collaborationCacheEpochHistory.length > 0) {
          docs[docPath] = {
            ...(docs[docPath] ?? {}),
            collaborationCacheEpochHistory,
          };
        }
      }
    }

    return { version: 1, docs };
  } catch {
    return null;
  }
}

async function writeDocMetaFileUnlocked(spaceId: string, meta: DocMetaFile): Promise<void> {
  const path = docMetaPath(spaceId);
  const cleanedDocs = Object.fromEntries(
    Object.entries(meta.docs).flatMap(([docPath, entry]) => {
      const stored = Object.fromEntries(
        Object.entries(entry).filter(([, value]) => hasStoredValue(value))
      );
      return Object.keys(stored).length > 0 ? [[docPath, stored]] : [];
    })
  );

  if (Object.keys(cleanedDocs).length === 0) {
    if (existsSync(path)) {
      await unlink(path).catch(() => undefined);
    }
    return;
  }

  await ensureSpaceDirs(spaceId);
  await atomicWrite(path, { version: 1, docs: cleanedDocs });
}

async function mutateDocMetaFile<T>(
  spaceId: string,
  mutate: (meta: DocMetaFile) => T | Promise<T>,
  access: "read" | "edit" = "edit"
): Promise<T> {
  return withStoreWriteLock(docMetaPath(spaceId), async () => {
    const meta = structuredClone(await readDocMetaFile(spaceId));
    const before = JSON.stringify(meta);
    const result = await mutate(meta);
    // Bookkeeping that changes nothing must not touch the file: the watcher
    // turns every write into a corpus change for indexes and clients.
    if (JSON.stringify(meta) !== before) {
      await writeDocMetaFileUnlocked(spaceId, meta);
    }
    return result;
  }, access);
}

function clearLifetime(entry: DocMetaEntry): void {
  delete entry.archiveOn;
  delete entry.lifetimeSetAt;
}

function lifetimeListFields(
  entry: DocMetaEntry | undefined,
  updatedAtMs: number | undefined
): { createdAt?: string; archiveOn?: string } {
  const archiveOn = entry?.archived
    ? undefined
    : effectiveArchiveOn(
        lifetimeFacts(entry),
        updatedAtMs === undefined ? undefined : new Date(updatedAtMs).toISOString()
      );
  return {
    ...(entry?.createdAt ? { createdAt: entry.createdAt } : {}),
    ...(archiveOn ? { archiveOn } : {}),
  };
}

function lifetimeFacts(entry: DocMetaEntry | undefined): DocLifetimeFacts {
  return {
    ...(entry?.archiveOn ? { archiveOn: entry.archiveOn } : {}),
    ...(entry?.archiveOn && entry.lifetimeSetAt
      ? { lifetimeSetAt: entry.lifetimeSetAt }
      : {}),
    ...(entry?.createdAt ? { createdAt: entry.createdAt } : {}),
  };
}

/**
 * Lifetime as agents read it for one document: durable, or temporary until a
 * date. Docs are found by their own source; other formats pass when their
 * source last changed, as the document catalog records it.
 */
export async function getDocLifetimeView(
  spaceId: string,
  docPath: string,
  source?: { updatedAt?: string }
): Promise<{ lifetime?: "durable" | "temporary"; archiveOn?: string; createdAt?: string }> {
  const path = sanitizeDocPath(docPath);
  const meta = await readDocMetaFile(spaceId);
  const entry = meta.docs[path];
  const updatedAtMs = source
    ? source.updatedAt === undefined
      ? undefined
      : Date.parse(source.updatedAt)
    : (await docStat(spaceId, path))?.updatedAt;
  const fields = lifetimeListFields(
    entry,
    Number.isFinite(updatedAtMs) ? updatedAtMs : undefined
  );
  return {
    ...(entry?.archived ? {} : { lifetime: fields.archiveOn ? "temporary" : "durable" }),
    ...fields,
  };
}

/** Read lifetime facts once for a set of document paths. */
export async function getDocLifetimeFactsMap(
  spaceId: string,
  docPaths: Iterable<string>
): Promise<Map<string, DocLifetimeFacts>> {
  const meta = await readDocMetaFile(spaceId);
  const result = new Map<string, DocLifetimeFacts>();
  for (const rawPath of docPaths) {
    const path = sanitizeDocPath(rawPath);
    const facts = lifetimeFacts(meta.docs[path]);
    if (Object.keys(facts).length > 0) result.set(rawPath, facts);
  }
  return result;
}

/**
 * Make documents temporary until `archiveOn`, or durable when it is null.
 * `setAt` records when the choice was made: later content changes extend it.
 */
export async function setDocsArchiveOn(
  spaceId: string,
  docPaths: readonly string[],
  archiveOn: string | null,
  setAt: string
): Promise<void> {
  await mutateDocMetaFile(spaceId, (meta) => {
    for (const rawPath of docPaths) {
      const path = sanitizeDocPath(rawPath);
      const entry = meta.docs[path] ?? {};
      if (archiveOn === null) clearLifetime(entry);
      else {
        entry.archiveOn = archiveOn;
        entry.lifetimeSetAt = setAt;
      }
      meta.docs[path] = entry;
    }
  });
}

/**
 * Push temporary documents' dates to at least `until`. Durable documents are
 * untouched. Returns the paths whose date moved. `access` is what the activity
 * behind it needed: a comment needs only read access.
 */
export async function extendDocsArchiveOn(
  spaceId: string,
  docPaths: readonly string[],
  until: string,
  access: "read" | "edit" = "edit"
): Promise<string[]> {
  return mutateDocMetaFile(spaceId, (meta) => {
    const extended: string[] = [];
    for (const rawPath of docPaths) {
      const path = sanitizeDocPath(rawPath);
      const entry = meta.docs[path];
      if (!entry?.archiveOn || entry.archived) continue;
      if (Date.parse(entry.archiveOn) >= Date.parse(until)) continue;
      entry.archiveOn = until;
      extended.push(rawPath);
    }
    return extended;
  }, access);
}

/**
 * Record a genuine creation at this path. Lifetime facts left by an earlier
 * document at the same path (removed outside Worktable) are cleared, so the
 * new document starts durable. A second report of the same creation within
 * a few seconds keeps the first time.
 */
export async function recordDocCreated(
  spaceId: string,
  docPath: string,
  createdAt: string
): Promise<void> {
  const path = sanitizeDocPath(docPath);
  await mutateDocMetaFile(spaceId, (meta) => {
    const entry = meta.docs[path] ?? {};
    const previous = entry.createdAt ? Date.parse(entry.createdAt) : Number.NaN;
    if (Math.abs(Date.parse(createdAt) - previous) < 10_000) return;
    entry.createdAt = createdAt;
    clearLifetime(entry);
    meta.docs[path] = entry;
  });
}

/** A caller-owned copy of a value from the shared parsed docs.meta.json. */
function ownedCopy<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

export async function getDocArchiveInfo(spaceId: string, docPath: string): Promise<ArchiveInfo | undefined> {
  const meta = await readDocMetaFile(spaceId);
  return ownedCopy(meta.docs[sanitizeDocPath(docPath)]?.archived);
}

/** Read archive metadata once for a bounded set of document paths. */
export async function getDocArchiveInfoMap(spaceId: string, docPaths: Iterable<string>): Promise<Map<string, ArchiveInfo>> {
  return (await getDocMetaFactsMaps(spaceId, docPaths)).archives;
}

/**
 * Archive and lifetime facts, and what each Doc's last save made, for a set
 * of document paths from one read of docs.meta.json. Archive entries are
 * keyed by sanitized path, lifetimes and saves by the path as given.
 */
export async function getDocMetaFactsMaps(
  spaceId: string,
  docPaths: Iterable<string>
): Promise<{
  archives: Map<string, ArchiveInfo>;
  lifetimes: Map<string, DocLifetimeFacts>;
  saves: Map<string, DocLastSave>;
}> {
  const meta = await readDocMetaFile(spaceId);
  const archives = new Map<string, ArchiveInfo>();
  const lifetimes = new Map<string, DocLifetimeFacts>();
  const saves = new Map<string, DocLastSave>();
  for (const rawPath of docPaths) {
    const path = sanitizeDocPath(rawPath);
    const archived = meta.docs[path]?.archived;
    if (archived) archives.set(path, ownedCopy(archived));
    const facts = lifetimeFacts(meta.docs[path]);
    if (Object.keys(facts).length > 0) lifetimes.set(rawPath, facts);
    const provenance = meta.docs[path]?.provenance;
    if (provenance) {
      saves.set(rawPath, {
        versionId: provenance.versionId,
        contentHash: provenance.contentHash,
      });
    }
  }
  return { archives, lifetimes, saves };
}

/** Everything a document read reports from docs.meta.json, from one read. */
export async function getDocMetaView(
  spaceId: string,
  docPath: string
): Promise<{
  archived?: ArchiveInfo;
  provenance?: DocProvenance;
  collaborationCacheEpoch: string;
  collaborationCacheEpochHistory: string[];
}> {
  const entry = (await readDocMetaFile(spaceId)).docs[sanitizeDocPath(docPath)];
  return {
    archived: ownedCopy(entry?.archived),
    provenance: ownedCopy(entry?.provenance),
    collaborationCacheEpoch: entry?.collaborationCacheEpoch ?? "legacy",
    collaborationCacheEpochHistory: [
      ...(entry?.collaborationCacheEpochHistory ?? []),
    ],
  };
}

export async function getDocProvenance(spaceId: string, docPath: string): Promise<DocProvenance | undefined> {
  const meta = await readDocMetaFile(spaceId);
  return ownedCopy(meta.docs[sanitizeDocPath(docPath)]?.provenance);
}

export async function getDocCollaborationCacheEpoch(
  spaceId: string,
  docPath: string
): Promise<string> {
  const meta = await readDocMetaFile(spaceId);
  return meta.docs[sanitizeDocPath(docPath)]?.collaborationCacheEpoch ?? "legacy";
}

export async function getDocCollaborationCacheEpochHistory(
  spaceId: string,
  docPath: string
): Promise<string[]> {
  const meta = await readDocMetaFile(spaceId);
  return [
    ...(meta.docs[sanitizeDocPath(docPath)]?.collaborationCacheEpochHistory ?? []),
  ];
}

async function rotateDocCollaborationCacheEpoch(
  spaceId: string,
  docPath: string
): Promise<string> {
  const sanitized = sanitizeDocPath(docPath);
  return mutateDocMetaFile(spaceId, (meta) => {
    const collaborationCacheEpoch = crypto.randomUUID();
    const previousCollaborationCacheEpoch =
      meta.docs[sanitized]?.collaborationCacheEpoch ?? "legacy";
    const collaborationCacheEpochHistory = [
      ...(meta.docs[sanitized]?.collaborationCacheEpochHistory ?? []),
      previousCollaborationCacheEpoch,
    ].filter((value, index, values) => values.indexOf(value) === index);
    meta.docs[sanitized] = {
      ...(meta.docs[sanitized] ?? {}),
      collaborationCacheEpoch,
      collaborationCacheEpochHistory,
    };
    return collaborationCacheEpoch;
  });
}

export async function setDocArchived(
  spaceId: string,
  docPath: string,
  archived: boolean,
  archivedBy = "user",
  reason?: string
): Promise<{ archived?: ArchiveInfo; error: string | null }> {
  return withDocPathLock(spaceId, async () => {
    const sanitized = sanitizeDocPath(docPath);
    const exists = await docExists(spaceId, sanitized);
    if (!exists) {
      return { error: `Doc not found: ${sanitized}` };
    }

    const archiveInfo = await mutateDocMetaFile(spaceId, (meta) => {
      if (archived) {
        meta.docs[sanitized] = {
          ...(meta.docs[sanitized] ?? {}),
          archived: {
            archivedAt: new Date().toISOString(),
            archivedBy,
            ...(reason ? { reason } : {}),
          },
        };
      } else if (meta.docs[sanitized]?.archived) {
        // Restored documents come back durable; the writer drops empty entries.
        delete meta.docs[sanitized]!.archived;
        clearLifetime(meta.docs[sanitized]!);
      }
      return meta.docs[sanitized]?.archived;
    });
    if (archived) {
      await invalidateHostedDocumentShares([
        { kind: "doc", spaceId, artifactKey: sanitized },
      ], "archived");
    }
    // Archive state changes what derived consumers (lint, indexes) should see,
    // even though the doc file itself is untouched.
    notifyDocContentChanged(spaceId, sanitized);
    return { archived: archiveInfo, error: null };
  });
}

export async function setDocsArchivedByPrefix(
  spaceId: string,
  prefix: string,
  archived: boolean,
  archivedBy = "user",
  reason?: string
): Promise<{ count: number; paths: string[]; error: string | null }> {
  return withDocPathLock(spaceId, async () => {
    const sanitizedPrefix = sanitizeDocPath(prefix);
    const paths = (await listDocs(spaceId)).filter(
      (path) =>
        path === sanitizedPrefix || path.startsWith(`${sanitizedPrefix}/`)
    );

    if (paths.length === 0) {
      return {
        count: 0,
        paths: [],
        error: `No docs found for prefix: ${sanitizedPrefix}`,
      };
    }

    await mutateDocMetaFile(spaceId, (meta) => {
      for (const path of paths) {
        if (archived) {
          meta.docs[path] = {
            ...(meta.docs[path] ?? {}),
            archived: {
              archivedAt: new Date().toISOString(),
              archivedBy,
              ...(reason ? { reason } : {}),
            },
          };
        } else if (meta.docs[path]?.archived) {
          // Restored documents come back durable; active ones keep theirs.
          delete meta.docs[path]!.archived;
          clearLifetime(meta.docs[path]!);
        }
      }
    });
    if (archived) {
      await invalidateHostedDocumentShares(
        paths.map((path) => ({
          kind: "doc" as const,
          spaceId,
          artifactKey: path,
        })),
        "archived"
      );
    }
    for (const path of paths) {
      notifyDocContentChanged(spaceId, path);
    }
    return { count: paths.length, paths, error: null };
  });
}

// ============================================================

// ============================================================
// Doc operations
// ============================================================

/** A Doc file the docs walk found, under the path that names the Doc. */
interface DocFile {
  path: string;
  format: DocFileFormat;
  file: string;
}

async function walkDir(
  dir: string,
  relDir: string,
  files: DocFile[],
  isDoc: (path: string) => Promise<boolean>
): Promise<void> {
  // Entry names never contain a separator, so joining them by hand gives the
  // same paths as join() and relative(), at less cost per entry.
  const below = (name: string) => (relDir ? `${relDir}${sep}${name}` : name);
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    // Track seen paths to avoid duplicates if both .json and .md exist: the
    // .json is the Doc unless it is a plain file, which no Doc list holds.
    const seen = new Set<string>();
    for (const entry of entries) {
      // Nothing under a hidden name is a Doc, so a hidden folder isn't read.
      // Links are skipped, as discovery skips them.
      if (isHiddenName(entry.name) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walkDir(`${dir}${sep}${entry.name}`, below(entry.name), files, isDoc);
      } else if (entry.name.endsWith(".json")) {
        const relPath = below(entry.name.slice(0, -".json".length));
        const file = `${dir}${sep}${entry.name}`;
        if (!(await isDoc(relPath))) continue;
        if (!seen.has(relPath)) {
          seen.add(relPath);
          files.push({ path: relPath, format: "json", file });
        }
      }
    }
    // Then .md files (only if no .json for same path)
    for (const entry of entries) {
      if (isHiddenName(entry.name) || entry.isSymbolicLink()) continue;
      if (!entry.isDirectory() && entry.name.endsWith(".md")) {
        const relPath = below(entry.name.slice(0, -".md".length));
        if (!seen.has(relPath)) {
          seen.add(relPath);
          files.push({ path: relPath, format: "md", file: `${dir}${sep}${entry.name}` });
        }
      }
    }
  } catch (err: unknown) {
    const error = err as { code?: string };
    if (error.code !== "ENOENT") throw err;
  }
}

async function listDocFiles(spaceId: string): Promise<DocFile[]> {
  const files: DocFile[] = [];
  await walkDir(docsDir(spaceId), "", files, (path) =>
    sourceIsDoc(spaceDir(spaceId), `docs/${path.split(sep).join("/")}.json`)
  );
  const { aliases, error } = await readDocAliases(spaceId);
  if (!aliases) throw new Error(error ?? "Document aliases are unavailable");
  // A sync may recreate a physical file at a reserved old path. Keep that
  // conflict hidden from every enumeration consumer until the alias is
  // explicitly retired; reads still resolve to the canonical document.
  const reserved = createDocAliasReservationLookup(aliases);
  return files.filter((file) => reserved(file.path) === null);
}

export async function listDocs(spaceId: string): Promise<string[]> {
  return (await listDocFiles(spaceId)).map((file) => file.path);
}

async function updateDocProvenance(
  spaceId: string,
  docPath: string,
  provenance: DocProvenance
): Promise<void> {
  const sanitized = sanitizeDocPath(docPath);
  await mutateDocMetaFile(spaceId, (meta) => {
    const entry: DocMetaEntry = {
      ...(meta.docs[sanitized] ?? {}),
      provenance,
    };
    // Recording a version settles any version a session left pending.
    delete entry[PENDING_VERSION_FIELD];
    meta.docs[sanitized] = entry;
  });
  noteDocProvenanceChanged();
}

// ============================================================
// Editing-session versions
// ============================================================
//
// A collaborative editing session records a version when it starts, at most
// every SESSION_VERSION_INTERVAL_MS while it continues, and when it ends.
// Saves in between update the document and its provenance, so outside-edit
// detection and the collaboration guards keep working, and leave a marker in
// docs.meta.json: the provenance's content is not yet a version.

const SESSION_VERSION_INTERVAL_MS = 5 * 60_000;
const PENDING_VERSION_FIELD = "pendingVersion";

interface PendingDocVersion {
  /** The recorded version the provenance still names. */
  versionId: string;
  /** The saved content no version holds yet. */
  contentHash: string;
  /** When versionId was recorded. */
  versionedAt: string;
}

/** The entry's pending version, while its provenance is the one it describes. */
function pendingDocVersionOf(
  entry: DocMetaEntry | undefined
): PendingDocVersion | null {
  const pending = entry?.[PENDING_VERSION_FIELD] as
    | Partial<PendingDocVersion>
    | undefined;
  const provenance = entry?.provenance;
  if (
    !pending ||
    !provenance ||
    pending.versionId !== provenance.versionId ||
    pending.contentHash !== provenance.contentHash ||
    typeof pending.versionedAt !== "string"
  ) {
    return null;
  }
  return pending as PendingDocVersion;
}

/**
 * A save that continues an editing session by the author of the current
 * version, recorded less than SESSION_VERSION_INTERVAL_MS ago, updates the
 * provenance instead of recording a version. Returns that provenance, or null
 * when the save must record a version.
 */
async function continueEditingSession(
  spaceId: string,
  docPath: string,
  before: DocReadResult | null,
  written: unknown[] | string,
  options: DocWriteTransactionOptions | undefined
): Promise<DocProvenance | null> {
  if (
    !options?.continueSession ||
    !Array.isArray(written) ||
    !Array.isArray(before?.data)
  ) {
    return null;
  }
  const beforeHash = stableHash(before.data);
  const contentHash = stableHash(written);
  const sanitized = sanitizeDocPath(docPath);
  const provenance = await mutateDocMetaFile(spaceId, (meta) => {
    const entry = meta.docs[sanitized];
    const previous = entry?.provenance;
    if (
      !entry ||
      !previous ||
      previous.updatedBy !== (options.updatedBy ?? "unknown") ||
      previous.source !== (options.source ?? "unknown") ||
      // The replaced content must be the one the provenance describes.
      previous.contentHash !== beforeHash
    ) {
      return null;
    }
    const versionedAt =
      pendingDocVersionOf(entry)?.versionedAt ?? previous.updatedAt;
    if (!(Date.now() - Date.parse(versionedAt) < SESSION_VERSION_INTERVAL_MS)) {
      return null;
    }
    const next: DocProvenance = {
      ...previous,
      updatedAt: new Date().toISOString(),
      contentHash,
    };
    const pending: PendingDocVersion = {
      versionId: previous.versionId,
      contentHash,
      versionedAt,
    };
    meta.docs[sanitized] = {
      ...entry,
      provenance: next,
      [PENDING_VERSION_FIELD]: pending,
    };
    return next;
  });
  if (provenance) noteDocProvenanceChanged();
  return provenance;
}

/**
 * Before another author replaces content an editing session saved without a
 * version, record that content as the session's version. The session's own
 * next save supersedes it instead.
 */
async function preservePendingDocVersion(
  spaceId: string,
  docPath: string,
  before: DocReadResult | null,
  after: DocReadResult,
  context: DocVersionContext | undefined,
  beforeBytes: Uint8Array | undefined
): Promise<void> {
  if (before?.data == null || before.error || after.data == null) return;
  const entry = (await readDocMetaFile(spaceId)).docs[sanitizeDocPath(docPath)];
  const pending = pendingDocVersionOf(entry);
  const provenance = entry?.provenance;
  if (!pending || !provenance) return;
  if (
    (context?.updatedBy ?? "unknown") === provenance.updatedBy &&
    (context?.source ?? "unknown") === provenance.source
  ) {
    return;
  }
  if (stableHash(before.data) !== pending.contentHash) return;
  if (stableHash(after.data) === pending.contentHash) return;
  await recordDocVersionInner(
    spaceId,
    docPath,
    before,
    before,
    { updatedBy: provenance.updatedBy, source: provenance.source },
    {
      force: true,
      editedAt: provenance.updatedAt,
      ...(beforeBytes
        ? { sourceBytes: { before: beforeBytes, after: beforeBytes } }
        : {}),
    }
  );
}

/** Whether an editing session left this document's latest content without a version. */
export async function docVersionPending(
  spaceId: string,
  docPath: string
): Promise<boolean> {
  const meta = await readDocMetaFile(spaceId);
  return pendingDocVersionOf(meta.docs[sanitizeDocPath(docPath)]) !== null;
}

/**
 * End an editing session: record the version its saves left pending, if the
 * document still holds that content. Returns whether a version was recorded.
 */
export async function recordPendingDocVersion(
  spaceId: string,
  docPath: string
): Promise<boolean> {
  return withDocPathLock(spaceId, async () => {
    const entry = (await readDocMetaFile(spaceId)).docs[
      sanitizeDocPath(docPath)
    ];
    const pending = pendingDocVersionOf(entry);
    const provenance = entry?.provenance;
    if (!pending || !provenance) return false;
    const snapshot = await readDocSourceSnapshot(spaceId, docPath);
    const current = snapshot.result;
    // Changed outside the session since: the watcher records that change.
    if (
      current.error ||
      current.data === null ||
      stableHash(current.data) !== pending.contentHash
    ) {
      return false;
    }
    const recorded = await recordDocVersion(
      spaceId,
      docPath,
      current,
      current,
      { updatedBy: provenance.updatedBy, source: provenance.source },
      {
        force: true,
        editedAt: provenance.updatedAt,
        ...(snapshot.bytes
          ? { sourceBytes: { before: snapshot.bytes, after: snapshot.bytes } }
          : {}),
      }
    );
    return recorded !== undefined;
  });
}

/**
 * Project one already-committed common document generation into the released
 * Doc compatibility surface without recording a second version. The common
 * writer owns V2 history; this adapter keeps watcher dedup,
 * derived state, and live rich-text rooms aligned with that same generation.
 */
export async function publishManagedDocGenerationProjection(
  spaceId: string,
  docPath: string,
  input: Omit<DocProvenance, "contentHash"> & {
    contentChanged: boolean;
    /** The source the generation replaced, when the writer read it. */
    before?: Uint8Array;
  }
): Promise<void> {
  const after = await readDoc(spaceId, docPath);
  if (after.error || after.data === null) {
    throw new Error(after.error ?? `Doc not found: ${docPath}`);
  }
  const previous = input.contentChanged
    ? await getDocProvenance(spaceId, docPath)
    : undefined;
  await updateDocProvenance(spaceId, docPath, {
    updatedAt: input.updatedAt,
    updatedBy: input.updatedBy,
    source: input.source,
    versionId: input.versionId,
    contentHash: stableHash(after.data),
  });
  if (!input.contentChanged) return;
  notifyDocContentChanged(spaceId, docPath);
  // What was there before: the source the writer replaced, or else the
  // version it replaced.
  await carryCommentsThrough(
    spaceId,
    docPath,
    input.before ? docReadFromSource(input.before, after.storedAs) : null,
    after,
    previous,
    input
  );
  if (Array.isArray(after.data)) {
    const { yjsManager } = await import("./yjs-manager.ts");
    await yjsManager.replaceContent(spaceId, docPath, after.data);
  }
}

async function recordDocVersionUnderKeyLock(
  spaceId: string,
  docPath: string,
  before: DocReadResult | null,
  after: DocReadResult,
  context?: DocVersionContext,
  opts?: { force?: boolean; operation?: "create" | "update" | "checkpoint"; checkpoint?: DocVersionCheckpoint }
): Promise<DocProvenance | undefined> {
  if (after.error || after.data === null) return undefined;

  const previousProvenance = await getDocProvenance(spaceId, docPath);
  const beforeHash = before?.data === null || before?.error ? null : before ? stableHash(before.data) : null;
  const afterHash = stableHash(after.data);
  if (!opts?.force && beforeHash && beforeHash === afterHash) {
    return undefined;
  }

  const now = new Date().toISOString();
  const versionId = mintVersionId(now);
  const provenance: DocProvenance = {
    updatedAt: now,
    updatedBy: context?.updatedBy ?? "unknown",
    source: context?.source ?? "unknown",
    versionId,
    contentHash: afterHash,
  };

  const currentCategory = sourceCategory(provenance.source, provenance.updatedBy);
  const checkpoint = opts?.checkpoint ?? (context?.checkpoint
    ? {
        meaningful: true,
        kind: "system" as const,
        label: context.checkpointLabel,
        sourceCategory: currentCategory,
      }
    : undefined);

  const snapshot: DocVersionSnapshot = {
    type: "worktable.doc-version",
    version: 1,
    id: versionId,
    spaceId,
    docPath: sanitizeDocPath(docPath),
    operation: opts?.operation ?? (before?.data == null ? "create" : "update"),
    createdAt: now,
    createdBy: provenance.updatedBy,
    source: provenance.source,
    reason: context?.reason,
    checkpoint,
    before: before?.data == null ? null : {
      format: before.format,
      storedAs: before.storedAs,
      contentHash: beforeHash,
      content: before.data,
    },
    after: {
      format: after.format,
      storedAs: after.storedAs,
      contentHash: afterHash,
      content: after.data,
    },
  };

  await writeVersionSnapshot(spaceId, "docs", docPath, snapshot);

  if (previousProvenance && previousProvenance.contentHash !== afterHash) {
    const previousCategory = sourceCategory(previousProvenance.source, previousProvenance.updatedBy);
    if (previousCategory !== currentCategory) {
      await markVersionCheckpoint(spaceId, "docs", docPath, previousProvenance.versionId, {
        meaningful: true,
        kind: previousCategory === "restore" || currentCategory === "restore" ? "restore" : "source-transition",
        label: automaticCheckpointLabel(previousCategory, currentCategory),
        sourceCategory: previousCategory,
        transition: { from: previousCategory, to: currentCategory },
      });
    }
  }

  await updateDocProvenance(spaceId, docPath, provenance);
  return provenance;
}

async function pruneRecordedDocVersion(
  spaceId: string,
  docPath: string,
  provenance: DocProvenance
): Promise<void> {
  // Count-mode retention: a fresh version may push the oldest past the per-doc
  // limit. Cheap single-doc check (no-op unless the policy is `count`); runs
  // AFTER the snapshot-write lock above is released, since it re-acquires the
  // same per-doc-key lock. History maintenance only — emits no change event,
  // and is BEST-EFFORT: the content write already succeeded, so a retention
  // hiccup (unreadable versions dir, racing rename) must not fail the write or
  // suppress change notification. The just-written version is explicitly
  // protected — with same-millisecond version ids the timestamp tiebreak alone
  // can't distinguish it from its sibling.
  try {
    await pruneDocKeyForCount(spaceId, docPath, {
      protectVersionId: provenance.versionId,
    });
  } catch (err) {
    console.warn(
      `[version-retention] post-write prune failed for ${logDocument(spaceId, docPath)}:`,
      logError(err),
    );
  }
}

type RecordDocVersionOptions = Parameters<typeof recordDocVersionInner>[5];

async function recordDocVersion(
  spaceId: string,
  docPath: string,
  before: DocReadResult | null,
  after: DocReadResult,
  context?: DocVersionContext,
  opts?: RecordDocVersionOptions
): Promise<DocProvenance | undefined> {
  await preservePendingDocVersion(
    spaceId,
    docPath,
    before,
    after,
    context,
    opts?.sourceBytes?.before
  );
  // A change found on disk comes without what it replaced: that is the
  // version recorded last.
  const previous =
    before === null && opts?.operation !== "create"
      ? await getDocProvenance(spaceId, docPath)
      : undefined;
  const provenance = await recordDocVersionInner(
    spaceId,
    docPath,
    before,
    after,
    context,
    opts
  );
  if (provenance && opts?.operation !== "create" && before?.data != null) {
    noteDocumentEdited(spaceId, docPath, context?.updatedBy, context?.source);
  }
  if (provenance && opts?.operation !== "create") {
    await carryCommentsThrough(spaceId, docPath, before, after, previous, provenance);
  }
  return provenance;
}

/** A Doc's content from its source bytes, as readDoc reads them. */
function docReadFromSource(
  bytes: Uint8Array,
  storedAs: DocReadResult["storedAs"]
): DocReadResult | null {
  const text = Buffer.from(bytes).toString("utf8");
  if (storedAs === "md")
    return { data: text, format: "markdown", storedAs: "md", error: null };
  try {
    const blocks: unknown = JSON.parse(text);
    return Array.isArray(blocks)
      ? { data: blocks, format: "blocknote", storedAs: "json", error: null }
      : null;
  } catch {
    return null;
  }
}

/**
 * Moves the Doc's open comments to where a recorded change put their text.
 * Without the content it replaced, as for a change found on disk, the version
 * recorded before it stands in.
 */
async function carryCommentsThrough(
  spaceId: string,
  docPath: string,
  before: DocReadResult | null,
  after: DocReadResult,
  previous: DocProvenance | undefined,
  provenance: Pick<DocProvenance, "versionId">
): Promise<void> {
  if (after.error || after.data === null) return;
  // Read now: history kept to one version prunes this one once the new
  // version is recorded, before the comments' turn comes.
  let was: unknown = null;
  if (before) was = before.error ? null : before.data;
  else if (previous && previous.versionId !== provenance.versionId)
    was = (await getDocVersion(spaceId, docPath, previous.versionId).catch(() => null))?.after.content ?? null;
  if (was === null || was === undefined) return;
  // Loaded when needed: the carry reads comments, which read Docs here.
  const { carryComments } = await import("./comment-carry.ts");
  carryComments(spaceId, docPath, was, after.data);
}

async function recordDocVersionInner(
  spaceId: string,
  docPath: string,
  before: DocReadResult | null,
  after: DocReadResult,
  context?: DocVersionContext,
  opts?: {
    force?: boolean;
    operation?: "create" | "update" | "checkpoint";
    checkpoint?: DocVersionCheckpoint;
    documentId?: DocumentId;
    sourceBytes?: {
      before?: Uint8Array;
      after?: Uint8Array;
    };
    /** When a session saved the content this records, if earlier than now. */
    editedAt?: string;
  }
): Promise<DocProvenance | undefined> {
  const {
    recordLegacyDocVersionV2,
    usesDocumentVersionStoreV2,
  } = await import("./document-version-compatibility-v2.ts");
  if (await usesDocumentVersionStoreV2()) {
    if (after.error || after.data === null) return undefined;
    const beforeHash =
      before?.data === null || before?.error
        ? null
        : before
          ? stableHash(before.data)
          : null;
    const afterHash = stableHash(after.data);
    if (!opts?.force && beforeHash && beforeHash === afterHash) {
      return undefined;
    }
    const previousProvenance = await getDocProvenance(spaceId, docPath);
    const v2Options = {
      ...opts,
      ...(context?.checkpoint && !opts?.checkpoint
        ? {
            operation: "checkpoint" as const,
            checkpoint: {
              meaningful: true,
              kind:
                context.source === "version-restore"
                  ? ("restore" as const)
                  : ("system" as const),
              ...(context.checkpointLabel
                ? { label: context.checkpointLabel }
                : {}),
              sourceCategory: sourceCategory(
                context.source,
                context.updatedBy
              ),
            },
          }
        : {}),
    };
    const provenance = await recordLegacyDocVersionV2({
      spaceId,
      path: docPath,
      before,
      after,
      updatedBy: context?.updatedBy ?? "unknown",
      source: context?.source ?? "unknown",
      ...(context?.reason ? { reason: context.reason } : {}),
      options: v2Options,
      contentHash: afterHash,
      baselineRequired: Boolean(
        beforeHash && previousProvenance?.contentHash !== beforeHash
      ),
      beforeBytes: opts?.sourceBytes?.before,
      afterBytes: opts?.sourceBytes?.after,
      previousProvenance,
      ...(opts?.editedAt ? { editedAt: opts.editedAt } : {}),
    });
    if (provenance) await updateDocProvenance(spaceId, docPath, provenance);
    return provenance;
  }
  // Hold the per-doc-key lock across every provenance read, the snapshot
  // write, the checkpoint rewrite, and the provenance update. A queued sweep
  // must not observe a snapshot before docs.meta.json points at it.
  const provenance = await withVersionKeyLock(
    spaceId,
    "docs",
    docPath,
    () => recordDocVersionUnderKeyLock(
      spaceId,
      docPath,
      before,
      after,
      context,
      opts
    )
  );
  if (provenance) {
    await pruneRecordedDocVersion(spaceId, docPath, provenance);
  }
  return provenance;
}

export async function recordExternalDocChange(
  spaceId: string,
  docPath: string,
  context?: DocVersionContext
): Promise<DocProvenance | undefined> {
  const { usesDocumentVersionStoreV2 } = await import(
    "./document-version-compatibility-v2.ts"
  );
  if (await usesDocumentVersionStoreV2()) {
    return withVersionKeyLock(spaceId, "docs", docPath, async () => {
      const snapshot = await readDocSourceSnapshot(spaceId, docPath);
      const after = snapshot.result;
      const currentHash =
        after.data === null || after.error ? null : stableHash(after.data);
      const previous = await getDocProvenance(spaceId, docPath);
      if (!currentHash || previous?.contentHash === currentHash) return undefined;
      return recordDocVersion(
        spaceId,
        docPath,
        null,
        after,
        {
          updatedBy: context?.updatedBy ?? "external",
          source: context?.source ?? "filesystem",
          reason: context?.reason ?? "Detected by file watcher",
        },
        { sourceBytes: { after: snapshot.bytes! } }
      );
    });
  }
  // Lifecycle moves hold both endpoint version-key locks. Starting the
  // external read inside this lock means a watcher task queued before a move
  // re-reads the final endpoint instead of publishing stale old-path state.
  const provenance = await withVersionKeyLock(
    spaceId,
    "docs",
    docPath,
    async () => {
      const after = await readDoc(spaceId, docPath);
      const currentHash =
        after.data === null || after.error ? null : stableHash(after.data);
      const previous = await getDocProvenance(spaceId, docPath);
      if (!currentHash || previous?.contentHash === currentHash) {
        return undefined;
      }
      const recorded = await recordDocVersionUnderKeyLock(spaceId, docPath, null, after, {
        updatedBy: context?.updatedBy ?? "external",
        source: context?.source ?? "filesystem",
        reason: context?.reason ?? "Detected by file watcher",
      });
      if (recorded) await carryCommentsThrough(spaceId, docPath, null, after, previous, recorded);
      return recorded;
    }
  );
  if (provenance) {
    await pruneRecordedDocVersion(spaceId, docPath, provenance);
  }
  return provenance;
}

export async function recordRecoveredDocFormatTransition(
  spaceId: string,
  docPath: string,
  beforeFormatId: string,
  beforeBytes: Uint8Array | null,
  afterFormatId: string,
  afterBytes: Uint8Array,
  context: DocVersionContext
): Promise<DocProvenance | undefined> {
  const parseCaptured = (
    formatId: string,
    bytes: Uint8Array,
    role: "parked" | "target"
  ): DocReadResult => {
    if (formatId === "worktable.markdown") {
      return {
        data: Buffer.from(bytes).toString("utf8"),
        format: "markdown",
        storedAs: "md",
        error: null,
      };
    }
    if (formatId === "worktable.rich-text") {
      let data: unknown;
      try {
        data = JSON.parse(Buffer.from(bytes).toString("utf8"));
      } catch {
        throw new Error(`${role} rich-text document is invalid JSON`);
      }
      if (!Array.isArray(data)) {
        throw new Error(`${role} rich-text document is not a block array`);
      }
      return {
        data,
        format: "blocknote",
        storedAs: "json",
        error: null,
      };
    }
    throw new Error(`unsupported recovered Doc format: ${formatId}`);
  };

  const after = parseCaptured(afterFormatId, afterBytes, "target");

  const afterHash = stableHash(after.data);
  const previous = await getDocProvenance(spaceId, docPath);
  if (beforeBytes === null) {
    if (previous?.contentHash === afterHash) return undefined;
    throw new Error(
      "document format source is missing before conversion history was recorded"
    );
  }

  const before = parseCaptured(beforeFormatId, beforeBytes, "parked");

  if (previous?.contentHash === afterHash) {
    const snapshot = await getDocVersion(
      spaceId,
      docPath,
      previous.versionId
    );
    if (
      snapshot?.after.contentHash === afterHash &&
      snapshot.before?.contentHash === stableHash(before.data)
    ) {
      return undefined;
    }
  }

  return recordDocVersion(spaceId, docPath, before, after, context, {
    sourceBytes: {
      before: beforeBytes,
      after: afterBytes,
    },
  });
}

/** What a Doc list reports about each Doc's content. */
interface DocBodySummary {
  headings: string[];
  blockCount: number | null;
  containsMermaid: boolean;
  richBlockTypes: string[];
}

function summarizeDocBody(data: DocReadResult["data"]): DocBodySummary {
  if (Array.isArray(data)) {
    return {
      headings: extractHeadings(data),
      blockCount: data.length,
      containsMermaid: containsMermaidBlock(data),
      richBlockTypes: getRichBlockTypes(data),
    };
  }
  if (typeof data === "string") {
    return {
      headings: extractMarkdownHeadings(data),
      blockCount: null,
      containsMermaid: extractMarkdownMermaid(data).length > 0,
      richBlockTypes: [],
    };
  }
  return { headings: [], blockCount: null, containsMermaid: false, richBlockTypes: [] };
}

// Each Doc's body summary by the source revision it was read from, per docs
// directory. Reading and parsing every Doc made each list cost hundreds of
// milliseconds per Space. The file fingerprint decides reuse, not change
// events, so writes from other processes (stdio MCP, the CLI, git, sync
// clients) are seen on the next list; see derived-revision.ts for the rule.
// Spaces listed least recently are let go first, so a deleted Space's
// summaries do not stay.
type CachedDocBodySummary = DocBodySummary &
  DerivedRevision & {
    /** A Doc the inventory keeps whose `.json` isn't Doc blocks. */
    unreadable?: true;
  };
const DOC_BODY_SUMMARY_SPACES = 1_024;
const docBodySummaries = new Map<string, Map<string, CachedDocBodySummary>>();

export async function listDocsDetailed(
  spaceId: string,
  opts?: { includeArchived?: boolean }
): Promise<DocListEntry[]> {
  const includeArchived = opts?.includeArchived ?? true;
  const files = await listDocFiles(spaceId);
  const meta = await readDocMetaFile(spaceId);
  const summariesKey = docsDir(spaceId);
  const previous = docBodySummaries.get(summariesKey);
  const summaries = new Map<string, CachedDocBodySummary>();
  const docs = await Promise.all(files.map(async ({ path, format, file }): Promise<DocListEntry> => {
    const readAt = Date.now();
    // The walk found the file docStat would resolve, so stat it directly.
    // Paths that sanitizing changes, and files gone since the walk, keep
    // docStat's own resolution.
    const statResult =
      sanitizeDocPath(path) === path
        ? ((await statDocFile(file, format)) ?? (await docStat(spaceId, path)))
        : await docStat(spaceId, path);
    const revision = statResult
      ? `${statResult.format}:${statResult.fingerprint}`
      : "";
    const cached = previous?.get(path);
    let body: DocBodySummary;
    // The walk listed only Docs; one whose bytes aren't Doc blocks stays
    // listed, as unreadable, like the catalog's invalid Doc.
    let unreadable = false;
    if (
      cached &&
      statResult &&
      canReuseDerived(cached, revision, statResult.updatedAt)
    ) {
      body = cached;
      unreadable = cached.unreadable === true;
      summaries.set(path, cached);
    } else {
      const readResult = await readDoc(spaceId, path);
      body = summarizeDocBody(readResult.data);
      unreadable = readResult.error === NOT_DOC_BLOCKS_ERROR;
      // A failed read may be transient; read it again next time. What the
      // bytes are is not, until they change.
      if (statResult && (!readResult.error || unreadable)) {
        summaries.set(path, {
          ...body,
          ...(unreadable ? { unreadable: true as const } : {}),
          revision,
          readAt,
        });
      }
    }

    return {
      path,
      format: statResult?.format === "md" ? "markdown" as const : "blocknote" as const,
      storedAs: statResult?.format,
      // File mtime (ms) — the "last updated" fallback for docs that predate
      // provenance tracking.
      updatedAt: statResult?.updatedAt,
      headings: [...body.headings],
      blockCount: body.blockCount,
      containsMermaid: body.containsMermaid,
      richBlockTypes: [...body.richBlockTypes],
      archived: ownedCopy(meta.docs[path]?.archived),
      ...lifetimeListFields(meta.docs[path], statResult?.updatedAt),
      provenance: ownedCopy(meta.docs[path]?.provenance),
      ...(unreadable ? { unreadable: true as const } : {}),
    };
  }));
  docBodySummaries.delete(summariesKey);
  docBodySummaries.set(summariesKey, summaries);
  for (const oldest of docBodySummaries.keys()) {
    if (docBodySummaries.size <= DOC_BODY_SUMMARY_SPACES) break;
    docBodySummaries.delete(oldest);
  }

  return docs.filter((doc) => includeArchived || !doc.archived);
}

export async function listDocsByPrefix(spaceId: string, prefix: string): Promise<string[]> {
  const sanitizedPrefix = sanitizeDocPath(prefix);
  return (await listDocs(spaceId)).filter(
    (path) => path === sanitizedPrefix || path.startsWith(`${sanitizedPrefix}/`)
  );
}

/** Why a `.json` doesn't open as a Doc: it is a plain file. */
export const NOT_DOC_BLOCKS_ERROR = "Invalid document format: expected Doc blocks";

export interface DocReadResult {
  data: unknown[] | string | null;
  format: "blocknote" | "markdown" | null;
  storedAs: DocFileFormat | null;
  error: string | null;
}

export interface DocSourceRevision {
  relativePath: string;
  size: number;
  sha256: string;
}

export interface DocSourceSnapshot {
  result: DocReadResult;
  revision?: DocSourceRevision;
  /** Exact authored bytes parsed into result. */
  bytes?: Uint8Array;
}

function sameDocSourceRevision(
  left: DocSourceRevision | undefined,
  right: DocSourceRevision | undefined
): boolean {
  return Boolean(
    left &&
      right &&
      left.relativePath === right.relativePath &&
      left.size === right.size &&
      left.sha256 === right.sha256
  );
}

async function docSourceRevisionIsCurrent(
  spaceId: string,
  docPath: string,
  expected: DocSourceRevision
): Promise<boolean> {
  const current = await readDocSourceSnapshot(spaceId, docPath);
  return sameDocSourceRevision(current.revision, expected);
}

/** Read and parse one exact set of source bytes for derived operations. */
export async function readDocSourceSnapshot(
  spaceId: string,
  docPath: string
): Promise<DocSourceSnapshot> {
  const resolved = await resolveDocFile(spaceId, docPath);
  if (!resolved) {
    return {
      result: {
        data: null,
        format: null,
        storedAs: null,
        error: `Doc not found: ${docPath}`,
      },
    };
  }

  try {
    const bytes = await readFile(resolved.path);
    const revision = {
      relativePath: relative(spaceDir(spaceId), resolved.path)
        .split(sep)
        .join("/"),
      size: bytes.byteLength,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    };
    const content = bytes.toString("utf8");
    if (resolved.format === "md") {
      return {
        result: {
          data: content,
          format: "markdown",
          storedAs: "md",
          error: null,
        },
        revision,
        bytes: new Uint8Array(bytes),
      };
    }

    let blocks: unknown;
    try {
      blocks = JSON.parse(content);
    } catch {
      blocks = null;
    }
    // Whatever lists it, JSON that isn't Doc blocks never reaches the editor,
    // a collaboration room or a Doc write: each would drop what it holds.
    if (
      !Array.isArray(blocks) ||
      checkRichTextBlocks(blocks, RICH_TEXT_SOURCE_BUDGET) === "not-blocks"
    ) {
      return {
        result: {
          data: null,
          format: null,
          storedAs: "json",
          error: NOT_DOC_BLOCKS_ERROR,
        },
        revision,
        bytes: new Uint8Array(bytes),
      };
    }
    return {
      result: {
        data: blocks,
        format: "blocknote",
        storedAs: "json",
        error: null,
      },
      revision,
      bytes: new Uint8Array(bytes),
    };
  } catch (err) {
    return {
      result: {
        data: null,
        format: null,
        storedAs: resolved.format,
        error: `Failed to read doc: ${
          err instanceof Error ? err.message : String(err)
        }`,
      },
    };
  }
}

/**
 * Read a doc from disk. Returns raw content and format metadata.
 * .json files return BlockNote block array.
 * .md files return markdown string.
 */
export async function readDoc(
  spaceId: string,
  docPath: string
): Promise<DocReadResult> {
  return (await readDocSourceSnapshot(spaceId, docPath)).result;
}

export async function listDocVersions(
  spaceId: string,
  docPath: string,
  opts?: { checkpointsOnly?: boolean }
): Promise<DocVersionEntry[]> {
  const {
    listLegacyDocVersionsV2,
    usesDocumentVersionStoreV2,
  } = await import("./document-version-compatibility-v2.ts");
  if (await usesDocumentVersionStoreV2()) {
    return (await listLegacyDocVersionsV2(
      spaceId,
      docPath,
      opts
    )) as DocVersionEntry[];
  }
  return (await listVersionEntries(spaceId, "docs", docPath, opts)) as DocVersionEntry[];
}

export async function getDocVersion(
  spaceId: string,
  docPath: string,
  versionId: string
): Promise<DocVersionSnapshot | null> {
  const {
    readLegacyDocVersionV2,
    usesDocumentVersionStoreV2,
  } = await import("./document-version-compatibility-v2.ts");
  if (await usesDocumentVersionStoreV2()) {
    return (await readLegacyDocVersionV2(
      spaceId,
      docPath,
      versionId
    )) as DocVersionSnapshot | null;
  }
  return readVersionSnapshot<DocVersionSnapshot>(spaceId, "docs", docPath, versionId);
}

export async function createManualDocCheckpoint(
  spaceId: string,
  docPath: string,
  label?: string,
  updatedBy = "user"
): Promise<DocProvenance | undefined> {
  // A saved version is kept for good: it needs room for its whole content.
  return withAdmittedRoom((admit) => withDocPathLock(spaceId, async () => {
    const snapshot = await readDocSourceSnapshot(spaceId, docPath);
    const current = snapshot.result;
    if (current.error || current.data === null) return undefined;
    // A saved version is history: it adds nothing to people's files.
    admit(
      snapshot.bytes?.byteLength ??
        Buffer.byteLength(JSON.stringify(current.data)),
      { files: 0 }
    );
    const category = sourceCategory("manual-checkpoint", updatedBy);
    return recordDocVersion(spaceId, docPath, current, current, {
      updatedBy,
      source: "manual-checkpoint",
      reason: label || "Manual checkpoint",
    }, {
      force: true,
      operation: "checkpoint",
      checkpoint: {
        meaningful: true,
        kind: "manual",
        label: label || "Manual Checkpoint",
        sourceCategory: category === "system" ? "human" : category,
      },
      sourceBytes: snapshot.bytes
        ? { before: snapshot.bytes, after: snapshot.bytes }
        : undefined,
    });
  }));
}

export interface DocWriteOptions {
  /** Force overwrite even if it would lose rich formatting */
  force?: boolean;
  updatedBy?: string;
  source?: string;
  reason?: string;
  checkpointLabel?: string;
  checkpoint?: boolean;
  mermaidValidation?: "strict" | "allow-invalid";
  repairEscapedMermaidFences?: boolean;
  /** Internal staging writes can defer history until their space is published. */
  recordVersion?: boolean;
  /** Require a derived format target to still match its source bytes. */
  sourceRevision?: DocSourceRevision;
  /** Managed product writes opt into durable identity admission. */
  managedIdentity?: boolean;
  /** Fail with SOURCE_CHANGED instead of replacing a document that exists. */
  createOnly?: boolean;
  /**
   * Blocks are already canonical (exported from a collaborative room) and the
   * caller has compared them with the stored blocks: write them without
   * canonicalizing either side again.
   */
  canonical?: boolean;
  /**
   * A collaborative save while its editor keeps typing. If the author also
   * recorded the current version, less than five minutes ago, the save
   * leaves its version pending (see recordPendingDocVersion).
   */
  continueSession?: boolean;
  /**
   * `counted`: never refused at the storage limit, only counted. For the
   * editor's saves while someone types, which can't be turned away without
   * losing what they typed, and for rewrites that only keep a Doc in step
   * with a rename or move. Every other write needs room (storage-limit.ts).
   */
  storage?: "counted";
}

type DocWriteTransactionOptions = DocWriteOptions & {
  /** Stable identity reserved by common namespace admission for a new source. */
  versionDocumentId?: DocumentId;
};

export interface DocWriteResult {
  ok: boolean;
  storedAs: DocFileFormat;
  error?: string;
  /**
   * SOURCE_CHANGED: the source no longer matched `sourceRevision`, or a
   * `createOnly` write found an existing document; nothing was written.
   */
  /** A refused name's reason, from the written list in docs/files.md. */
  errorCode?: "NOT_FOUND" | "SOURCE_CHANGED" | PathRefusal["code"];
  lossyFields?: string[];
  /** The source this write committed (or found unchanged), on success. */
  revision?: DocSourceRevision;
  /** The content stored at `revision`, on success. */
  content?: unknown[] | string;
  /** Provenance of the version this write recorded, when it recorded one. */
  provenance?: DocProvenance;
  /** The write continued an editing session and recorded no version yet. */
  versionPending?: boolean;
  repairs?: import("@worktable/types").MermaidDocumentRepair[];
}

const formatFenceRequired = Symbol("format-fence-required");

type DocToMarkdownOptions = Pick<
  DocWriteOptions,
  "updatedBy" | "source" | "reason" | "managedIdentity"
> & {
  /** Recheck cross-file preservation constraints while the doc lock is held. */
  validateBeforeCommit?: (blocks: unknown[]) => Promise<boolean>;
  /** Complete format-dependent state changes before queued doc writes resume. */
  onConverted?: () => Promise<void>;
};

/**
 * Replace a BlockNote-backed doc with its Markdown representation.
 *
 * This is deliberately separate from `writeDoc`: ordinary Markdown writes to
 * an existing JSON doc preserve JSON storage so agents cannot silently change
 * the browser editing mode. The explicit product conversion is the only path
 * that changes a safe rich doc back to a `.md` file.
 */
export async function convertDocToMarkdownStorage(
  spaceId: string,
  docPath: string,
  options?: DocToMarkdownOptions
): Promise<DocWriteResult> {
  const pathError = options?.managedIdentity
    ? managedDocPathError(docPath)
    : null;
  if (pathError) {
    return {
      ok: false,
      storedAs: (await resolveDocFile(spaceId, docPath))?.format ?? "json",
      error: pathError,
    };
  }

  const convert = async (): Promise<DocWriteResult> => {
    const sanitizedDocPath = sanitizeDocPath(docPath);
    const jsonPath = docFilePathJson(spaceId, sanitizedDocPath);
    const mdPath = docFilePathMd(spaceId, sanitizedDocPath);
    for (const path of [jsonPath, mdPath]) suppressPath(path);

    try {
      const aliasError = await docAliasReservationError(spaceId, sanitizedDocPath);
      if (aliasError) {
        return { ok: false, storedAs: "json", error: aliasError };
      }

      const resolved = await resolveDocFile(spaceId, sanitizedDocPath);
      if (!resolved) {
        return {
          ok: false,
          storedAs: "json",
          error: `Doc not found: ${sanitizedDocPath}`,
          errorCode: "NOT_FOUND",
        };
      }
      if (resolved.format !== "json") {
        return {
          ok: false,
          storedAs: resolved.format,
          error: "Doc is already stored as Markdown",
        };
      }

      const snapshot = await readDocSourceSnapshot(
        spaceId,
        sanitizedDocPath
      );
      const before = snapshot.result;
      if (before.error || !Array.isArray(before.data) || !snapshot.revision) {
        return {
          ok: false,
          storedAs: "json",
          error: before.error ?? "Invalid rich doc content",
        };
      }
      const sourceBlocks = before.data;

      const conversion = await prepareMarkdownStorageConversion(sourceBlocks);
      if (!conversion.safe) {
        return {
          ok: false,
          storedAs: "json",
          error: "Doc contains formatting that Markdown cannot preserve",
          lossyFields: conversion.lossyFields,
        };
      }
      if (
        options?.validateBeforeCommit &&
        !(await options.validateBeforeCommit(sourceBlocks))
      ) {
        return {
          ok: false,
          storedAs: "json",
          error: "Doc metadata cannot be preserved in Markdown",
          lossyFields: ["annotation-anchor"],
        };
      }

      const after: DocReadResult = {
        data: conversion.markdown,
        format: "markdown",
        storedAs: "md",
        error: null,
      };
      const recordConversion = async (): Promise<void> => {
        try {
          await recordDocVersion(spaceId, sanitizedDocPath, before, after, {
            updatedBy: options?.updatedBy ?? "unknown",
            source: options?.source ?? "unknown",
            reason: options?.reason,
          }, {
            sourceBytes: {
              before: snapshot.bytes!,
              after: Buffer.from(conversion.markdown, "utf8"),
            },
          });
        } catch (error) {
          console.error(
            `[store] failed to record Markdown conversion history for ${logDocument(spaceId, sanitizedDocPath)}:`,
            logError(error)
          );
        }
      };

      const { transitionDurableDocumentFormatLocked } =
        await import("./document-lifecycle-journal.ts");
      const durable = await transitionDurableDocumentFormatLocked({
        spaceId,
        docPath: sanitizedDocPath,
        format: {
          id: "worktable.markdown",
          sourceVersion: 1,
        },
        bytes: Buffer.from(conversion.markdown, "utf8"),
        sourceRevision: snapshot.revision,
        rotateCollaborationCache: true,
        context: {
          updatedBy: options?.updatedBy ?? "unknown",
          source: options?.source ?? "unknown",
          ...(options?.reason ? { reason: options.reason } : {}),
        },
        validateBeforeCommit: options?.validateBeforeCommit
          ? () => options.validateBeforeCommit!(before.data as unknown[])
          : undefined,
        onCommitted: recordConversion,
      });
      if (durable.handled) {
        if (durable.error) {
          const metadataConflict = durable.error.includes(
            "metadata cannot be preserved"
          );
          return {
            ok: false,
            storedAs: "json",
            error: durable.error,
            ...(metadataConflict ? { lossyFields: ["annotation-anchor"] } : {}),
          };
        }
        notifyDocContentChanged(spaceId, sanitizedDocPath);
        try {
          await options?.onConverted?.();
        } catch (error) {
          console.error(
            `[store] failed to finalize Markdown conversion for ${logDocument(spaceId, sanitizedDocPath)}:`,
            logError(error)
          );
        }
        return { ok: true, storedAs: "md" };
      }

      if (
        !(await docSourceRevisionIsCurrent(
          spaceId,
          sanitizedDocPath,
          snapshot.revision
        ))
      ) {
        return {
          ok: false,
          storedAs: "json",
          error: "Document changed while it was being converted. Try again.",
        };
      }

      await mkdir(dirname(mdPath), { recursive: true });
      await withWriteLock(mdPath, () =>
        atomicWriteText(mdPath, conversion.markdown)
      );
      try {
        await unlink(jsonPath);
      } catch (error) {
        await unlink(mdPath).catch(() => undefined);
        return {
          ok: false,
          storedAs: "json",
          error: `Could not replace rich doc storage: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }

      try {
        await rotateDocCollaborationCacheEpoch(spaceId, sanitizedDocPath);
      } catch (error) {
        await withWriteLock(jsonPath, () => atomicWrite(jsonPath, before.data));
        await unlink(mdPath).catch(() => undefined);
        return {
          ok: false,
          storedAs: "json",
          error: `Could not reset the collaboration cache: ${
            error instanceof Error ? error.message : String(error)
          }`,
        };
      }
      await recordConversion();
      notifyDocContentChanged(spaceId, sanitizedDocPath);
      try {
        await options?.onConverted?.();
      } catch (error) {
        // Portable storage is already canonical and the browser cache identity
        // has rotated. Derived cleanup must not turn a committed save into a
        // false failure that cannot succeed on retry.
        console.error(
          `[store] failed to finalize Markdown conversion for ${logDocument(spaceId, sanitizedDocPath)}:`,
          logError(error)
        );
      }
      return { ok: true, storedAs: "md" };
    } finally {
      for (const path of [jsonPath, mdPath]) {
        prepareSuppressedDocReplay(path, { spaceId, docPath: sanitizedDocPath });
        unsuppressPath(path);
      }
    }
  };

  if (options?.managedIdentity) {
    const {
      admitManagedDocumentWrite,
      ManagedDocumentAdmissionError,
    } = await import("./document-identity-admission.ts");
    try {
      return await admitManagedDocumentWrite({
        spaceId,
        path: docPath,
        family: "doc",
        transaction: convert,
        committedClaim: (result) =>
          result.ok
            ? {
                format: {
                  id: BUILTIN_DOCUMENT_FORMATS.markdown,
                  sourceVersion: 1,
                },
                source: {
                  kind: "file",
                  relativePath: `docs/${sanitizeDocPath(docPath)}.md`,
                },
              }
            : null,
      });
    } catch (error) {
      if (error instanceof ManagedDocumentAdmissionError) {
        return {
          ok: false,
          storedAs:
            (await resolveDocFile(spaceId, sanitizeDocPath(docPath)))?.format ?? "json",
          error: error.message,
          ...(error.code ? { errorCode: error.code } : {}),
        };
      }
      throw error;
    }
  }
  return withDocPathLock(spaceId, convert);
}

/**
 * Write a document. Content can be:
 * - string: treated as markdown, stored as .md (or converted to blocks if .json exists)
 * - array: treated as BlockNote blocks, stored as .json
 */
export async function writeDoc(
  spaceId: string,
  docPath: string,
  content: unknown[] | string,
  options?: DocWriteOptions
): Promise<DocWriteResult> {
  assertSpaceAccess(spaceId, "edit");
  if (options?.storage === "counted") {
    return writeDocWithRoom(spaceId, docPath, content, options);
  }
  // The Doc and its version: twice its bytes, less what goes because of
  // it: the source it replaces, and history pruning can remove once it is
  // written (see reclaimableAfterReplacementV2). People's files change by the
  // source alone.
  const sourceBytes = Buffer.byteLength(
    typeof content === "string" ? content : JSON.stringify(content)
  );
  const replacedSource = async () => {
    const file = await resolveDocFile(spaceId, sanitizeDocPath(docPath));
    return file ? (await stat(file.path)).size : 0;
  };
  return withStorageRoom(
    {
      adds: 2 * sourceBytes,
      files: sourceBytes,
      replacesFiles: replacedSource,
      replaces: async () => {
        const file = await resolveDocFile(spaceId, sanitizeDocPath(docPath));
        if (!file) return 0;
        const { reclaimableDocVersionBytesV2 } = await import(
          "./document-version-compatibility-v2.ts"
        );
        return (
          (await stat(file.path)).size +
          (await reclaimableDocVersionBytesV2(spaceId, docPath, "doc", {
            writesCheckpoint: options?.checkpoint === true,
          }))
        );
      },
    },
    () => writeDocWithRoom(spaceId, docPath, content, options)
  );
}

async function writeDocWithRoom(
  spaceId: string,
  docPath: string,
  content: unknown[] | string,
  options?: DocWriteOptions
): Promise<DocWriteResult> {
  const sanitizedDocPath = sanitizeDocPath(docPath);
  if (pathIsHidden(sanitizedDocPath)) {
    return {
      ok: false,
      storedAs: typeof content === "string" ? "md" : "json",
      error: HIDDEN_NAME_MESSAGE,
      errorCode: "HIDDEN_NAME",
    };
  }
  const pathError = options?.managedIdentity
    ? managedDocPathError(docPath)
    : null;
  if (pathError) {
    return {
      ok: false,
      storedAs:
        (await resolveDocFile(spaceId, sanitizedDocPath))?.format ??
        (typeof content === "string" ? "md" : "json"),
      error: pathError,
    };
  }
  const writeLocked = async (
    formatFenced: boolean
  ): Promise<DocWriteResult | typeof formatFenceRequired> => {
    const write = (versionDocumentId?: DocumentId) =>
      writeDocTransaction(
        spaceId,
        docPath,
        content,
        versionDocumentId ? { ...options, versionDocumentId } : options,
        formatFenced
      );

    // Managed writes admit through the format-neutral namespace while holding
    // the same lock as exact rename. Low-level filesystem and fixture writes
    // retain their historical opt-in behavior.
    if (options?.managedIdentity) {
      const {
        admitManagedDocumentWrite,
        ManagedDocumentAdmissionError,
      } = await import("./document-identity-admission.ts");
      try {
        return await admitManagedDocumentWrite({
          spaceId,
          path: docPath,
          family: "doc",
          transaction: (_path, admission) => write(admission?.documentId),
          newDocumentClaim: () => ({
            format: {
              id:
                typeof content === "string"
                  ? BUILTIN_DOCUMENT_FORMATS.markdown
                  : BUILTIN_DOCUMENT_FORMATS.richText,
              sourceVersion: 1,
            },
            source: {
              kind: "file",
              relativePath: `docs/${sanitizedDocPath}.${
                typeof content === "string" ? "md" : "json"
              }`,
            },
          }),
          committedClaim: (result) =>
            result !== formatFenceRequired && result.ok
              ? {
                  format: {
                    id:
                      result.storedAs === "md"
                        ? BUILTIN_DOCUMENT_FORMATS.markdown
                        : BUILTIN_DOCUMENT_FORMATS.richText,
                    sourceVersion: 1,
                  },
                  source: {
                    kind: "file",
                    relativePath: `docs/${sanitizedDocPath}.${result.storedAs}`,
                  },
                }
              : null,
        });
      } catch (error) {
        if (error instanceof ManagedDocumentAdmissionError) {
          return {
            ok: false,
            storedAs:
              (await resolveDocFile(spaceId, sanitizedDocPath))?.format ??
              (typeof content === "string" ? "md" : "json"),
            error: error.message,
            ...(error.code ? { errorCode: error.code } : {}),
          };
        }
        throw error;
      }
    }

    // Writes share the namespace lock with managed renames. This prevents both
    // creation after a move and an update racing the source file while it moves.
    return withDocPathLock(spaceId, () => write());
  };

  const result = await writeLocked(false);
  if (result !== formatFenceRequired) return result;
  const { DocFormatTransitionConflictError, yjsManager } =
    await import("./yjs-manager.ts");
  try {
    return await yjsManager.withDocFormatTransition(
      spaceId,
      sanitizedDocPath,
      async () => {
        const fencedResult = await writeLocked(true);
        if (fencedResult === formatFenceRequired) {
          throw new Error("document format transition fence was lost");
        }
        return fencedResult;
      }
    );
  } catch (error) {
    if (error instanceof DocFormatTransitionConflictError) {
      return {
        ok: false,
        storedAs: "md",
        error: "Document is already changing format. Try again.",
      };
    }
    throw error;
  }
}

async function writeDocTransaction(
  spaceId: string,
  docPath: string,
  content: unknown[] | string,
  options: DocWriteTransactionOptions | undefined,
  formatFenced: boolean
): Promise<DocWriteResult | typeof formatFenceRequired> {
  const sanitizedDocPath = sanitizeDocPath(docPath);
  // A Markdown-to-rich transition must freeze collaboration before the
  // namespace lock is held: draining a live room may itself persist via
  // writeDoc and therefore needs to acquire this lock.
  if (
    Array.isArray(content) &&
    (await resolveDocFile(spaceId, sanitizedDocPath))?.format === "md" &&
    !formatFenced
  ) {
    return formatFenceRequired;
  }

  // Suppress both possible storage paths for the complete canonical
  // write+provenance transaction. Callers cannot know which extension a write
  // will choose (or replace), and a watcher echo before provenance commits can
  // otherwise be misclassified as an external edit.
  const watchedPaths = [
    docFilePathMd(spaceId, sanitizedDocPath),
    docFilePathJson(spaceId, sanitizedDocPath),
  ];
  for (const path of watchedPaths) suppressPath(path);
  try {
    return await writeDocUnlocked(spaceId, docPath, content, options);
  } finally {
    for (const path of watchedPaths) {
      prepareSuppressedDocReplay(path, {
        spaceId,
        docPath: sanitizedDocPath,
      });
      unsuppressPath(path);
    }
  }
}

/**
 * Whether a Doc at `source` has left the revision a restore names: the
 * content revision its page loaded, or the revision a read of its source
 * gives (`md:sha256:…`). Null while it is still there or its own editing
 * room saved it since, else the revision it is at now, in the form the
 * restore named.
 */
async function docRestoreRevisionChanged(
  spaceId: string,
  docPath: string,
  expected: string,
  source: DocSourceRevision
): Promise<{ revision: string } | null> {
  const [{ docContentRevision }, { docRevisionId }] = await Promise.all([
    import("./document-content-revision.ts"),
    import("./doc-markdown-projection.ts"),
  ]);
  const read = docRevisionId(source);
  const page = docContentRevision({
    storedAs: source.relativePath.endsWith(".md") ? "md" : "json",
    sha256: source.sha256,
  });
  if (expected === read || expected === page) return null;
  // The restorer's own editing room saved since: their typing, or what the
  // room took in from others while they watched.
  const provenance = await getDocProvenance(spaceId, docPath);
  if (provenance?.source && EDITOR_SAVE_SOURCES.has(provenance.source)) return null;
  return { revision: /^(md|json):sha256:/.test(expected) ? read : page };
}

/** The sources a Doc's open editing room saves under (yjs-manager.ts). */
const EDITOR_SAVE_SOURCES = new Set(["browser-yjs", "browser-yjs-sync"]);

const DOC_RESTORE_REVISION_CHANGED =
  "This Doc changed since you opened it. Open it again, then restore from its new revision.";

export type DocVersionRestoreResult =
  | {
      ok: true;
      updatedAt: number;
      provenance: DocProvenance | undefined;
    }
  | {
      ok: false;
      error: string;
      errorCode: "NOT_FOUND" | "CONFLICT";
    }
  | {
      ok: false;
      error: string;
      errorCode: "REVISION_CHANGED";
      /** The revision the Doc is at now. */
      revision: string;
    };

export interface RestoreDocVersionOptions {
  expectedSourceRevision?: DocSourceRevision;
  /**
   * The revision the restorer loaded: the content revision the Doc's page
   * gives, or `md:sha256:…`. Checked once open editors have saved, under
   * the namespace lock; only a change someone else made since refuses it.
   */
  expectedRevision?: string;
  updatedBy?: string;
  source?: string;
  reason?: string;
  checkpointLabel?: string;
}

interface DocGenerationOwner {
  documentId: string;
  identity: "durable" | "provisional";
  path: string;
  format: { id: string; sourceVersion: number };
  source: { kind: "file" | "bundle"; relativePath: string };
}

type DocGenerationOwnerResult =
  | { ok: true; owner: DocGenerationOwner }
  | Extract<DocVersionRestoreResult, { ok: false }>;

/** Resolve one exact legacy Doc owner while the document namespace is held. */
async function resolveDocGenerationOwnerLocked(
  spaceId: string,
  requestedPath: string
): Promise<DocGenerationOwnerResult> {
  const analysis = analyzeDocumentPath(requestedPath);
  if (!analysis.safe || !analysis.comparisonKey) {
    return {
      ok: false,
      error: `Document path is not canonical: ${requestedPath}`,
      errorCode: "CONFLICT",
    };
  }
  // This stays dynamic because document inventory write locking depends on
  // store.ts. Restore invokes catalog discovery only after this module has
  // initialized, avoiding a store -> catalog -> inventory -> store cycle.
  const { buildDocumentCatalog } = await import("./document-catalog.ts");
  const { getWorkspaceRoot } = await import("./workspace.ts");
  const catalog = await buildDocumentCatalog({
    workspaceRoot: getWorkspaceRoot(),
    spaceId,
  });
  if (
    catalog.inventoryDiagnostics.some(
      (diagnostic) => diagnostic.severity === "error"
    )
  ) {
    return {
      ok: false,
      error:
        "Document versions cannot be restored until this Space's document conflicts are resolved",
      errorCode: "CONFLICT",
    };
  }
  const entry = catalog.entries.find((candidate) => {
    const key =
      candidate.kind === "conflict"
        ? candidate.pathKey
        : analyzeDocumentPath(candidate.descriptor.path).comparisonKey;
    return key === analysis.comparisonKey;
  });
  if (!entry) {
    return {
      ok: false,
      error: "Document not found",
      errorCode: "NOT_FOUND",
    };
  }
  if (entry.kind === "conflict") {
    return {
      ok: false,
      error: "This document path is ambiguous and cannot be restored",
      errorCode: "CONFLICT",
    };
  }
  if (entry.descriptor.path !== requestedPath) {
    return {
      ok: false,
      error: `Use the document's exact current path before restoring it: ${entry.descriptor.path}`,
      errorCode: "CONFLICT",
    };
  }
  if (
    entry.handle.storageProfile !==
      DOCUMENT_STORAGE_PROFILE_IDS.legacyDocFile ||
    entry.handle.diagnostics.some(
      (diagnostic) => diagnostic.severity === "error"
    )
  ) {
    return {
      ok: false,
      error: "This document cannot be safely restored",
      errorCode: "CONFLICT",
    };
  }
  return {
    ok: true,
    owner: {
      documentId: entry.handle.documentId,
      identity: entry.handle.identity,
      path: entry.descriptor.path,
      format: entry.descriptor.format,
      source: entry.handle.source,
    },
  };
}

function sameDocGenerationOwner(
  expected: DocGenerationOwner,
  current: DocGenerationOwner
): boolean {
  return (
    current.documentId === expected.documentId &&
    current.identity === expected.identity &&
    current.path === expected.path &&
    current.format.id === expected.format.id &&
    current.format.sourceVersion === expected.format.sourceVersion &&
    current.source.kind === expected.source.kind &&
    current.source.relativePath === expected.source.relativePath
  );
}

/** Replace one active Doc with a retained version as one generation change. */
/**
 * Restore a version, held so pruning at the storage limit leaves it be, with
 * room for it under the limit: the restored content and its version, a
 * checkpoint kept for good, less only the source it replaces.
 */
export async function restoreDocVersion(
  spaceId: string,
  docPath: string,
  versionId: string,
  options: RestoreDocVersionOptions = {}
): Promise<DocVersionRestoreResult> {
  return withVersionHeld(versionId, () =>
    withAdmittedRoom((admit) =>
      restoreDocVersionWithRoom(spaceId, docPath, versionId, options, admit)
    )
  );
}

async function restoreDocVersionWithRoom(
  spaceId: string,
  docPath: string,
  versionId: string,
  options: RestoreDocVersionOptions,
  admit: (bytes: number, options?: StorageAdmission) => void
): Promise<DocVersionRestoreResult> {
  const pathError = generationMutationPathError(docPath);
  if (pathError) {
    return { ok: false, error: pathError, errorCode: "CONFLICT" };
  }
  const ownerResult = await withDocPathLock(spaceId, () =>
    resolveDocGenerationOwnerLocked(spaceId, docPath)
  );
  if (!ownerResult.ok) return ownerResult;
  const owner = ownerResult.owner;
  return withDocGenerationLock(spaceId, owner.path, async () => {
    // Avoid disrupting an active editor for an obviously stale URL. The
    // authoritative source and version checks repeat after the Yjs drain while
    // the namespace is held.
    if (!(await resolveDocFile(spaceId, owner.path))) {
      return {
        ok: false,
        error: "Document not found",
        errorCode: "NOT_FOUND",
      };
    }
    const candidateVersion = await withVersionKeyLock(
      spaceId,
      "docs",
      owner.path,
      () => getDocVersion(spaceId, owner.path, versionId)
    );
    if (!candidateVersion) {
      return {
        ok: false,
        error: "Version not found",
        errorCode: "NOT_FOUND",
      };
    }

    const { DocFormatTransitionConflictError, yjsManager } =
      await import("./yjs-manager.ts");
    const { didDocumentLifecyclePreserveGeneration } =
      await import("./document-lifecycle-journal.ts");
    try {
      return await yjsManager.withDocGenerationTransition(
        spaceId,
        owner.path,
        () =>
          withDocPathLock(spaceId, async () => {
            const currentOwner = await resolveDocGenerationOwnerLocked(
              spaceId,
              docPath
            );
            if (!currentOwner.ok) return currentOwner;
            if (!sameDocGenerationOwner(owner, currentOwner.owner)) {
              return {
                ok: false,
                error: "Document changed while restoring",
                errorCode: "CONFLICT",
              };
            }
            const version = await withVersionKeyLock(
              spaceId,
              "docs",
              owner.path,
              () => getDocVersion(spaceId, owner.path, versionId)
            );
            if (!version) {
              return {
                ok: false,
                error: "Version not found",
                errorCode: "NOT_FOUND",
              };
            }
            const activeSource = await readDocSourceSnapshot(
              spaceId,
              owner.path
            );
            if (
              activeSource.result.error ||
              activeSource.result.data === null ||
              !activeSource.revision
            ) {
              return {
                ok: false,
                error:
                  activeSource.result.error ?? "Document changed while restoring",
                errorCode: "CONFLICT",
              };
            }
            // Checked under the namespace lock, after open editors saved,
            // so no write can land between the check and the restore. Only
            // a save its own editing room made since may move the Doc on.
            if (options.expectedRevision !== undefined) {
              const changed = await docRestoreRevisionChanged(
                spaceId,
                owner.path,
                options.expectedRevision,
                activeSource.revision
              );
              if (changed) {
                return {
                  ok: false,
                  error: DOC_RESTORE_REVISION_CHANGED,
                  errorCode: "REVISION_CHANGED",
                  revision: changed.revision,
                };
              }
            }
            if (
              options.expectedSourceRevision &&
              !sameDocSourceRevision(
                activeSource.revision,
                options.expectedSourceRevision
              )
            ) {
              return {
                ok: false,
                error: "Document changed while restoring",
                errorCode: "CONFLICT",
              };
            }

            const content = version.after.content;
            const restored = Buffer.byteLength(
              Array.isArray(content) ? JSON.stringify(content) : String(content ?? "")
            );
            const replaced =
              activeSource.bytes?.byteLength ??
              Buffer.byteLength(JSON.stringify(activeSource.result.data));
            // People's files change by the source alone; its version is history.
            admit(2 * restored - replaced, { files: restored - replaced });
            if (activeSource.result.storedAs === "json" || Array.isArray(content)) {
              // Fence the old browser cache before committing any restored
              // content. A failed metadata write must leave the source intact.
              await rotateDocCollaborationCacheEpoch(spaceId, owner.path);
            }
            const writeResult = await writeDocTransaction(
              spaceId,
              owner.path,
              Array.isArray(content) ? content : String(content ?? ""),
              {
                updatedBy: options.updatedBy ?? "user",
                source: options.source ?? "version-restore",
                reason: options.reason ?? `Restored version ${versionId}`,
                checkpoint: true,
                checkpointLabel:
                  options.checkpointLabel ?? "Restored Version",
                sourceRevision: activeSource.revision,
              },
              true
            );
            if (writeResult === formatFenceRequired) {
              throw new Error("document generation fence was lost");
            }
            if (!writeResult.ok) {
              return {
                ok: false,
                error: writeResult.error ?? "Write failed",
                errorCode: "CONFLICT",
              };
            }
            const statResult = await docStat(spaceId, owner.path);
            return {
              ok: true,
              provenance: await getDocProvenance(spaceId, owner.path),
              updatedAt: statResult?.updatedAt ?? Date.now(),
            };
          }),
        (result) => result.ok,
        didDocumentLifecyclePreserveGeneration
      );
    } catch (error) {
      if (error instanceof DocFormatTransitionConflictError) {
        return {
          ok: false,
          error: "Document is already changing. Try again.",
          errorCode: "CONFLICT",
        };
      }
      throw error;
    }
  });
}

/** The stored text of document content, as written to its file. */
function docFileText(content: unknown[] | string): string {
  return typeof content === "string" ? content : JSON.stringify(content, null, 2);
}

function committedRevision(
  spaceId: string,
  filePath: string,
  fileText: string
): DocSourceRevision {
  const bytes = Buffer.from(fileText, "utf8");
  return {
    relativePath: relative(spaceDir(spaceId), filePath).split(sep).join("/"),
    size: bytes.byteLength,
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
  };
}

async function writeDocUnlocked(
  spaceId: string,
  docPath: string,
  content: unknown[] | string,
  options: DocWriteTransactionOptions | undefined
): Promise<DocWriteResult> {
  const isMarkdownContent = typeof content === "string";
  const sanitizedDocPath = sanitizeDocPath(docPath);
  const resolved = await resolveDocFile(spaceId, sanitizedDocPath);
  // Reservation is a namespace invariant, not merely a creation guard. An
  // external sync may recreate a file at an old path; API/MCP writes must not
  // update that hidden file while reads still resolve the alias elsewhere.
  const aliasError = await docAliasReservationError(spaceId, sanitizedDocPath);
  if (aliasError) {
    return {
      ok: false,
      storedAs: resolved?.format ?? (isMarkdownContent ? "md" : "json"),
      error: aliasError,
    };
  }
  if (options?.createOnly && resolved) {
    return {
      ok: false,
      storedAs: resolved.format,
      error: "Document already exists.",
      errorCode: "SOURCE_CHANGED",
    };
  }
  const sourceSnapshot = resolved
    ? await readDocSourceSnapshot(spaceId, sanitizedDocPath)
    : null;
  const before = sourceSnapshot?.result ?? null;
  if (
    options?.sourceRevision &&
    !sameDocSourceRevision(sourceSnapshot?.revision, options.sourceRevision)
  ) {
    return {
      ok: false,
      storedAs: resolved?.format ?? (isMarkdownContent ? "md" : "json"),
      error: "Document changed while it was being updated. Try again.",
      errorCode: "SOURCE_CHANGED",
    };
  }
  const sourceChanged = async (): Promise<boolean> =>
    Boolean(
      options?.sourceRevision &&
        !(await docSourceRevisionIsCurrent(
          spaceId,
          sanitizedDocPath,
          options.sourceRevision
        ))
    );
  const staleSourceResult = (storedAs: DocFileFormat): DocWriteResult => ({
    ok: false,
    storedAs,
    error: "Document changed while it was being updated. Try again.",
    errorCode: "SOURCE_CHANGED",
  });
  const { prepareDocumentContent } = await import("./mermaid-document.ts");
  const prepared = await prepareDocumentContent(content, {
    validation: options?.mermaidValidation ?? "strict",
    repairEscapedFences: options?.repairEscapedMermaidFences,
  });
  content = prepared.content as unknown[] | string;
  const repairs = prepared.repairs;
  const captureSavedContent = (after: unknown): void => {
    if (currentAnalyticsContext() && !isAnalyticsMaintenance(options?.source, options?.updatedBy) && options?.recordVersion !== false && options?.source !== "browser-yjs-sync" &&
      (!before || stableHash(before.data) !== stableHash(after)) && (hasAuthoredContent(after) || (before && hasAuthoredContent(before.data)))) captureWorkSaved("document");
  };

  const finalizeWrite = async (
    storedAs: DocFileFormat,
    writtenContent: unknown[] | string,
    writtenText: string
  ): Promise<DocWriteResult> => {
    const after: DocReadResult = {
      data: writtenContent,
      format: storedAs === "md" ? "markdown" : "blocknote",
      storedAs,
      error: null,
    };
    let provenance: DocProvenance | undefined;
    const continued =
      options?.recordVersion !== false
        ? await continueEditingSession(
            spaceId,
            docPath,
            before,
            writtenContent,
            options
          )
        : null;
    if (continued) {
      provenance = continued;
      // A session's saves record no version; their comments still follow.
      await carryCommentsThrough(spaceId, docPath, before, after, undefined, continued);
    } else if (options?.recordVersion !== false) {
      provenance = await recordDocVersion(spaceId, docPath, before, after, {
        updatedBy: options?.updatedBy ?? "unknown",
        source: options?.source ?? "unknown",
        reason: options?.reason,
        checkpoint: options?.checkpoint,
        checkpointLabel: options?.checkpointLabel,
      }, {
        ...(options?.versionDocumentId
          ? { documentId: options.versionDocumentId }
          : {}),
        sourceBytes: {
          ...(sourceSnapshot?.bytes
            ? { before: sourceSnapshot.bytes }
            : {}),
          after: Buffer.from(writtenText, "utf8"),
        },
      });
    }
    notifyDocContentChanged(spaceId, docPath);
    captureSavedContent(after.data);
    return {
      ok: true,
      storedAs,
      repairs,
      revision: committedRevision(
        spaceId,
        storedAs === "md" ? docFilePathMd(spaceId, docPath) : docFilePathJson(spaceId, docPath),
        writtenText
      ),
      content: writtenContent,
      ...(provenance ? { provenance } : {}),
      ...(continued ? { versionPending: true } : {}),
    };
  };
  const unchangedResult = (storedAs: DocFileFormat): DocWriteResult => ({
    ok: true,
    storedAs,
    repairs,
    ...(sourceSnapshot?.revision ? { revision: sourceSnapshot.revision } : {}),
    ...(before?.data !== undefined && before?.data !== null
      ? { content: before.data as unknown[] | string }
      : {}),
  });

  if (isMarkdownContent) {
    // Agent is writing markdown
    if (resolved?.format === "json") {
      // Existing .json file: need to convert markdown to blocks and overwrite
      // But first check if the existing doc has lossy features
      const { isMarkdownSafe, markdownToBlocks } = await import("./markdown.ts");

      const existingContent = await Bun.file(resolved.path).text();
      const existingBlocks = JSON.parse(existingContent);
      const safety = isMarkdownSafe(existingBlocks);

      if (!safety.safe && !options?.force) {
        return {
          ok: false,
          storedAs: "json",
          error: `Document contains rich formatting (${safety.lossyFields.join(", ")}) that would be lost. Use force=true to overwrite, or pass edits to worktable_docs_write to change exact text.`,
          lossyFields: safety.lossyFields,
        };
      }

      // Convert markdown to blocks and write as .json. Parsed blocks carry no
      // ids, so unchanged blocks inherit theirs from the existing document.
      const blocks = await markdownToBlocks(content as string);
      await mkdir(dirname(resolved.path), { recursive: true });
      const preparedBlocks = await prepareBlocksCanonical(
        blocks,
        Array.isArray(before?.data) ? before.data : undefined
      );
      // Semantic no-op: nothing was written, so record no version and emit no
      // change event — an idempotent rewrite must not alter provenance.
      if (preparedBlocks.skipped) {
        if (await sourceChanged()) return staleSourceResult("json");
        return unchangedResult("json");
      }
      let staleSource = false;
      const markdownPath = docFilePathMd(spaceId, docPath);
      const convertedText = docFileText(preparedBlocks.content);
      await withWriteLock(resolved.path, async () => {
        staleSource = !(await atomicWriteAfterValidation(
          resolved.path,
          convertedText,
          async () => !(await sourceChanged()) && !existsSync(markdownPath)
        ));
      });
      if (staleSource) return staleSourceResult("json");
      return finalizeWrite("json", preparedBlocks.content, convertedText);
    }

    // No existing .json: write as .md
    const mdPath = docFilePathMd(spaceId, docPath);
    await mkdir(dirname(mdPath), { recursive: true });
    let staleSource = false;
    await withWriteLock(mdPath, async () => {
      const tmpPath = `${mdPath}.tmp`;
      await writeFile(tmpPath, content as string, "utf8");
      if (await sourceChanged()) {
        staleSource = true;
        await unlink(tmpPath).catch(() => undefined);
        return;
      }
      await rename(tmpPath, mdPath);
    });
    if (staleSource) return staleSourceResult("md");
    return finalizeWrite("md", content as string, content as string);
  }

  // BlockNote blocks: always write as .json, never over a plain file there.
  if (resolved?.format !== "json" && await plainJsonAt(spaceId, sanitizeDocPath(docPath))) {
    return {
      ok: false,
      storedAs: "json",
      error: `Another document already uses this path: ${sanitizeDocPath(docPath)}.json`,
    };
  }
  const jsonPath = docFilePathJson(spaceId, docPath);
  await mkdir(dirname(jsonPath), { recursive: true });
  const preparedBlocks = options?.canonical
    ? { skipped: false, content: content as unknown[] }
    : await prepareBlocksCanonical(
        content as unknown[],
        Array.isArray(before?.data) ? before.data : undefined
      );
  // Blocks the editor can't hold, kept raw when they could not be put in its
  // shape, would make a Doc that no reader opens.
  if (
    checkRichTextBlocks(preparedBlocks.content, RICH_TEXT_SOURCE_BUDGET) ===
    "not-blocks"
  ) {
    return {
      ok: false,
      storedAs: "json",
      error:
        richTextBlocksProblem(preparedBlocks.content, RICH_TEXT_SOURCE_BUDGET) ??
        "Doc content must be Doc blocks: each a block type the editor knows, with its props, content and children.",
    };
  }
  // Serialized once for the file, its version and its revision.
  let serialized: string | undefined;
  const fileText = (): string =>
    (serialized ??= docFileText(preparedBlocks.content));
  // The caller compared canonical blocks before taking the lock; if the file
  // already holds exactly these bytes, there is nothing to write.
  if (
    options?.canonical &&
    sourceSnapshot?.bytes &&
    Buffer.from(fileText(), "utf8").equals(sourceSnapshot.bytes)
  ) {
    preparedBlocks.skipped = true;
  }

  if (resolved?.format === "md") {
    const after: DocReadResult = {
      data: preparedBlocks.content,
      format: "blocknote",
      storedAs: "json",
      error: null,
    };
    const { transitionDurableDocumentFormatLocked } =
      await import("./document-lifecycle-journal.ts");
    const durable = await transitionDurableDocumentFormatLocked({
      spaceId,
      docPath: sanitizedDocPath,
      format: {
        id: "worktable.rich-text",
        sourceVersion: 1,
      },
      bytes: Buffer.from(fileText()),
      sourceRevision: sourceSnapshot?.revision,
      context: {
        updatedBy: options?.updatedBy ?? "unknown",
        source: options?.source ?? "unknown",
        ...(options?.reason ? { reason: options.reason } : {}),
      },
      onCommitted: async () => {
        if (options?.recordVersion === false) return;
        await recordDocVersion(spaceId, docPath, before, after, {
          updatedBy: options?.updatedBy ?? "unknown",
          source: options?.source ?? "unknown",
          reason: options?.reason,
          checkpoint: options?.checkpoint,
          checkpointLabel: options?.checkpointLabel,
        }, {
          ...(options?.versionDocumentId
            ? { documentId: options.versionDocumentId }
            : {}),
          sourceBytes: {
            ...(sourceSnapshot?.bytes
              ? { before: sourceSnapshot.bytes }
              : {}),
            after: Buffer.from(fileText(), "utf8"),
          },
        });
      },
    });
    if (durable.handled) {
      if (durable.error) {
        return { ok: false, storedAs: "md", error: durable.error };
      }
      notifyDocContentChanged(spaceId, docPath);
      captureSavedContent(after.data);
      return {
        ok: true,
        storedAs: "json",
        repairs,
        revision: committedRevision(spaceId, jsonPath, fileText()),
        content: preparedBlocks.content,
      };
    }
    if (
      sourceSnapshot?.revision &&
      !(await docSourceRevisionIsCurrent(
        spaceId,
        sanitizedDocPath,
        sourceSnapshot.revision
      ))
    ) {
      return {
        ok: false,
        storedAs: "md",
        error: "Document changed while it was being updated. Try again.",
        errorCode: "SOURCE_CHANGED",
      };
    }
  }

  // A Markdown source may be removed only for the verified provisional
  // Markdown-to-rich transition above. For every other write, a Markdown
  // endpoint here is a competing document and must be preserved.
  const mdPath = docFilePathMd(spaceId, docPath);
  if (resolved?.format === "md") {
    await unlink(mdPath);
  }

  // Semantic no-op: nothing was written, so record no version and emit no
  // change event — an idempotent rewrite must not alter provenance.
  if (preparedBlocks.skipped) {
    if (
      (resolved?.format === "json" && (await sourceChanged())) ||
      (resolved?.format !== "md" && existsSync(mdPath))
    ) {
      return staleSourceResult("json");
    }
    return unchangedResult("json");
  }
  let staleSource = false;
  await withWriteLock(jsonPath, async () => {
    staleSource = !(await atomicWriteAfterValidation(
      jsonPath,
      fileText(),
      async () =>
        !(
          (resolved?.format === "json" && (await sourceChanged())) ||
          (resolved?.format !== "md" && existsSync(mdPath))
        )
    ));
  });
  if (staleSource) return staleSourceResult("json");
  return finalizeWrite("json", preparedBlocks.content, fileText());
}

type DeleteDocResult = { error: string | null; notFound?: true };

interface DeleteDocObservation {
  sourceInode: string | null;
  documentIds: string[];
}

interface InFlightDocDelete {
  sourceInode: string | null;
  documentIds: Set<string>;
  promise: Promise<DeleteDocResult>;
}

const inFlightDocDeletes = new Map<string, Set<InFlightDocDelete>>();
const nextDocDeleteObservationWaiters = new Map<
  string,
  Set<() => void>
>();

/**
 * Exact observation barrier for concurrent-delete tests. It does not expose
 * or alter coalescing state; callers can use it only to know that the next
 * request has finished identifying the generation it observed.
 */
export function whenNextDocDeleteObservationForTests(
  spaceId: string,
  docPath: string
): Promise<void> {
  const key = `${spaceId}\0${sanitizeDocPath(docPath)}`;
  return new Promise((resolve) => {
    const waiters = nextDocDeleteObservationWaiters.get(key) ?? new Set();
    waiters.add(resolve);
    nextDocDeleteObservationWaiters.set(key, waiters);
  });
}

function reportDocDeleteObservation(spaceId: string, docPath: string): void {
  const key = `${spaceId}\0${docPath}`;
  const waiters = nextDocDeleteObservationWaiters.get(key);
  if (!waiters) return;
  nextDocDeleteObservationWaiters.delete(key);
  for (const resolve of waiters) resolve();
}

async function observedDocDeleteGeneration(
  spaceId: string,
  docPath: string
): Promise<DeleteDocObservation> {
  const { readDocumentInventory } =
    await import("./document-inventory.ts");
  const inventory = await readDocumentInventory(spaceId);
  const documentIds = [...inventory.entries.values()]
    .filter((entry) => entry.path === docPath)
    .map((entry) => entry.documentId)
    .sort();
  const source = await resolveDocFile(spaceId, docPath);
  if (source) {
    try {
      const info = lstatSync(source.path);
      if (info.isFile() && !info.isSymbolicLink()) {
        // Deletion moves this inode out of the canonical path. A source
        // recreated while the first request settles therefore receives a new
        // key and cannot inherit the retired generation's result.
        return {
          sourceInode: `${source.path}:${info.dev}:${info.ino}`,
          documentIds,
        };
      }
    } catch {
      // Admission will adjudicate the raced filesystem state under its lock.
    }
  }
  return { sourceInode: null, documentIds };
}

function sameObservedDeleteGeneration(
  pending: InFlightDocDelete,
  observed: DeleteDocObservation
): boolean {
  const sharesDocumentId = observed.documentIds.some((id) =>
    pending.documentIds.has(id)
  );
  if (observed.sourceInode) {
    return sharesDocumentId || pending.sourceInode === observed.sourceInode;
  }
  if (observed.documentIds.length > 0) return sharesDocumentId;
  // No canonical source and no durable identity means no later generation is
  // observable. It is safe to linearize this retry with the pending delete.
  return true;
}

async function deleteDocOnce(
  spaceId: string,
  docPath: string,
  pending: InFlightDocDelete
): Promise<DeleteDocResult> {
  assertSpaceAccess(spaceId, "edit");
  const {
    admitManagedDocumentWrite,
    ManagedDocumentAdmissionError,
  } = await import("./document-identity-admission.ts");
  try {
    // Give a provisional source its stable identity before the Yjs generation
    // drain. If an external unlink lands during that drain, the exact-delete
    // journal can retire the now-missing generation instead of leaving its
    // path-keyed history available to a later recreation.
    await admitManagedDocumentWrite({
      spaceId,
      path: docPath,
      family: "doc",
      transaction: async () => undefined,
      committedClaim: () => null,
      intent: "delete",
    });
  } catch (error) {
    if (error instanceof ManagedDocumentAdmissionError) {
      return { error: error.message };
    }
    throw error;
  }
  // Publish the identity materialized by the preflight before waiting for the
  // generation transition. A retry that arrives during that wait must join
  // this generation even if its canonical source has already disappeared.
  const materialized = await observedDocDeleteGeneration(spaceId, docPath);
  for (const id of materialized.documentIds) {
    pending.documentIds.add(id);
  }
  return withDocGenerationLock(spaceId, docPath, async () => {
    const { DocFormatTransitionConflictError, yjsManager } =
      await import("./yjs-manager.ts")
    const { didDocumentLifecyclePreserveGeneration } =
      await import("./document-lifecycle-journal.ts")
    try {
      return await yjsManager.withDocGenerationTransition(
        spaceId,
        docPath,
        async () => {
          try {
            return await admitManagedDocumentWrite({
              spaceId,
              path: docPath,
              family: "doc",
              transaction: async () => {
                // Admission may have just materialized a provisional source.
                // Bind late retries to that same stable generation before the
                // lifecycle journal begins moving its source.
                const observed = await observedDocDeleteGeneration(
                  spaceId,
                  docPath
                );
                for (const id of observed.documentIds) {
                  pending.documentIds.add(id);
                }
                return deleteDocLocked(spaceId, docPath);
              },
              committedClaim: () => null,
              intent: "delete",
            })
          } catch (error) {
            if (error instanceof ManagedDocumentAdmissionError) {
              return { error: error.message }
            }
            throw error
          }
        },
        (result) => result.error === null,
        didDocumentLifecyclePreserveGeneration
      )
    } catch (error) {
      if (error instanceof DocFormatTransitionConflictError) {
        return {
          error: "Document is already changing. Try again.",
        }
      }
      throw error
    }
  })
}

async function deleteDocObserved(
  spaceId: string,
  docPath: string
): Promise<DeleteDocResult> {
  const pathError = generationMutationPathError(docPath)
  if (pathError) return { error: pathError }
  const sanitizedDocPath = sanitizeDocPath(docPath)
  const observed = await observedDocDeleteGeneration(
    spaceId,
    sanitizedDocPath
  )
  reportDocDeleteObservation(spaceId, sanitizedDocPath)
  const key = `${spaceId}\0${sanitizedDocPath}`
  const active = inFlightDocDeletes.get(key)
  const matching = active
    ? [...active].filter((pending) =>
        sameObservedDeleteGeneration(pending, observed)
      )
    : []
  const existing =
    observed.sourceInode || observed.documentIds.length > 0
      ? matching[0]
      : matching.at(-1)
  if (existing) return existing.promise

  const pending = {
    sourceInode: observed.sourceInode,
    documentIds: new Set(observed.documentIds),
  } as InFlightDocDelete
  pending.promise = deleteDocOnce(spaceId, sanitizedDocPath, pending)
  const pendingForPath = active ?? new Set<InFlightDocDelete>()
  pendingForPath.add(pending)
  inFlightDocDeletes.set(key, pendingForPath)
  try {
    return await pending.promise
  } finally {
    pendingForPath.delete(pending)
    if (
      pendingForPath.size === 0 &&
      inFlightDocDeletes.get(key) === pendingForPath
    ) {
      inFlightDocDeletes.delete(key)
    }
  }
}

export async function deleteDoc(
  spaceId: string,
  docPath: string
): Promise<DeleteDocResult> {
  try {
    const result = await deleteDocObserved(spaceId, docPath)
    if (!result.error && !result.notFound) {
      // Named by its path alone: looking its title up first would read the
      // Space's documents ahead of a delete whose steps are ordered with care.
      const path = sanitizeDocPath(docPath)
      const { noteDocsDeleted } = await import("./document-activity.ts")
      noteDocsDeleted(spaceId, path, [path], { path })
    }
    return result
  } catch (error) {
    const { DocumentInventorySpaceNotFoundError } =
      await import("./document-inventory.ts")
    if (error instanceof DocumentInventorySpaceNotFoundError) {
      return { error: null, notFound: true }
    }
    throw error
  }
}

async function deleteDocLocked(
  spaceId: string,
  docPath: string
): Promise<{ error: string | null; notFound?: true }> {
  const sanitized = sanitizeDocPath(docPath);
  const { deleteDurableDocExactlyLocked } =
    await import("./document-lifecycle-journal.ts");
  const durable = await deleteDurableDocExactlyLocked(spaceId, sanitized);
  if (durable.error) return { error: durable.error };
  if (durable.handled) {
    notifyDocContentChanged(spaceId, sanitized);
    // Comments go with the Doc; what waited on them no longer does.
    void import("./pending-list.ts").then((list) => list.noteCommentsMoved(spaceId));
    return { error: null };
  }

  const aliasError = await docAliasReservationError(spaceId, sanitized);
  if (aliasError) return { error: aliasError };
  if (await resolveDocFile(spaceId, sanitized)) {
    return {
      error: "Document identity could not be prepared for safe deletion",
    };
  }
  return { error: null, notFound: true };
}

export async function docExists(spaceId: string, docPath: string): Promise<boolean> {
  return await resolveDocFile(spaceId, docPath) !== null;
}

export interface DocFileStat {
  updatedAt: number;
  format: DocFileFormat;
  /**
   * Changes whenever the file is replaced or rewritten. Includes the change
   * time, which tools that restore modification times cannot set back.
   */
  fingerprint: string;
}

async function statDocFile(
  file: string,
  format: DocFileFormat
): Promise<DocFileStat | null> {
  try {
    const s = await stat(file);
    return {
      updatedAt: s.mtimeMs,
      format,
      fingerprint: `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`,
    };
  } catch {
    return null;
  }
}

export async function docStat(
  spaceId: string,
  docPath: string
): Promise<DocFileStat | null> {
  const resolved = await resolveDocFile(spaceId, docPath);
  return resolved ? statDocFile(resolved.path, resolved.format) : null;
}

export async function renameDoc(
  spaceId: string,
  oldPath: string,
  newPath: string,
  opts?: {
    /** Internal compensation only: restore a move when alias persistence failed. */
    skipAliasChecks?: boolean;
  }
): Promise<{ error: string | null }> {
  const sanitizedOldPath = sanitizeDocPath(oldPath);
  const sanitizedNewPath = sanitizeDocPath(newPath);
  const resolved = await resolveDocFile(spaceId, sanitizedOldPath);
  if (!resolved) {
    return { error: `Doc not found: ${sanitizedOldPath}` };
  }
  if (pathIsHidden(sanitizedNewPath)) return { error: HIDDEN_NAME_MESSAGE };
  if (!opts?.skipAliasChecks) {
    const sourceAliasError = await docAliasReservationError(spaceId, sanitizedOldPath);
    if (sourceAliasError) return { error: sourceAliasError };
  }

  // Either source name taken counts, plain files included: a rename never
  // lands on a file.
  const newExists =
    existsSync(docFilePathJson(spaceId, sanitizedNewPath)) ||
    existsSync(docFilePathMd(spaceId, sanitizedNewPath));
  if (newExists) {
    return { error: `Target path already exists: ${sanitizedNewPath}` };
  }
  if (!opts?.skipAliasChecks) {
    const aliasError = await docAliasReservationError(spaceId, sanitizedNewPath);
    if (aliasError) return { error: aliasError };
  }

  // Preserve original format during rename
  const newFilePath = resolved.format === "md"
    ? docFilePathMd(spaceId, sanitizedNewPath)
    : docFilePathJson(spaceId, sanitizedNewPath);

  // Move the doc's version history (versions/<space>/docs/<path>/) FIRST, before
  // the file itself moves. If this step fails the doc has not yet been renamed,
  // so we never leave a successfully-renamed doc with orphaned history.
  const oldVersionDir = versionKeyDir(spaceId, "docs", sanitizedOldPath);
  const newVersionDir = versionKeyDir(spaceId, "docs", sanitizedNewPath);
  if (existsSync(oldVersionDir)) {
    if (existsSync(newVersionDir)) {
      return { error: `Target version history already exists: ${sanitizedNewPath}` };
    }
    await mkdir(dirname(newVersionDir), { recursive: true });
    await rename(oldVersionDir, newVersionDir);
    noteStorageChange(oldVersionDir);
    noteStorageChange(newVersionDir);
  }

  await mkdir(dirname(newFilePath), { recursive: true });
  await rename(resolved.path, newFilePath);

  await mutateDocMetaFile(spaceId, (meta) => {
    if (meta.docs[sanitizedOldPath]) {
      meta.docs[sanitizedNewPath] = meta.docs[sanitizedOldPath]!;
      delete meta.docs[sanitizedOldPath];
    }
  });

  // Manual sidebar order stores literal paths — migrate the exact entry here
  // so every rename caller (REST route, MCP tool) keeps the doc's dragged
  // position. Exact mapping only: a same-named folder's children do not move.
  await migrateDocOrderPaths(spaceId, [
    { from: sanitizedOldPath, to: sanitizedNewPath },
  ]);

  notifyDocContentChanged(spaceId, sanitizedOldPath);
  notifyDocContentChanged(spaceId, sanitizedNewPath);
  return { error: null };
}
