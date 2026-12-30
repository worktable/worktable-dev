// ============================================================
// Full-text search index for Worktable
// Indexes documents and records, archived ones included: a search leaves
// them out or takes them in when it runs. The common mode projects every
// authorized document format inertly; the legacy mode preserves the
// historical Doc-only result set for callers without documents:read.
// Entries are kept by search-store.ts.
// ============================================================

import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  assertSpaceAccess,
  canAccessSpace,
  canAccessWorktableThreads,
  readableSpaceIds,
  runWithoutTeamIdentity,
} from "./team-policy.ts";
import { readThread, threadsDir } from "./thread-store.ts";
import {
  docStat,
  getDocArchiveInfo,
  getSpaceArchiveInfo,
  listDocs,
  listSpaces,
  NOT_DOC_BLOCKS_ERROR,
  readDoc,
  readSpace,
  type DocReadResult,
} from "./store.ts";
import { listRecordCollections, listRecords, readRecord } from "./record-store.ts";
import { recordIndex, recordIndexEnabled } from "./record-index.ts";
import {
  DocumentSpaceNotFoundError,
  projectDocumentsForSearch,
  readDocumentCatalogSnapshot,
  type DocumentReadWithView,
} from "./document-query.ts";
import { analyzeDocumentPath } from "./document-path.ts";
import { canReuseDerived, type DerivedRevision } from "./derived-revision.ts";
import { onDocContentChanged } from "./content-events.ts";
import { onWorkspaceChange } from "./workspace-events.ts";
import {
  getMermaidSource,
  isCustomMermaidBlock,
  isSvgLanguage,
  markdownPlainText,
  svgPictureWords,
  recordTitleFieldKey,
  type DocumentFormatClaim,
  type RecordFile,
  type SearchKind,
  type SearchResult,
} from "@worktable/types";
import { logError } from "./debug-log.ts";
import {
  closeSearchStore,
  openVariantIndex,
  type DocEntry,
  type IndexEntry,
  type IndexHit,
  type ThreadEntry,
  type VariantIndex,
  entryArchived,
  WORKTABLE_THREADS,
} from "./search-store.ts";
import { foldWord, type NearWord } from "./search-words.ts";
import {
  threadArchivedFrom,
  threadLifetimeChoice,
  type FoundResult,
  type Thread,
  type ThreadLocation,
  type ThreadSearchResult,
} from "@worktable/types";

/**
 * The words searched for in place of misspelled ones that these results
 * show: a whole word where a result holds that word, a word start where
 * one holds a word beginning with it. The index's word list spans Spaces
 * a reader may not see, so a word is named only where a result shows it.
 */
export function shownCorrections(
  corrected: readonly NearWord[],
  results: readonly { title: string; excerpt?: string }[],
): string[] {
  if (corrected.length === 0) return [];
  const words = new Set<string>();
  for (const result of results) {
    for (const word of foldWord(`${result.title} ${result.excerpt ?? ""}`).split(/[^\p{L}\p{N}]+/u)) {
      if (word) words.add(word);
    }
  }
  const shown = corrected.filter((near) =>
    near.prefix ? [...words].some((word) => word.startsWith(near.text)) : words.has(near.text),
  );
  return [...new Set(shown.map((near) => near.text))];
}

export type DocumentSearchAccess = "legacy" | "common";

/** `titleKey` is the collection's title field (recordTitleFieldKey). */
export function recordTitle(record: RecordFile, collectionName: string, titleKey: string | null = null): string {
  const data = record.data as Record<string, unknown>;
  for (const key of [titleKey, "title", "name"]) {
    const candidate = key ? data[key] : undefined;
    if (typeof candidate === "string" && candidate.trim()) return candidate;
  }
  return `${collectionName}: ${record.id}`;
}

export function extractBlockNoteText(blocks: unknown[]): string {
  const parts: string[] = [];

  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;

    if (isCustomMermaidBlock(b)) {
      parts.push(getMermaidSource(b) ?? "");
    }

    const svg =
      b.type === "codeBlock" &&
      isSvgLanguage((b.props as Record<string, unknown> | undefined)?.language);
    if (Array.isArray(b.content)) {
      for (const inline of b.content) {
        if (inline && typeof inline === "object" && typeof (inline as Record<string, unknown>).text === "string") {
          const text = (inline as Record<string, unknown>).text as string;
          parts.push(svg ? svgPictureWords(text) : text);
        }
      }
    }

    if (Array.isArray(b.children)) {
      parts.push(extractBlockNoteText(b.children));
    }
  }

  return parts.join(" ");
}

/**
 * Drop the first top-level heading block (the one extractTitle reads) so the
 * body — indexed alongside the separately-boosted title field, and shown as
 * the excerpt under the title — does not repeat the title text.
 */
function withoutTitleHeading(blocks: unknown[]): unknown[] {
  const at = blocks.findIndex((b) => {
    if (!b || typeof b !== "object") return false;
    const block = b as Record<string, unknown>;
    if (block.type !== "heading" || !Array.isArray(block.content)) return false;
    return block.content.some(
      (inline) =>
        inline &&
        typeof inline === "object" &&
        typeof (inline as Record<string, unknown>).text === "string" &&
        ((inline as Record<string, unknown>).text as string).length > 0
    );
  });
  if (at === -1) return blocks;
  // Only the heading's own text is the title — blocks nested under it are
  // body content and must stay indexed.
  const heading = blocks[at] as Record<string, unknown>;
  const children = Array.isArray(heading.children) ? heading.children : [];
  return [...blocks.slice(0, at), ...children, ...blocks.slice(at + 1)];
}

export function extractTitle(blocks: unknown[], fallbackPath: string): string {
  for (const block of blocks) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "heading" && Array.isArray(b.content)) {
      const texts: string[] = [];
      for (const inline of b.content) {
        if (inline && typeof inline === "object" && typeof (inline as Record<string, unknown>).text === "string") {
          texts.push((inline as Record<string, unknown>).text as string);
        }
      }
      if (texts.length > 0) return texts.join(" ");
    }
  }

  const last = (fallbackPath.split("/").pop() ?? fallbackPath)
    .replace(/\.(json|md)$/i, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return last.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase());
}

export function extractMarkdownTitle(
  markdown: string,
  fallbackPath: string,
): string {
  return (
    markdown.match(/^#\s+(.+)/m)?.[1] ??
    fallbackPath.split("/").pop() ??
    fallbackPath
  );
}

/**
 * Readable one-line rendering of a record for excerpt display. The collection
 * name leads because it is part of the indexed body — a search can match on it
 * alone, and the excerpt must show why the record matched.
 */
function recordDisplayText(collectionName: string, data: unknown): string {
  let dataText: string;
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    dataText = typeof data === "string" ? data : JSON.stringify(data) ?? "";
  } else {
    dataText = Object.entries(data as Record<string, unknown>)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
      .join(" · ");
  }
  return dataText ? `${collectionName} · ${dataText}` : collectionName;
}

const EXCERPT_LENGTH = 160;
const EXCERPT_LEAD = 40;

/** Where any term first occurs in `text`, compared as the index folds words; -1 if none. */
function foldedMatch(text: string, terms: string[]): number {
  let folded = "";
  // The position in `text` of each code unit of `folded`.
  const from: number[] = [];
  for (let at = 0; at < text.length; ) {
    const letter = String.fromCodePoint(text.codePointAt(at)!);
    const own = foldWord(letter);
    for (let unit = 0; unit < own.length; unit += 1) from.push(at);
    folded += own;
    at += letter.length;
  }
  let found = -1;
  for (const term of terms) {
    const needle = foldWord(term.trim());
    if (!needle) continue;
    const at = folded.indexOf(needle);
    if (at !== -1 && (found === -1 || from[at]! < found)) found = from[at]!;
  }
  return found;
}

/**
 * Plain-text window around the first occurrence of any matched term.
 * Title-only matches (no term in the body) fall back to the body's start.
 */
export function makeExcerpt(body: string, terms: string[]): string | undefined {
  const text = body.replace(/\s+/g, " ").trim();
  if (!text) return undefined;

  const lower = text.toLowerCase();
  let matchAt = -1;
  for (const term of terms) {
    const needle = term.toLowerCase().trim();
    if (!needle) continue;
    const at = lower.indexOf(needle);
    if (at !== -1 && (matchAt === -1 || at < matchAt)) matchAt = at;
  }
  // The index matches words with accents removed ("cafe" finds "café"):
  // look again that way, in text that has any.
  if (matchAt === -1 && /[^ -~\s]/.test(text)) matchAt = foldedMatch(text, terms);

  let start = matchAt <= EXCERPT_LEAD ? 0 : matchAt - EXCERPT_LEAD;
  if (start > 0) {
    // Open on a word boundary, but never push the start past the match itself.
    const space = text.indexOf(" ", start);
    if (space !== -1 && space < matchAt) start = space + 1;
  }

  const end = Math.min(text.length, start + EXCERPT_LENGTH);
  let slice = text.slice(start, end);
  if (end < text.length) {
    // Close on a word boundary unless that would eat too much of the window.
    const lastSpace = slice.lastIndexOf(" ");
    if (lastSpace > EXCERPT_LENGTH * 0.6) slice = slice.slice(0, lastSpace);
  }

  const head = start > 0 ? "… " : "";
  const tail = start + slice.length < text.length ? " …" : "";
  return `${head}${slice}${tail}`;
}

// ── Incremental index ────────────────────────────────────────
//
// One index per variant: document access mode and whether records live in
// it. Archived documents and Spaces are in it too, marked, so a
// search with them and one without share one copy. Each variant is divided
// into Space segments. Change events mark a segment dirty, and document events also name
// the document. The next search that covers the Space re-checks its catalog
// and re-reads only documents whose revision changed or that an event named,
// replacing their entries in place. Space-scoped searches use the same index,
// filtered to the Space, and sync only that Space. An index kept on disk
// starts from the entries and revisions it stored, so after a restart a
// sync re-reads only what changed.

/** How long one sync holds a Space's lock while projecting. */
const PROJECTION_SLICE_MS = 250;
/** Sync rounds one search runs before serving the latest index. */
const MAX_SYNC_ROUNDS = 3;
/** Wait before a search re-reads documents that could not be read. */
const UNREADABLE_RETRY_MS = 30_000;

interface IndexedDocument extends DerivedRevision {
  id: string;
}

interface SpaceSegment {
  /** Indexed documents by path key. */
  documents: Map<string, IndexedDocument>;
  recordIds: string[];
  built: boolean;
  /** The Space is archived, as of the latest listing. */
  archivedSpace: boolean;
  /** A listing has said whether it is archived: false for a Space restored from disk until one has. */
  listed: boolean;
  dirty: boolean;
  recordsDirty: boolean;
  /** Document keys to re-read even when their revision looks unchanged. */
  forced: Set<string>;
  /** When to re-read documents that were temporarily unreadable. */
  retryAt: number | null;
  /** When to read again threads that could not be read; apart from documents'. */
  threadsRetryAt: number | null;
  syncing: Promise<void> | null;
  /** Indexed threads by id: the file revision read, and their messages' entries. */
  threads: Map<string, IndexedThread>;
  threadsDirty: boolean;
  /** Threads to re-read even when their file looks unchanged. */
  threadsForced: Set<string>;
  /**
   * Every thread file is listed at the next sync: the first after a start,
   * or after a change that named no thread. Otherwise a sync reads only the
   * threads events named.
   */
  threadsRescan: boolean;
}

interface IndexedThread extends DerivedRevision {
  ids: string[];
}

/** Only the index the app and agents search holds threads. */
function holdsThreads(variant: Pick<IndexVariant, "documentAccess">): boolean {
  return variant.documentAccess === "common";
}

interface IndexVariant {
  documentAccess: DocumentSearchAccess;
  includesRecords: boolean;
  index: VariantIndex;
  segments: Map<string, SpaceSegment>;
  spacesListed: boolean;
  listing: Promise<void> | null;
}

const variants = new Map<string, IndexVariant>();
let resetEpoch = 0;

/**
 * Where record hits come from. "index": the record index (SQLite FTS).
 * "building": the record index is building after a start or a format change,
 * which can take minutes; records are left out of search until it is ready
 * rather than read from every record file alongside the build. "files":
 * MiniSearch reads record files, for when the record index is switched off,
 * not started (a CLI or test process) or failed to build.
 */
type RecordSearchMode = "index" | "building" | "files";

let recordBuildWatch: { settled: boolean } | null = null;

function recordSearchMode(): RecordSearchMode {
  if (!recordIndexEnabled() || !recordIndex.isStarted()) {
    recordBuildWatch = null;
    return "files";
  }
  if (recordIndex.isReady()) return "index";
  if (!recordBuildWatch) {
    const watch = { settled: false };
    recordBuildWatch = watch;
    void recordIndex.whenReady().finally(() => {
      watch.settled = true;
    });
  }
  // A build that settled without becoming ready failed.
  return recordBuildWatch.settled ? "files" : "building";
}

function variantKey(
  documentAccess: DocumentSearchAccess,
  includesRecords: boolean,
): string {
  return JSON.stringify([documentAccess, includesRecords]);
}

function variantFor(
  documentAccess: DocumentSearchAccess,
  includesRecords: boolean,
): IndexVariant {
  const key = variantKey(documentAccess, includesRecords);
  let variant = variants.get(key);
  // A store closed or replaced (a start, a stop) leaves its variants behind.
  if (variant && !variant.index.current()) {
    retireVariant(key, variant);
    variant = undefined;
  }
  if (!variant) {
    // Records move to the record index once it is ready (or back, through its
    // kill switch). Keep one copy of the documents, not one per record mode.
    const other = variantKey(documentAccess, !includesRecords);
    const replaced = variants.get(other);
    if (replaced) retireVariant(other, replaced);
    const index = openVariantIndex(documentAccess, includesRecords);
    variant = {
      documentAccess,
      includesRecords,
      index,
      segments: new Map(),
      spacesListed: false,
      listing: null,
    };
    for (const stored of index.stored()) {
      let segment = variant.segments.get(stored.spaceId);
      if (!segment) {
        segment = newSegment(variant);
        variant.segments.set(stored.spaceId, segment);
      }
      if (stored.key === null) segment.recordIds.push(stored.id);
      else if (stored.key.startsWith(THREAD_KEY)) {
        const threadId = stored.key.slice(THREAD_KEY.length);
        const thread = segment.threads.get(threadId);
        if (thread) thread.ids.push(stored.id);
        else {
          segment.threads.set(threadId, {
            revision: stored.revision,
            readAt: stored.readAt,
            ids: [stored.id],
          });
        }
      } else segment.documents.set(stored.key, stored);
    }
    variants.set(key, variant);
  }
  return variant;
}

/**
 * A thread's entries are stored under this and its id. No document's key
 * can start with it: paths hold no NUL.
 */
const THREAD_KEY = "\0thread\0";

function newSegment(
  variant: Pick<IndexVariant, "documentAccess" | "includesRecords">,
): SpaceSegment {
  return {
    documents: new Map(),
    recordIds: [],
    built: false,
    archivedSpace: false,
    listed: false,
    dirty: true,
    recordsDirty: variant.includesRecords,
    forced: new Set(),
    retryAt: null,
    threadsRetryAt: null,
    syncing: null,
    threads: new Map(),
    threadsDirty: holdsThreads(variant),
    threadsForced: new Set(),
    threadsRescan: true,
  };
}

/** Stops a variant: its syncs stop at their next step, and write nothing. */
function retireVariant(key: string, variant: IndexVariant): void {
  if (variants.get(key) === variant) variants.delete(key);
  variant.index.retire();
  variant.segments.clear();
}

function documentKey(variant: IndexVariant, path: string): string {
  // Common candidates are keyed like the catalog groups them.
  return variant.documentAccess === "common"
    ? (analyzeDocumentPath(path).comparisonKey ?? path)
    : path;
}

function markSpace(spaceId: string, documentPath?: string): void {
  for (const variant of variants.values()) {
    const segment = variant.segments.get(spaceId);
    if (!segment) {
      variant.spacesListed = false;
      continue;
    }
    segment.dirty = true;
    if (documentPath !== undefined) {
      segment.forced.add(documentKey(variant, documentPath));
    }
  }
}

/** The segment a thread location's threads are kept in. */
function threadSegmentKey(location: ThreadLocation): string {
  return location.kind === "worktable" ? WORKTABLE_THREADS : location.spaceId;
}

function markThreads(key: string, threadId?: string): void {
  for (const variant of variants.values()) {
    if (!holdsThreads(variant)) continue;
    const segment = variant.segments.get(key);
    if (!segment) {
      variant.spacesListed = false;
      continue;
    }
    segment.threadsDirty = true;
    if (threadId !== undefined) segment.threadsForced.add(threadId);
    else segment.threadsRescan = true;
  }
}

function markRecords(spaceId?: string): void {
  for (const variant of variants.values()) {
    if (!variant.includesRecords) continue;
    if (spaceId === undefined) {
      for (const segment of variant.segments.values()) segment.recordsDirty = true;
      continue;
    }
    const segment = variant.segments.get(spaceId);
    if (segment) segment.recordsDirty = true;
    else variant.spacesListed = false;
  }
}

/**
 * Mark search content as changed. With a scope, only that Space is re-checked,
 * and a path names the document that changed. Without one, every Space is
 * re-checked. Either way, only documents whose revision changed are re-read.
 */
export function invalidateSearchIndex(scope?: {
  spaceId: string;
  path?: string;
}): void {
  if (scope) {
    markSpace(scope.spaceId, scope.path);
    return;
  }
  for (const variant of variants.values()) {
    variant.spacesListed = false;
    for (const segment of variant.segments.values()) {
      segment.dirty = true;
      segment.recordsDirty = variant.includesRecords;
    }
  }
}

// Call after a record mutation instead of invalidateSearchIndex(): when the
// record index serves record search, records are not in MiniSearch, so a
// record write must not re-check documents.
export function noteRecordMutated(): void {
  markRecords();
}

// Internal writes (REST PUT, Yjs persists) suppress their watcher events, so
// subscribe to the store's own change notifications as well as to workspace
// events, which carry external edits.
onDocContentChanged((spaceId, docPath) => {
  markSpace(spaceId, docPath);
});
onWorkspaceChange((event) => {
  switch (event.type) {
    case "doc":
      markSpace(event.spaceId, event.docPath);
      break;
    case "widget":
      markSpace(event.spaceId, event.widgetId);
      break;
    case "space":
      for (const variant of variants.values()) variant.spacesListed = false;
      markSpace(event.spaceId);
      break;
    case "docAliases":
    case "documentCorpus":
      markSpace(event.spaceId);
      break;
    case "record":
    case "recordCollection":
    case "recordCollectionReconcile":
      markRecords(event.spaceId);
      break;
    case "thread":
    case "threadCollectionReconcile": {
      const location = event.location ?? (event.spaceId ? { kind: "space" as const, spaceId: event.spaceId } : null);
      if (location) markThreads(threadSegmentKey(location), event.type === "thread" ? event.threadId : undefined);
      break;
    }
    case "workspaceReset":
      resetEpoch += 1;
      for (const [key, variant] of [...variants]) retireVariant(key, variant);
      // Another workspace's entries never answer: its file goes with its
      // derived output, and an index in memory goes here.
      closeSearchStore();
      recordBuildWatch = null;
      break;
  }
});

type SyncHook = (sync: { spaceId: string; documents: number }) => Promise<void>;
let rebuildHookForTests: SyncHook | null = null;

/** Observe each Space sync and how many documents it re-read. */
export function setSearchIndexRebuildHookForTests(hook: SyncHook | null): void {
  rebuildHookForTests = hook;
}

function dropEntry(variant: IndexVariant, id: string): void {
  variant.index.drop(id);
}

function retireSegment(variant: IndexVariant, spaceId: string, segment: SpaceSegment): void {
  // Kept until its entries are gone, so a failed removal is tried again.
  variant.index.batch(() => {
    for (const document of segment.documents.values()) dropEntry(variant, document.id);
    for (const id of segment.recordIds) dropEntry(variant, id);
    for (const thread of segment.threads.values()) {
      for (const id of thread.ids) dropEntry(variant, id);
    }
  });
  variant.segments.delete(spaceId);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * Searches waiting on a sync. Without one, a sync is background work: the
 * warm-up, or a build that outlived a search's time budget. Background work
 * projects in smaller slices and then pauses at least as long, so it takes at
 * most about half of the request loop.
 */
let waitingSearches = 0;
const BACKGROUND_SLICE_MS = 100;

function sliceMs(): number {
  return waitingSearches > 0 ? PROJECTION_SLICE_MS : BACKGROUND_SLICE_MS;
}

function betweenSlices(sliceTookMs: number): Promise<void> {
  if (waitingSearches > 0) return yieldToEventLoop();
  return new Promise((resolve) =>
    setTimeout(resolve, Math.max(BACKGROUND_SLICE_MS, sliceTookMs)),
  );
}

async function addRecordsToIndex(
  spaceId: string,
  entries: IndexEntry[],
  displayBodies: Map<string, string>,
): Promise<void> {
  for (const collection of await listRecordCollections(spaceId)) {
    for (const record of await listRecords(spaceId, collection.id, { includeArchived: false })) {
      const id = `record:${spaceId}:${collection.id}:${record.id}`;
      entries.push({
        id,
        spaceId,
        path: `${collection.id}/${record.id}`,
        type: "record",
        collectionId: collection.id,
        recordId: record.id,
        title: recordTitle(record, collection.name, recordTitleFieldKey(collection.schema)),
        body: `${collection.name} ${JSON.stringify(record.data)}`,
      });
      displayBodies.set(id, recordDisplayText(collection.name, record.data));
    }
  }
}

function legacyEntry(
  spaceId: string,
  docPath: string,
  result: DocReadResult,
): { entry: DocEntry; displayBody: string } | null {
  if (result.error || result.data === null) return null;

  let title: string;
  let body: string;
  let displayBody: string;

  if (result.storedAs === "md" && typeof result.data === "string") {
    const headingMatch = result.data.match(/^#\s+(.+)$/m);
    title = extractMarkdownTitle(result.data, docPath);
    // The title line renders separately in results; drop it from the body
    // so excerpts don't open by repeating it. The raw markdown stays the
    // INDEXED body — link/wiki-link targets must remain searchable — while
    // excerpts render from the stripped plain text.
    const bodyMd = headingMatch ? result.data.replace(/^#\s+.+$/m, "") : result.data;
    body = bodyMd;
    displayBody = markdownPlainText(bodyMd);
  } else if (Array.isArray(result.data)) {
    title = extractTitle(result.data, docPath);
    body = extractBlockNoteText(withoutTitleHeading(result.data));
    displayBody = body;
  } else {
    return null;
  }

  return {
    entry: { id: `doc:${spaceId}:${docPath}`, spaceId, path: docPath, type: "doc", title, body },
    displayBody,
  };
}

function commonProjectedBody(
  formatId: string | undefined,
  projectedText: string,
  title: string,
): string {
  if (formatId === "worktable.markdown") {
    return projectedText.replace(/^#\s+.+$/m, "");
  }
  if (formatId === "worktable.rich-text") {
    const paragraphs = projectedText.split("\n\n");
    const titleAt = paragraphs.findIndex((paragraph) => paragraph.trim() === title);
    if (titleAt !== -1) paragraphs.splice(titleAt, 1);
    return paragraphs.join("\n\n");
  }
  return projectedText;
}

function commonEntry(
  spaceId: string,
  { result, documentView }: DocumentReadWithView,
  view: "all" | "live" | "archived",
): { entry: DocEntry; displayBody: string; transient: boolean } {
  const document =
    result.kind === "document" ? result.document : result.conflict;
  const path =
    result.kind === "document"
      ? result.document.path
      : result.conflict.pathKey;
  const projection =
    result.kind === "document" && result.projection.kind === "text"
      ? result.projection
      : null;
  const format =
    result.kind === "document" ? result.document.format : undefined;
  const projectedTitle =
    format?.id === "worktable.markdown"
      ? projection
        ? extractMarkdownTitle(projection.text, path)
        : undefined
      : format?.id !== "worktable.html"
        ? projection?.headings[0]?.trim()
        : undefined;
  const title =
    projectedTitle ||
    (result.kind === "document"
      ? result.document.title
      : extractTitle([], path));
  const bodyText = commonProjectedBody(
    format?.id,
    projection?.text ?? "",
    title,
  );
  return {
    entry: {
      // A path with a view of its own for each kind of search has two entries.
      id: `doc:${spaceId}:${path}${view === "live" ? "\0live" : ""}`,
      spaceId,
      path,
      type: "doc",
      title,
      // Logical path remains searchable for metadata-only and conflict
      // entries. Content reaches the index only through bounded inert text
      // projectors, never through raw HTML or format-specific runtimes.
      body: `${path}\n${bodyText}`,
      documentKind: document.kind,
      ...(documentView ? { documentView } : {}),
      ...(format
        ? {
            formatId: format.id,
            sourceVersion: format.sourceVersion,
          }
        : {}),
      health: document.health,
      ...(result.kind === "document" && result.document.archiveOn
        ? { archiveOn: result.document.archiveOn }
        : {}),
      ...(view !== "all" ? { view } : {}),
      ...(result.kind === "document" && result.document.archived
        ? { archived: true as const }
        : {}),
    },
    displayBody:
      format?.id === "worktable.markdown"
        ? markdownPlainText(bodyText)
        : bodyText,
    // A projection that timed out or could not read its source is retried at
    // the next sync instead of being trusted until the document changes.
    transient:
      result.kind === "document" &&
      result.projection.kind === "metadata-only" &&
      result.projection.reason === "temporarily-unavailable",
  };
}

async function syncCommonDocuments(
  variant: IndexVariant,
  spaceId: string,
  segment: SpaceSegment,
  forced: ReadonlySet<string>,
): Promise<number> {
  // Revisions this sync projected. Each document is projected at most once
  // per sync, so continuous edits cannot keep a sync running.
  const projected = new Map<string, string>();
  for (;;) {
    const readAt = Date.now();
    const sliceStarted = performance.now();
    const pass = await projectDocumentsForSearch({
      spaceId,
      projectionMs: sliceMs(),
      shouldProject: (candidate) =>
        !projected.has(candidate.key) &&
        (forced.has(candidate.pathKey) ||
          !canReuseDerived(
            segment.documents.get(candidate.key),
            candidate.revision,
            candidate.updatedAt === undefined
              ? undefined
              : Date.parse(candidate.updatedAt),
          )),
    });
    if (variant.segments.get(spaceId) !== segment) return projected.size;
    // What the index holds changes once its writes commit: a failed write
    // leaves the documents to be read again.
    const changes: Array<[string, IndexedDocument | null]> = [];
    let unreadable = false;
    variant.index.batch(() => {
      for (const candidate of pass.candidates) {
        if (candidate.read === undefined) continue;
        const previous = segment.documents.get(candidate.key);
        if (candidate.read === null) {
          if (previous) dropEntry(variant, previous.id);
          changes.push([candidate.key, null]);
          continue;
        }
        const { entry, displayBody, transient } = commonEntry(
          spaceId,
          candidate.read,
          candidate.view,
        );
        if (previous && previous.id !== entry.id) dropEntry(variant, previous.id);
        const indexed = {
          id: entry.id,
          revision: transient ? "" : candidate.revision,
          readAt,
        };
        variant.index.put(entry, displayBody, { key: candidate.key, ...indexed });
        changes.push([candidate.key, indexed]);
        unreadable ||= transient;
      }
    });
    for (const candidate of pass.candidates) {
      if (candidate.read !== undefined) projected.set(candidate.key, candidate.revision);
    }
    for (const [key, document] of changes) {
      if (document) segment.documents.set(key, document);
      else segment.documents.delete(key);
    }
    if (unreadable) segment.retryAt = Date.now() + UNREADABLE_RETRY_MS;
    if (!pass.complete) {
      await betweenSlices(performance.now() - sliceStarted);
      continue;
    }

    const current = new Set<string>();
    for (const candidate of pass.candidates) {
      current.add(candidate.key);
      const revision = projected.get(candidate.key);
      if (revision !== undefined && revision !== candidate.revision) {
        // Changed again after an earlier slice projected it.
        segment.forced.add(candidate.pathKey);
        segment.dirty = true;
      }
    }
    pruneDocuments(variant, segment, current);
    return projected.size;
  }
}

/** Drops the documents a Space no longer lists, once their removal commits. */
function pruneDocuments(
  variant: IndexVariant,
  segment: SpaceSegment,
  current: ReadonlySet<string>,
): void {
  const gone = [...segment.documents].filter(([key]) => !current.has(key));
  if (gone.length === 0) return;
  variant.index.batch(() => {
    for (const [, document] of gone) dropEntry(variant, document.id);
  });
  for (const [key] of gone) segment.documents.delete(key);
}

async function syncLegacyDocuments(
  variant: IndexVariant,
  spaceId: string,
  segment: SpaceSegment,
  forced: ReadonlySet<string>,
): Promise<number> {
  const paths = await listDocs(spaceId);
  let reread = 0;
  for (const docPath of paths) {
    const readAt = Date.now();
    const stat = await docStat(spaceId, docPath);
    // The fingerprint holds ctime, which a restored file can't set back:
    // entries outlive a restart, and a file replaced meanwhile is read again.
    const revision = stat ? `${stat.format}:${stat.fingerprint}` : "";
    const previous = segment.documents.get(docPath);
    if (!forced.has(docPath) && canReuseDerived(previous, revision, stat?.updatedAt)) {
      continue;
    }
    reread += 1;
    const result = await readDoc(spaceId, docPath);
    const indexed = legacyEntry(spaceId, docPath, result);
    if (variant.segments.get(spaceId) !== segment) return reread;
    if (!indexed) {
      if (previous) dropEntry(variant, previous.id);
      segment.documents.delete(docPath);
      // JSON that isn't Doc blocks stays so until it changes.
      if (result.error && result.error !== NOT_DOC_BLOCKS_ERROR) {
        segment.retryAt = Date.now() + UNREADABLE_RETRY_MS;
      }
      continue;
    }
    variant.index.put(indexed.entry, indexed.displayBody, { key: docPath, revision, readAt });
    segment.documents.set(docPath, { id: indexed.entry.id, revision, readAt });
  }
  if (variant.segments.get(spaceId) !== segment) return reread;
  pruneDocuments(variant, segment, new Set(paths));
  return reread;
}

async function syncSegmentRecords(
  variant: IndexVariant,
  spaceId: string,
  segment: SpaceSegment,
): Promise<void> {
  const entries: IndexEntry[] = [];
  const displayBodies = new Map<string, string>();
  await addRecordsToIndex(spaceId, entries, displayBodies);
  if (variant.segments.get(spaceId) !== segment) return;
  const kept = new Set(entries.map((entry) => entry.id));
  variant.index.batch(() => {
    for (const id of segment.recordIds) if (!kept.has(id)) dropEntry(variant, id);
    for (const entry of entries) {
      variant.index.put(entry, displayBodies.get(entry.id) ?? "", {
        key: null,
        revision: "",
        readAt: 0,
      });
    }
  });
  segment.recordIds = [...kept];
}

/** Thread files are named by their id. */
const THREAD_FILE = /^(thr_[A-Za-z0-9_-]{12,})\.json$/;

/**
 * One entry for each message of a thread, under its title. A thread's
 * archive state follows the clock, so each entry keeps the time from which
 * the thread counts as archived until it next changes.
 */
function threadEntries(
  spaceId: string,
  thread: Thread,
): Array<{ entry: ThreadEntry; displayBody: string }> {
  const last = thread.messages.at(-1);
  const from = last
    ? threadArchivedFrom({ lastMessageAt: last.createdAt, lifetime: threadLifetimeChoice(thread) })
    : null;
  const authors = new Map(thread.identities.map((identity) => [identity.id, identity.name]));
  return thread.messages.map((message) => ({
    entry: {
      id: `thread:${spaceId}:${thread.id}:${message.id}`,
      spaceId,
      path: thread.id,
      type: "thread",
      threadId: thread.id,
      messageId: message.id,
      author: authors.get(message.authorIdentityId) ?? "",
      createdAt: message.createdAt,
      sequence: message.sequence,
      title: thread.title,
      body: message.body,
      ...(from !== null && Number.isFinite(from) ? { archivedFrom: from } : {}),
    },
    displayBody: markdownPlainText(message.body),
  }));
}

/**
 * Re-read the threads an event named, or with `rescan` every thread whose
 * file changed, and replace their messages' entries; drop the entries of
 * threads that are gone. Only a rescan lists the location's files.
 */
async function syncSegmentThreads(
  variant: IndexVariant,
  spaceId: string,
  segment: SpaceSegment,
  forced: ReadonlySet<string>,
  rescan: boolean,
): Promise<number> {
  const location: ThreadLocation =
    spaceId === WORKTABLE_THREADS ? { kind: "worktable" } : { kind: "space", spaceId };
  const dir = threadsDir(location);
  let names: string[];
  if (rescan) {
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      names = [];
    }
  } else {
    names = [...forced].map((threadId) => `${threadId}.json`);
  }
  const current = new Set<string>();
  const gone = new Set<string>();
  let reread = 0;
  for (const name of names) {
    const threadId = THREAD_FILE.exec(name)?.[1];
    if (!threadId) continue;
    const readAt = Date.now();
    const stats = await stat(join(dir, name)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") gone.add(threadId);
      return null;
    });
    if (!stats) {
      if (!gone.has(threadId)) {
        // There but not readable now: its entries stay, and it is tried
        // again after a pause.
        current.add(threadId);
        segment.threadsForced.add(threadId);
        segment.threadsRetryAt = Date.now() + UNREADABLE_RETRY_MS;
      }
      continue;
    }
    current.add(threadId);
    const revision = `${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.ino}`;
    const previous = segment.threads.get(threadId);
    if (!forced.has(threadId) && canReuseDerived(previous, revision, stats.mtimeMs)) continue;
    reread += 1;
    let entries: ReturnType<typeof threadEntries>;
    try {
      entries = threadEntries(spaceId, await readThread(location, threadId));
    } catch {
      // Not readable now: its entries stay as they were, and it is read
      // again after a pause, as an unreadable document is.
      reread -= 1;
      segment.threadsForced.add(threadId);
      segment.threadsRetryAt = Date.now() + UNREADABLE_RETRY_MS;
      continue;
    }
    if (variant.segments.get(spaceId) !== segment) return reread;
    const ids = entries.map(({ entry }) => entry.id);
    const kept = new Set(ids);
    variant.index.batch(() => {
      for (const id of previous?.ids ?? []) if (!kept.has(id)) dropEntry(variant, id);
      for (const { entry, displayBody } of entries) {
        variant.index.put(entry, displayBody, { key: `${THREAD_KEY}${threadId}`, revision, readAt });
      }
    });
    segment.threads.set(threadId, { revision, readAt, ids });
  }
  if (variant.segments.get(spaceId) !== segment) return reread;
  // A rescan drops every thread it didn't list; otherwise only named
  // threads whose file is gone.
  const dropped = [...segment.threads].filter(([threadId]) =>
    rescan ? !current.has(threadId) : gone.has(threadId),
  );
  if (dropped.length > 0) {
    variant.index.batch(() => {
      for (const [, thread] of dropped) for (const id of thread.ids) dropEntry(variant, id);
    });
    for (const [threadId] of dropped) segment.threads.delete(threadId);
  }
  return reread;
}

async function runSegmentSync(
  variant: IndexVariant,
  spaceId: string,
  segment: SpaceSegment,
): Promise<void> {
  // The Worktable's own threads have a segment with no documents or records.
  const space = spaceId !== WORKTABLE_THREADS;
  const syncDocuments = space && (segment.dirty || !segment.built || retryDue(segment));
  const syncRecords =
    space && variant.includesRecords && (segment.recordsDirty || !segment.built);
  const syncThreads =
    holdsThreads(variant) &&
    (segment.threadsDirty || !segment.built || threadsRetryDue(segment));
  const rescanThreads = syncThreads && (segment.threadsRescan || !segment.built);
  const forced = segment.forced;
  // Threads waiting to be read again stay marked until a sync reads them.
  const threadsForced = syncThreads ? segment.threadsForced : new Set<string>();
  // Marks made while this sync runs stay for the next one.
  segment.forced = new Set();
  if (syncThreads) {
    segment.threadsForced = new Set();
    segment.threadsRescan = false;
    segment.threadsDirty = false;
  }
  segment.dirty = false;
  segment.recordsDirty = false;
  if (syncDocuments) segment.retryAt = null;
  if (syncThreads) segment.threadsRetryAt = null;
  try {
    let documents = 0;
    if (syncDocuments) {
      documents =
        variant.documentAccess === "common"
          ? await syncCommonDocuments(variant, spaceId, segment, forced)
          : await syncLegacyDocuments(variant, spaceId, segment, forced);
    }
    if (syncRecords) await syncSegmentRecords(variant, spaceId, segment);
    if (syncThreads) {
      documents += await syncSegmentThreads(variant, spaceId, segment, threadsForced, rescanThreads);
    }
    segment.built = true;
    await rebuildHookForTests?.({ spaceId, documents });
  } catch (error) {
    segment.dirty ||= syncDocuments;
    segment.recordsDirty ||= syncRecords;
    segment.threadsDirty ||= syncThreads;
    segment.threadsRescan ||= rescanThreads;
    for (const key of forced) segment.forced.add(key);
    for (const threadId of threadsForced) segment.threadsForced.add(threadId);
    if (error instanceof DocumentSpaceNotFoundError) {
      // Deleted while syncing: the next listing retires the segment.
      variant.spacesListed = false;
      return;
    }
    throw error;
  }
}

function syncSegment(
  variant: IndexVariant,
  spaceId: string,
  segment: SpaceSegment,
): Promise<void> {
  if (!segment.syncing) {
    const syncing = runSegmentSync(variant, spaceId, segment);
    segment.syncing = syncing;
    void syncing
      .finally(() => {
        if (segment.syncing === syncing) segment.syncing = null;
      })
      .catch(() => undefined);
  }
  return segment.syncing;
}

function listVariantSpaces(variant: IndexVariant): Promise<void> {
  if (!variant.listing) {
    const listing = (async () => {
      // A Space event during the listing clears this again.
      variant.spacesListed = true;
      try {
        const listed = await listSpaces();
        const archived = new Map(
          listed.map((space) => [space.id, Boolean(getSpaceArchiveInfo(space))]),
        );
        // The Worktable's own threads are listed along with the Spaces.
        if (holdsThreads(variant)) archived.set(WORKTABLE_THREADS, false);
        for (const [spaceId, segment] of variant.segments) {
          if (!archived.has(spaceId)) retireSegment(variant, spaceId, segment);
        }
        for (const spaceId of [...archived.keys()].sort()) {
          const archivedSpace = archived.get(spaceId) === true;
          const existing = variant.segments.get(spaceId);
          if (existing) {
            existing.archivedSpace = archivedSpace;
            existing.listed = true;
            continue;
          }
          variant.segments.set(spaceId, {
            ...newSegment(variant),
            archivedSpace,
            listed: true,
          });
        }
      } catch (error) {
        variant.spacesListed = false;
        throw error;
      }
    })();
    variant.listing = listing;
    void listing
      .finally(() => {
        if (variant.listing === listing) variant.listing = null;
      })
      .catch(() => undefined);
  }
  return variant.listing;
}

// A document that timed out or could not be read is retried after a pause,
// not trusted until the document next changes, nor re-read on every search.
function retryDue(segment: SpaceSegment): boolean {
  return segment.retryAt !== null && Date.now() >= segment.retryAt;
}

// The same for threads, on their own clock.
function threadsRetryDue(segment: SpaceSegment): boolean {
  return segment.threadsRetryAt !== null && Date.now() >= segment.threadsRetryAt;
}

function segmentNeedsSync(segment: SpaceSegment): boolean {
  return (
    !segment.built ||
    segment.dirty ||
    segment.recordsDirty ||
    segment.threadsDirty ||
    retryDue(segment) ||
    threadsRetryDue(segment) ||
    segment.syncing !== null
  );
}

function segmentsInScope(
  variant: IndexVariant,
  spaceId: string | undefined,
): Array<[string, SpaceSegment]> {
  if (spaceId === undefined) return [...variant.segments];
  const segment = variant.segments.get(spaceId);
  return segment ? [[spaceId, segment]] : [];
}

async function freshVariant(
  documentAccess: DocumentSearchAccess,
  includesRecords: boolean,
  spaceId: string | undefined,
): Promise<IndexVariant> {
  for (let round = 1; ; round += 1) {
    const epoch = resetEpoch;
    const variant = variantFor(documentAccess, includesRecords);
    // Another search may be listing; its segments are not there yet.
    if (!variant.spacesListed || variant.listing) {
      await listVariantSpaces(variant);
    }
    for (const [id, segment] of segmentsInScope(variant, spaceId)) {
      if (segmentNeedsSync(segment)) await syncSegment(variant, id, segment);
    }
    // A workspace reset retired this index: never answer from another
    // workspace's content.
    if (resetEpoch !== epoch) continue;
    const pending =
      !variant.spacesListed ||
      segmentsInScope(variant, spaceId).some(([, segment]) =>
        segmentNeedsSync(segment),
      );
    if (!pending) return variant;
    // Continuous edits must not hold a search hostage: after a few rounds,
    // answer from the index as of the latest sync.
    if (round >= MAX_SYNC_ROUNDS) return variant;
  }
}

// ── Warm-up after start ──────────────────────────────────────

/** Quiet time before the warm-up starts, and the latest it waits. */
const WARMUP_IDLE_MS = 3_000;
const WARMUP_LATEST_MS = 30_000;
/** The process counts as quiet below this share of one core. */
const WARMUP_QUIET_CPU = 0.05;

/**
 * Build the index the app and agents search (common documents), one Space at
 * a time, as background work: small slices with pauses
 * between them. A search that arrives meanwhile joins the Space being synced.
 * Spaces created or changed while it runs are picked up by another pass, up to
 * the rounds a search would wait for.
 */
export async function warmSearchIndex(stopped: () => boolean = () => false): Promise<void> {
  for (let round = 1; round <= MAX_SYNC_ROUNDS; round += 1) {
    const variant = variantFor("common", recordSearchMode() === "files");
    if (!variant.spacesListed || variant.listing) await listVariantSpaces(variant);
    let synced = false;
    for (const [id, segment] of [...variant.segments]) {
      if (stopped()) return;
      if (!segmentNeedsSync(segment)) continue;
      const started = performance.now();
      await syncSegment(variant, id, segment);
      synced = true;
      await betweenSlices(performance.now() - started);
    }
    if (!synced && variant.spacesListed) return;
  }
}

/**
 * Warm the index in the background once the process has been quiet for a
 * few seconds, or 30 s after start, so the first search after a start or a
 * Cloud wake does not wait for the whole build. While the record index is
 * building, the warm-up waits for it rather than compete with it. The
 * returned stop function settles once a Space sync under way has finished.
 */
export function startSearchWarmup(): () => Promise<void> {
  const startedAt = Date.now();
  let quietSince = startedAt;
  let lastCheck = startedAt;
  let lastCpu = process.cpuUsage();
  let stopped = false;
  let warming: Promise<void> = Promise.resolve();
  const timer = setInterval(() => {
    const now = Date.now();
    const cpu = process.cpuUsage();
    const usedMs = (cpu.user - lastCpu.user + cpu.system - lastCpu.system) / 1000;
    if (usedMs > WARMUP_QUIET_CPU * (now - lastCheck)) quietSince = now;
    lastCpu = cpu;
    lastCheck = now;
    if (now - quietSince < WARMUP_IDLE_MS && now - startedAt < WARMUP_LATEST_MS) {
      return;
    }
    if (recordSearchMode() === "building") return;
    clearInterval(timer);
    warming = warmSearchIndex(() => stopped).catch((error: unknown) => {
      console.warn(
        "[search] warm-up stopped:",
        logError(error),
      );
    });
  }, 1_000);
  timer.unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
    return warming;
  };
}

// ── Search ───────────────────────────────────────────────────

/** How long a search waits for the index before answering from what it has. */
const SEARCH_WAIT_MS = 3_000;
let searchWaitMs = SEARCH_WAIT_MS;

export function setSearchWaitForTests(ms: number | null): void {
  searchWaitMs = ms ?? SEARCH_WAIT_MS;
}

/**
 * The index for a search, waiting at most `searchWaitMs` for its syncs. A
 * cold build, such as after a start, can take much longer; the search then
 * answers from what is indexed so far while the build continues.
 */
async function indexForSearch(
  documentAccess: DocumentSearchAccess,
  includesRecords: boolean,
  spaceId: string | undefined,
): Promise<{ variant: IndexVariant; complete: boolean }> {
  const syncing = freshVariant(documentAccess, includesRecords, spaceId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  waitingSearches += 1;
  try {
    const fresh = await Promise.race([
      syncing,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), searchWaitMs);
      }),
    ]);
    if (fresh) return { variant: fresh, complete: true };
  } finally {
    clearTimeout(timer);
    waitingSearches -= 1;
  }
  syncing.catch((error: unknown) => {
    console.warn(
      "[search] background build stopped:",
      logError(error),
    );
  });
  return {
    variant: variantFor(documentAccess, includesRecords),
    complete: false,
  };
}

export async function search(
  query: string,
  opts?: Parameters<typeof searchWithStatus>[1],
): Promise<SearchResult[]> {
  // Docs and Records: callers here read them as such.
  return (await searchWithStatus(query, opts)).results.filter(
    (result): result is SearchResult => result.type !== "thread",
  );
}

/**
 * Search, saying whether the answer is complete: false while the index or
 * the record index is still building, when more matches may exist.
 */
export async function searchWithStatus(
  query: string,
  opts?: {
    spaceId?: string;
    searchBlocks?: boolean;
    maxResults?: number;
    includeArchived?: boolean;
    /**
     * With includeArchived: mark each archived result and put them after the
     * rest, each part in its own order of relevance.
     */
    archivedLast?: boolean;
    /** Only results of these kinds. */
    kinds?: readonly SearchKind[];
    /** Select only after caller authorization; common projection needs documents:read. */
    documentAccess?: DocumentSearchAccess;
    /**
     * The caller may read threads (threads:read): their messages are
     * searched too, with common documents.
     */
    includeThreads?: boolean;
    /** Search the messages of this thread in the named Space or the whole Worktable. */
    threadId?: string;
  }
): Promise<{
  results: FoundResult[];
  complete: boolean;
  /** Words searched for in place of misspelled ones; see shownCorrections. */
  corrected: NearWord[];
}> {
  if (opts?.spaceId) assertSpaceAccess(opts.spaceId);
  const allowedSpaces = readableSpaceIds() ?? undefined;
  // Snapshot the record-search mode once per call: MiniSearch is built for
  // this mode and the record-hit append below uses the same decision, so a
  // mode flip mid-call (record index becoming ready) can't serve records
  // from both engines in one response.
  const recordMode = recordSearchMode();
  const recordsViaIndex = recordMode === "index";
  const maxResults = opts?.maxResults ?? 50;
  const includeArchived = opts?.includeArchived ?? false;
  const documentAccess = opts?.documentAccess ?? "legacy";
  const threadId = opts?.threadId;
  const kinds = threadId
    ? new Set<SearchKind>(["thread"])
    : opts?.kinds && opts.kinds.length > 0 ? new Set(opts.kinds) : null;
  const includeThreads = opts?.includeThreads === true && documentAccess === "common";
  // Thread archive states follow the clock: one time decides them all.
  const now = Date.now();
  const {
    variant: { index, segments },
    complete: indexComplete,
  } = await runWithoutTeamIdentity(() => indexForSearch(
    documentAccess,
    recordMode === "files",
    opts?.spaceId,
  ));
  const inArchivedSpace = (spaceId: string) =>
    segments.get(spaceId)?.archivedSpace === true;

  // Many hits share a Space: each Space is read once per search.
  const spaces = new Map<string, ReturnType<typeof readSpace>>();
  const spaceOf = (spaceId: string) => {
    let reading = spaces.get(spaceId);
    if (!reading) {
      reading = readSpace(spaceId);
      spaces.set(spaceId, reading);
    }
    return reading;
  };

  // An index that answered before its sync finished can still hold a Doc
  // deleted since: each common Doc hit is checked against its Space's
  // catalog snapshot, read once per Space. A complete index needs no check.
  const listed = new Map<string, Promise<ReadonlySet<string>>>();
  const stillListed = (entry: DocEntry): Promise<boolean> => {
    let paths = listed.get(entry.spaceId);
    if (!paths) {
      paths = readDocumentCatalogSnapshot(entry.spaceId).then(
        (catalog) =>
          new Set(
            catalog.entries.map((item) =>
              item.kind === "document" ? item.descriptor.path : item.pathKey,
            ),
          ),
        () => new Set<string>(),
      );
      listed.set(entry.spaceId, paths);
    }
    return paths.then((known) => known.has(entry.path));
  };

  const ask = (limit: number) => index.search(query, {
    ...(threadId
      ? {
          thread: { id: threadId, key: THREAD_KEY + threadId },
          spaceId: opts?.spaceId ?? WORKTABLE_THREADS,
        }
      : opts?.spaceId ? { spaceId: opts.spaceId } : {}),
    now,
    accept: (facts) => {
      if (facts.type === "thread") {
        if (!includeThreads) return false;
        const readable =
          facts.spaceId === WORKTABLE_THREADS
            ? canAccessWorktableThreads("read")
            : canAccessSpace(facts.spaceId);
        if (!readable || (kinds && !kinds.has("thread"))) return false;
        return includeArchived || (!facts.archived && !inArchivedSpace(facts.spaceId));
      }
      if (!canAccessSpace(facts.spaceId)) return false;
      if (kinds && !kinds.has(facts.kind)) return false;
      if (facts.type === "doc" && documentAccess === "common") {
        // Each kind of search has its own view of a path that archived and
        // current documents both claim.
        if (facts.view === (includeArchived ? "live" : "archived")) return false;
      }
      if (!includeArchived && inArchivedSpace(facts.spaceId)) return false;
      return true;
    },
    ...(opts?.archivedLast
      ? {
          archivedLast: {
            spaces: new Set(
              [...segments].filter(([, segment]) => segment.archivedSpace).map(([id]) => id),
            ),
          },
        }
      : {}),
    limit,
  });

  const eligible = async (hits: IndexHit[]): Promise<IndexHit[]> => {
    const filtered: IndexHit[] = [];
    // Outside a thread, keep just its best matching message.
    const threadsFound = new Set<string>();
    for (const hit of hits) {
      const entry = hit.entry;
      if (!threadId && entry.type === "thread") {
        const key = `${entry.spaceId}:${entry.threadId}`;
        if (threadsFound.has(key)) continue;
        threadsFound.add(key);
      }
      if (
        !indexComplete &&
        entry.type === "doc" &&
        documentAccess === "common" &&
        !(await stillListed(entry))
      ) {
        continue;
      }
      if (includeArchived) {
        filtered.push(hit);
        continue;
      }

      if (entry.type === "thread" && entry.spaceId === WORKTABLE_THREADS) {
        filtered.push(hit);
        continue;
      }
      if ((entry.type === "doc" && documentAccess === "common") || entry.type === "thread") {
        // Archived documents and Spaces were left out before ranking, once
        // the Spaces are listed; before that, the Space is read.
        const segment = segments.get(entry.spaceId);
        if (segment?.listed !== true) {
          const { data: space } = await spaceOf(entry.spaceId);
          if (!space || getSpaceArchiveInfo(space)) continue;
        } else if (segment.archivedSpace) {
          // Listed as archived since the index was asked.
          continue;
        }
        filtered.push(hit);
        continue;
      }
      const { data: space } = await spaceOf(entry.spaceId);
      if (!space || getSpaceArchiveInfo(space)) continue;

      if (entry.type === "record") {
        // Re-check live state at query time — the index can be stale — so records
        // archived or deleted since the last rebuild don't linger in results. This
        // mirrors the doc archive re-check below.
        const { data: record } = await readRecord(entry.spaceId, entry.collectionId, entry.recordId);
        if (record && !record.archive) filtered.push(hit);
        continue;
      }

      const archived = await getDocArchiveInfo(entry.spaceId, entry.path);
      if (!archived) filtered.push(hit);
    }
    return filtered;
  };

  const isArchived = (entry: IndexEntry) =>
    entryArchived(entry, now) || inArchivedSpace(entry.spaceId);
  // The checks above rarely leave a hit out (a document deleted while the
  // index catches up, an archived legacy Doc), so the index is asked for a
  // few more than the limit, and for more again when they left too few.
  // Archived hits only fill what current ones leave.
  let limit = maxResults + 25;
  let asked = ask(limit);
  let filtered = await eligible(asked.hits);
  for (;;) {
    const current = opts?.archivedLast
      ? filtered.filter((hit) => !isArchived(hit.entry)).length
      : filtered.length;
    if (current >= maxResults) break;
    const archived = filtered.length - current;
    const short = asked.more.current || (asked.more.archived && archived < maxResults - current);
    if (!short) break;
    limit *= 4;
    asked = ask(limit);
    filtered = await eligible(asked.hits);
  }
  const { corrected } = asked;
  // In the app's order, current and archived work are each ranked up to the
  // limit, and the limit is applied once records have joined them, so
  // archived matches never crowd current Docs or Records out.
  const docHits = opts?.archivedLast
    ? [
        ...filtered
          .filter((hit) => !isArchived(hit.entry))
          .slice(0, maxResults),
        ...filtered
          .filter((hit) => isArchived(hit.entry))
          .slice(0, maxResults),
      ]
    : filtered.slice(0, maxResults);
  const results: FoundResult[] = docHits.map(({ entry, score, terms, displayBody }): FoundResult => {
    const excerpt = makeExcerpt(displayBody, terms);
    if (entry.type === "thread") {
      const thread: ThreadSearchResult = {
        type: "thread",
        location:
          entry.spaceId === WORKTABLE_THREADS
            ? { kind: "worktable" }
            : { kind: "space", spaceId: entry.spaceId },
        ...(entry.spaceId === WORKTABLE_THREADS ? {} : { spaceId: entry.spaceId }),
        threadId: entry.threadId,
        messageId: entry.messageId,
        sequence: entry.sequence,
        ...(threadId ? { author: entry.author, createdAt: entry.createdAt } : {}),
        title: entry.title,
        score,
        ...(excerpt !== undefined ? { excerpt } : {}),
        ...(opts?.archivedLast && isArchived(entry) ? { archived: true as const } : {}),
      };
      return thread;
    }
    return {
      spaceId: entry.spaceId,
      type: entry.type,
      path: entry.path,
      title: entry.title,
      score,
      ...(entry.type === "doc" && entry.documentKind
        ? {
            documentKind: entry.documentKind,
            ...(entry.documentView
              ? { documentView: entry.documentView }
              : {}),
            ...(entry.formatId && entry.sourceVersion
              ? {
                  format: {
                    id: entry.formatId,
                    sourceVersion: entry.sourceVersion,
                  } as DocumentFormatClaim,
                }
              : {}),
            ...(entry.health ? { health: entry.health } : {}),
            ...(entry.archiveOn ? { archiveOn: entry.archiveOn } : {}),
          }
        : {}),
      ...(excerpt !== undefined ? { excerpt } : {}),
      ...(entry.type === "record" ? { collectionId: entry.collectionId, recordId: entry.recordId } : {}),
      ...(opts?.archivedLast && isArchived(entry) ? { archived: true as const } : {}),
    };
  });

  // Record hits come from the record index (FTS5) when it is active; MiniSearch
  // holds docs only in that mode. Appended after doc hits with positional
  // scores — record and doc relevance scores are not comparable across engines.
  if (recordsViaIndex && (!kinds || kinds.has("record"))) {
    // The space scope is applied inside the query (before its LIMIT), so a
    // scoped search can't lose in-space hits to other spaces' matches. The
    // same holds for archived Spaces: a search without them asks only current
    // Spaces, and one that puts them last asks current and archived Spaces
    // apart, so archived matches never take current ones' places.
    const spacesWhere = (archived: boolean): string[] =>
      [...segments]
        .filter(
          ([spaceId, segment]) =>
            spaceId !== WORKTABLE_THREADS &&
            segment.archivedSpace === archived &&
            (!allowedSpaces || allowedSpaces.includes(spaceId)),
        )
        .map(([spaceId]) => spaceId);
    // Until the index has listed the Spaces, every readable Space is asked
    // and archived ones are told apart per hit below.
    const scopes: Array<readonly string[] | undefined> =
      segments.size === 0
        ? [allowedSpaces ?? undefined]
        : opts?.archivedLast
          ? [spacesWhere(false), spacesWhere(true)]
          : includeArchived
            ? [allowedSpaces ?? undefined]
            : [spacesWhere(false)];
    // FTS matches on query-token prefixes, so the raw tokens locate in the text.
    const queryTerms = query.trim().split(/\s+/);
    for (const scope of scopes) {
      const hits = recordIndex.searchRecords(query, maxResults, opts?.spaceId, scope) ?? [];
      let records = 0;
      for (const [i, hit] of hits.entries()) {
        if (!canAccessSpace(hit.spaceId)) continue;
        if ((opts?.archivedLast ? records : results.length) >= maxResults) break;
        // The record index keeps a deleted Space's rows until its sweep: a
        // Space that is gone shows none of them, archived ones included.
        const { data: space } = await spaceOf(hit.spaceId);
        if (!space || (!includeArchived && getSpaceArchiveInfo(space))) continue;
        const excerpt = makeExcerpt(recordDisplayText(hit.collectionName, hit.data), queryTerms);
        results.push({
          spaceId: hit.spaceId,
          type: "record",
          path: `${hit.collectionId}/${hit.recordId}`,
          title: hit.title,
          score: Math.max(hits.length - i, 1),
          collectionId: hit.collectionId,
          recordId: hit.recordId,
          ...(excerpt !== undefined ? { excerpt } : {}),
          ...(opts?.archivedLast && getSpaceArchiveInfo(space)
            ? { archived: true as const }
            : {}),
        });
        records += 1;
      }
    }
  }


  const found = opts?.archivedLast
    ? [
        ...results.filter((result) => !result.archived),
        ...results.filter((result) => result.archived),
      ].slice(0, maxResults)
    : results;
  const shown = new Set(shownCorrections(corrected, found));
  return {
    results: found,
    complete: indexComplete && recordMode !== "building",
    corrected: corrected.filter((near) => shown.has(near.text)),
  };
}
