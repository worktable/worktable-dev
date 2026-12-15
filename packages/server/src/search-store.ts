// ============================================================
// Where the search index keeps its entries
// ============================================================
//
// SQLite FTS5, in a file of the workspace's derived output (derived-store.ts),
// so a start or a Cloud wake opens the index instead of building it again:
// a search then re-reads only what changed while the server was down. An
// entry's row keeps the revision it was read at, which is how a sync knows.
// Outside the server (tests, the CLI) the index is in memory.
//
// Each document access mode keeps its own entries (search-index.ts). A
// search matches every word, each as the start of a word, ranked by BM25
// with titles weighted. A word that matches nothing is searched as its
// nearest words instead (search-words.ts), from the index's word list,
// which is read only when a search needs it.
//
// MiniSearch, the index before this one, stays for one release behind
// WORKTABLE_SEARCH_INDEX=minisearch, and serves when SQLite's FTS5 fails
// its self-test.

import { Database } from "bun:sqlite"
import { mkdirSync, rmSync } from "node:fs"
import { join } from "node:path"
import MiniSearch from "minisearch"
import {
  searchResultKind,
  type DocumentHealth,
  type SearchKind,
} from "@worktable/types"
import { derivedStoreDir } from "./derived-store.ts"
import { logError } from "./debug-log.ts"
import { VERSION } from "./release-info.ts"
import { noteStorageChange } from "./storage-usage.ts"
import {
  correctable,
  foldWord,
  indexQuery,
  nearestWords,
  searchWords,
  type IndexedWord,
  type NearWord,
  type QueryWord,
} from "./search-words.ts"

export interface DocEntry {
  id: string
  spaceId: string
  path: string
  type: "doc"
  title: string
  body: string
  documentKind?: "document" | "conflict"
  documentView?: "doc" | "html"
  formatId?: string
  sourceVersion?: number
  health?: DocumentHealth
  archiveOn?: string
  /** The searches that see this entry, when not every one does. */
  view?: "live" | "archived"
  /** The document itself is archived. */
  archived?: true
}

export interface RecordEntry {
  id: string
  spaceId: string
  path: string
  type: "record"
  collectionId: string
  recordId: string
  title: string
  body: string
}

/**
 * One message of a thread, under the thread's title. `spaceId` is its
 * Space, or WORKTABLE_THREADS for a thread of the whole Worktable.
 */
export interface ThreadEntry {
  id: string
  spaceId: string
  path: string
  type: "thread"
  threadId: string
  messageId: string
  author: string
  createdAt: string
  sequence: number
  title: string
  body: string
  /** When the thread goes quiet enough to be archived; absent while kept. */
  archivedFrom?: number
}

/** Where a Worktable's own threads are kept in the index, apart from Spaces'. */
export const WORKTABLE_THREADS = ""

export type IndexEntry = DocEntry | RecordEntry | ThreadEntry

/** From when an entry counts as archived, or null when it doesn't. */
function archivedFrom(entry: IndexEntry): number | null {
  if (entry.type === "doc") return entry.archived ? 0 : null
  if (entry.type === "thread") return entry.archivedFrom ?? null
  return null
}

/** Whether an entry is itself archived at `now`. */
export function entryArchived(entry: IndexEntry, now: number): boolean {
  const from = archivedFrom(entry)
  return from !== null && from <= now
}

export function entryKind(entry: IndexEntry): SearchKind {
  return searchResultKind(
    entry.type === "doc" && entry.formatId
      ? { type: "doc", format: { id: entry.formatId } }
      : { type: entry.type }
  )
}

/** An entry as stored: its Space, and for a document the revision it was read at. */
export interface StoredEntry {
  id: string
  spaceId: string
  /**
   * A document's key in its Space's catalog, or a thread message's thread
   * as `thread:` and its id; null for a record.
   */
  key: string | null
  revision: string
  readAt: number
}

export interface IndexHit {
  /** The entry, without its indexed body. */
  entry: IndexEntry
  score: number
  /** Words to find in the text for its excerpt. */
  terms: string[]
  /** The text its excerpt comes from. */
  displayBody: string
}

/** What a search decides on before it reads an entry. */
export interface IndexFacts {
  spaceId: string
  type: IndexEntry["type"]
  kind: SearchKind
  view?: "live" | "archived"
  /** The entry itself is archived at the search's time. */
  archived: boolean
}

function factsOf(entry: IndexEntry, now: number): IndexFacts {
  return {
    spaceId: entry.spaceId,
    type: entry.type,
    kind: entryKind(entry),
    ...(entry.type === "doc" && entry.view ? { view: entry.view } : {}),
    archived: entryArchived(entry, now),
  }
}

export interface IndexSearchOptions {
  thread?: { id: string; key: string }
  spaceId?: string
  /** The time archive states are decided at. */
  now: number
  accept: (facts: IndexFacts) => boolean
  /**
   * Archived hits after the rest. An entry is archived when it is itself,
   * or when its Space is one of these.
   */
  archivedLast?: { spaces: ReadonlySet<string> }
  /** Hits each part (current, then archived) takes at most. */
  limit: number
}

export interface IndexSearch {
  hits: IndexHit[]
  /** Words searched for in place of ones that matched nothing. */
  corrected: NearWord[]
  /**
   * Whether the limit left hits out of each part, current and archived:
   * asking for more finds more there.
   */
  more: { current: boolean; archived: boolean }
}

/** One document access mode's entries. */
export interface VariantIndex {
  /** False once its store closed or another store serves search. */
  current(): boolean
  /** Entries kept from before this process, to sync from. */
  stored(): StoredEntry[]
  put(entry: IndexEntry, displayBody: string, stored?: Omit<StoredEntry, "id" | "spaceId">): void
  drop(id: string): void
  /** Runs writes as one, so a slice of a sync lands at once. */
  batch(write: () => void): void
  search(query: string, options: IndexSearchOptions): IndexSearch
  /** Stops writing: another index took its place. */
  retire(): void
}

const isArchivedIn = (entry: IndexEntry, spaces: ReadonlySet<string>, now: number) =>
  entryArchived(entry, now) || spaces.has(entry.spaceId)

// ── SQLite FTS5 ──────────────────────────────────────────────

/** Bump to rebuild the tables from nothing. */
const SCHEMA_VERSION = 2
/**
 * Bump when entries are made differently (search-index.ts), so every
 * document is read again, while the old entries answer meanwhile. A new
 * release does the same, as its readers may have changed.
 */
const ENTRY_FORMAT = 2

/**
 * Items whose title holds every word come first. Each is ranked by its
 * title's relevance among titles, three times over, plus its whole text's,
 * where title words also weigh three times body words; the rest by their
 * whole text's. Measured on a real Worktable, a document's whole length
 * otherwise outweighs a short title that names what was searched for.
 */
const RANK = "(t.score IS NULL), 3 * coalesce(t.score, 0) + bm25(pieces, 3.0, 1.0)"

/** How an entry's excerpt text is kept: as its body, its body after the first line, or apart. */
const DISPLAY_BODY = 0
const DISPLAY_AFTER_FIRST_LINE = 1
const DISPLAY_STORED = 2

export class FtsUnavailableError extends Error {}

class Fts5Store {
  readonly path: string
  #db: Database | null
  #vocabulary: IndexedWord[] | null = null
  #vocabularyStale = false
  #vocabularyRefresh: ReturnType<typeof setTimeout> | null = null

  constructor(path: string) {
    this.path = path
    this.#db = Fts5Store.#open(path)
  }

  static #open(path: string): Database {
    const onDisk = path !== ":memory:"
    if (onDisk) mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 })
    const db = new Database(path, { create: true })
    try {
      if (!ftsWorks(db)) throw new FtsUnavailableError("SQLite FTS5 failed its self-test")
      if (onDisk) {
        db.run("PRAGMA journal_mode = WAL")
        // A cache made again from the files: commits stay atomic without
        // waiting on the disk for each.
        db.run("PRAGMA synchronous = NORMAL")
        db.run("PRAGMA busy_timeout = 5000")
      }
      const version = (db.query("PRAGMA user_version").get() as { user_version: number }).user_version
      if (version !== SCHEMA_VERSION) {
        db.run("DROP TABLE IF EXISTS vocabulary")
        db.run("DROP TABLE IF EXISTS titles")
        db.run("DROP TABLE IF EXISTS pieces")
        db.run("DROP TABLE IF EXISTS items")
        db.run("DROP TABLE IF EXISTS meta")
      }
      db.run("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
      db.run(
        "CREATE TABLE IF NOT EXISTS items (" +
          "id INTEGER PRIMARY KEY, variant TEXT NOT NULL, entry_id TEXT NOT NULL, " +
          "space_id TEXT NOT NULL, doc_key TEXT, revision TEXT NOT NULL DEFAULT '', " +
          "read_at INTEGER NOT NULL DEFAULT 0, archived_from INTEGER, " +
          "type TEXT NOT NULL, kind TEXT NOT NULL, view TEXT, " +
          "meta TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, " +
          "display_mode INTEGER NOT NULL, display TEXT, " +
          "UNIQUE (variant, entry_id))"
      )
      db.run("CREATE INDEX IF NOT EXISTS items_space ON items (variant, space_id)")
      // The text is kept once, in items; the index reads it from there.
      db.run(
        "CREATE VIRTUAL TABLE IF NOT EXISTS pieces USING fts5(" +
          "title, body, content = 'items', content_rowid = 'id', " +
          "tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')"
      )
      // Titles again, on their own: a title's relevance measured against
      // titles, not diluted by its document's length.
      db.run(
        "CREATE VIRTUAL TABLE IF NOT EXISTS titles USING fts5(" +
          "title, content = 'items', content_rowid = 'id', " +
          "tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')"
      )
      db.run(
        "CREATE TRIGGER IF NOT EXISTS items_insert AFTER INSERT ON items BEGIN " +
          "INSERT INTO pieces (rowid, title, body) VALUES (new.id, new.title, new.body); " +
          "INSERT INTO titles (rowid, title) VALUES (new.id, new.title); END"
      )
      db.run(
        "CREATE TRIGGER IF NOT EXISTS items_delete AFTER DELETE ON items BEGIN " +
          "INSERT INTO pieces (pieces, rowid, title, body) VALUES ('delete', old.id, old.title, old.body); " +
          "INSERT INTO titles (titles, rowid, title) VALUES ('delete', old.id, old.title); END"
      )
      db.run(
        "CREATE TRIGGER IF NOT EXISTS items_update AFTER UPDATE OF title, body ON items " +
          "WHEN old.title IS NOT new.title OR old.body IS NOT new.body BEGIN " +
          "INSERT INTO pieces (pieces, rowid, title, body) VALUES ('delete', old.id, old.title, old.body); " +
          "INSERT INTO pieces (rowid, title, body) VALUES (new.id, new.title, new.body); " +
          "INSERT INTO titles (titles, rowid, title) VALUES ('delete', old.id, old.title); " +
          "INSERT INTO titles (rowid, title) VALUES (new.id, new.title); END"
      )
      db.run("CREATE VIRTUAL TABLE IF NOT EXISTS vocabulary USING fts5vocab(pieces, 'row')")
      db.run(`PRAGMA user_version = ${SCHEMA_VERSION}`)
      const format = `${ENTRY_FORMAT}:${VERSION}`
      const stored = db.query("SELECT value FROM meta WHERE key = 'format'").get() as { value: string } | null
      if (stored?.value !== format) {
        // Entries stay and answer until each document is read again.
        db.run("UPDATE items SET revision = ''")
        db.query("INSERT OR REPLACE INTO meta (key, value) VALUES ('format', ?)").run(format)
      }
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }

  get open(): boolean {
    return this.#db !== null
  }

  db(): Database {
    if (!this.#db) throw new Error("The search index is closed")
    return this.#db
  }

  noteWrite(): void {
    this.#vocabularyStale = true
    if (this.path !== ":memory:") {
      noteStorageChange(this.path)
      noteStorageChange(`${this.path}-wal`)
    }
  }

  /** Whether any word the index holds starts with `start` (folded). */
  holdsWordStarting(start: string): boolean {
    return (
      this.db()
        .query("SELECT 1 FROM vocabulary WHERE term >= ? AND term < ? LIMIT 1")
        .get(start, `${start}\u{10FFFF}`) !== null
    )
  }

  /**
   * The index's words of letters only, with how many items hold each. Read
   * when a search first needs it, and again after the index changed, after
   * that search: a search never waits for a fresh list.
   */
  vocabulary(): readonly IndexedWord[] {
    if (!this.#vocabulary) {
      this.#vocabulary = this.#readVocabulary()
      this.#vocabularyStale = false
    } else if (this.#vocabularyStale && !this.#vocabularyRefresh) {
      this.#vocabularyRefresh = setTimeout(() => {
        this.#vocabularyRefresh = null
        if (!this.#db) return
        try {
          this.#vocabulary = this.#readVocabulary()
          this.#vocabularyStale = false
        } catch (error) {
          console.warn("[search] word list refresh failed:", logError(error))
        }
      }, 0)
      this.#vocabularyRefresh.unref?.()
    }
    return this.#vocabulary
  }

  #readVocabulary(): IndexedWord[] {
    const words: IndexedWord[] = []
    for (const row of this.db().query("SELECT term, doc FROM vocabulary").iterate() as IterableIterator<{
      term: string
      doc: number
    }>) {
      if (/^\p{L}+$/u.test(row.term)) words.push({ term: row.term, docs: row.doc })
    }
    return words
  }

  close(): void {
    if (this.#vocabularyRefresh) clearTimeout(this.#vocabularyRefresh)
    this.#vocabularyRefresh = null
    this.#vocabulary = null
    this.#db?.close()
    this.#db = null
  }
}

/** Exercise insert, update, delete and match once before trusting FTS5. */
function ftsWorks(db: Database): boolean {
  try {
    db.run("DROP TABLE IF EXISTS temp.fts_probe")
    db.run("CREATE VIRTUAL TABLE temp.fts_probe USING fts5(t)")
    db.run("INSERT INTO temp.fts_probe (rowid, t) VALUES (1, 'hello world')")
    db.run("UPDATE temp.fts_probe SET t = 'hello there' WHERE rowid = 1")
    const hit = db.query("SELECT rowid FROM temp.fts_probe WHERE fts_probe MATCH 'hello'").all()
    db.run("DELETE FROM temp.fts_probe WHERE rowid = 1")
    db.run("DROP TABLE temp.fts_probe")
    return hit.length === 1
  } catch {
    return false
  }
}

type Row = {
  id: number
  entry_id: string
  space_id: string
  doc_key: string | null
  type: IndexEntry["type"]
  kind: SearchKind
  view: "live" | "archived" | null
  archived_from: number | null
  score: number
}

class Fts5VariantIndex implements VariantIndex {
  readonly #store: Fts5Store
  readonly #variant: string
  #retired = false

  constructor(store: Fts5Store, variant: string, includesRecords: boolean) {
    this.#store = store
    this.#variant = variant
    if (!includesRecords) {
      // Records left this index for the record index.
      const removed = store
        .db()
        .query("DELETE FROM items WHERE variant = ? AND doc_key IS NULL")
        .run(variant)
      if (removed.changes > 0) store.noteWrite()
    }
  }

  current(): boolean {
    return (
      !this.#retired &&
      this.#store.open &&
      !ftsBroken &&
      shared?.store === this.#store &&
      shared.path === storePath() &&
      unopenable !== shared.path
    )
  }

  #writable(): boolean {
    return !this.#retired && this.#store.open
  }

  stored(): StoredEntry[] {
    return (
      this.#store
        .db()
        .query(
          "SELECT entry_id AS id, space_id AS spaceId, doc_key AS key, revision, read_at AS readAt " +
            "FROM items WHERE variant = ?"
        )
        .all(this.#variant) as StoredEntry[]
    )
  }

  put(entry: IndexEntry, displayBody: string, stored?: Omit<StoredEntry, "id" | "spaceId">): void {
    if (!this.#writable()) return
    const { body, title, ...rest } = entry
    const firstLine = body.indexOf("\n")
    const mode =
      displayBody === body
        ? DISPLAY_BODY
        : firstLine !== -1 && displayBody === body.slice(firstLine + 1)
          ? DISPLAY_AFTER_FIRST_LINE
          : DISPLAY_STORED
    this.#store
      .db()
      .query(
        "INSERT INTO items (variant, entry_id, space_id, doc_key, revision, read_at, archived_from, " +
          "type, kind, view, meta, title, body, display_mode, display) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT (variant, entry_id) DO UPDATE SET space_id = excluded.space_id, " +
          "doc_key = excluded.doc_key, revision = excluded.revision, read_at = excluded.read_at, " +
          "archived_from = excluded.archived_from, type = excluded.type, kind = excluded.kind, " +
          "view = excluded.view, meta = excluded.meta, title = excluded.title, " +
          "body = excluded.body, display_mode = excluded.display_mode, display = excluded.display"
      )
      .run(
        this.#variant,
        entry.id,
        entry.spaceId,
        stored?.key ?? null,
        stored?.revision ?? "",
        stored?.readAt ?? 0,
        archivedFrom(entry),
        entry.type,
        entryKind(entry),
        entry.type === "doc" ? (entry.view ?? null) : null,
        JSON.stringify(rest),
        title,
        body,
        mode,
        mode === DISPLAY_STORED ? displayBody : null
      )
    this.#store.noteWrite()
  }

  drop(id: string): void {
    if (!this.#writable()) return
    const removed = this.#store
      .db()
      .query("DELETE FROM items WHERE variant = ? AND entry_id = ?")
      .run(this.#variant, id)
    if (removed.changes > 0) this.#store.noteWrite()
  }

  batch(write: () => void): void {
    if (!this.#writable()) return
    this.#store.db().transaction(write)()
  }

  search(query: string, options: IndexSearchOptions): IndexSearch {
    if (!this.#store.open) return { hits: [], corrected: [], more: { current: false, archived: false } }
    const words = searchWords(query)
    if (words.length === 0) return { hits: [], corrected: [], more: { current: false, archived: false } }
    const typed: QueryWord[] = words.map((word) => ({ word, as: "typed" }))
    const asTyped = this.#matches(typed, words, options)
    // Only a word that matches nothing is corrected, and only a search that
    // found nothing has one.
    if (asTyped.hits.length > 0) return { ...asTyped, corrected: [] }
    let changed = false
    const queryWords = words.map((word, at): QueryWord => {
      const folded = foldWord(word)
      if (!correctable(folded) || this.#store.holdsWordStarting(folded)) {
        return { word, as: "typed" }
      }
      // The last word may still be being typed: compare word starts too.
      const near = nearestWords(folded, this.#store.vocabulary(), at === words.length - 1)
      if (near.length === 0) return { word, as: "typed" }
      changed = true
      return { word, as: "nearest", near }
    })
    if (!changed) return { ...asTyped, corrected: [] }
    const corrected = queryWords.flatMap((word) => (word.as === "nearest" ? word.near : []))
    return {
      ...this.#matches(queryWords, [...words, ...new Set(corrected.map((near) => near.text))], options),
      corrected,
    }
  }

  #matches(
    queryWords: QueryWord[],
    terms: string[],
    options: IndexSearchOptions
  ): { hits: IndexHit[]; more: IndexSearch["more"] } {
    const archivedSpaces = options.archivedLast?.spaces
    // Prepared for this search alone: a statement left part-read keeps its
    // read open, which holds back every checkpoint of the file.
    // A thread's title occurs on every entry. Inside it only the message body counts.
    const statement = this.#store
      .db()
      .prepare(options.thread ?
        "SELECT i.id, i.entry_id, i.space_id, i.doc_key, i.type, i.kind, i.view, i.archived_from, " +
        "-bm25(pieces) AS score FROM pieces JOIN items i ON i.id = pieces.rowid " +
        "WHERE pieces MATCH ?1 AND i.variant = ?2 AND i.space_id = ?3 AND i.doc_key = ?4 AND i.type = 'thread' " +
        "ORDER BY score DESC, i.id DESC" :
        // Title scores are read once: joined as a subquery, they were read
        // again for every match, which took seconds for a one-letter search.
        "WITH t AS MATERIALIZED (SELECT rowid, bm25(titles) AS score FROM titles WHERE titles MATCH ?1) " +
          "SELECT i.id, i.entry_id, i.space_id, i.doc_key, i.type, i.kind, i.view, i.archived_from, " +
          "-(3 * coalesce(t.score, 0) + bm25(pieces, 3.0, 1.0)) AS score " +
          "FROM pieces JOIN items i ON i.id = pieces.rowid " +
          "LEFT JOIN t ON t.rowid = i.id " +
          "WHERE pieces MATCH ?1 AND i.variant = ?2 AND (?3 IS NULL OR i.space_id = ?3) " +
          "ORDER BY " +
          (archivedSpaces
            ? "((i.archived_from IS NOT NULL AND i.archived_from <= ?5) OR i.space_id IN (SELECT value FROM json_each(?4))), "
            : "") +
          RANK
      )
    const kept: Array<{ id: number; score: number }> = []
    let current = 0
    let archived = 0
    const more = { current: false, archived: false }
    // A thread is one result, by its best message: its title is on every
    // message, so one long thread would otherwise fill the limit by itself.
    const threadsSeen = new Set<string>()
    try {
      const rows = statement.iterate(
        options.thread ? `body : (${indexQuery(queryWords)})` : indexQuery(queryWords),
        this.#variant,
        options.spaceId ?? null,
        ...(options.thread ? [options.thread.key] : archivedSpaces ? [JSON.stringify([...archivedSpaces]), options.now] : [])
      ) as IterableIterator<Row>
      for (const row of rows) {
        const facts: IndexFacts = {
          spaceId: row.space_id,
          type: row.type,
          kind: row.kind,
          ...(row.view ? { view: row.view } : {}),
          archived: row.archived_from !== null && row.archived_from <= options.now,
        }
        if (!options.accept(facts)) continue
        if (!options.thread && row.type === "thread") {
          const thread = `${row.space_id}\0${row.doc_key}`
          if (threadsSeen.has(thread)) continue
          threadsSeen.add(thread)
        }
        if (archivedSpaces && (facts.archived || archivedSpaces.has(row.space_id))) {
          if (archived >= options.limit) {
            more.archived = true
            break
          }
          archived += 1
        } else {
          // Current hits come first: past the limit, skip to archived ones.
          if (current >= options.limit) {
            more.current = true
            if (!archivedSpaces) break
            continue
          }
          current += 1
        }
        kept.push({ id: row.id, score: row.score })
      }
    } finally {
      statement.finalize()
    }
    // Only the hits kept are read whole, now: a later sync replaces entries
    // in place.
    const entries = this.#store
      .db()
      .query(
        "SELECT id, entry_id, space_id, meta, title, body, display_mode, display FROM items " +
          "WHERE id IN (SELECT value FROM json_each(?))"
      )
      .all(JSON.stringify(kept.map((hit) => hit.id))) as Array<{
      id: number
      entry_id: string
      space_id: string
      meta: string
      title: string
      body: string
      display_mode: number
      display: string | null
    }>
    const byId = new Map(entries.map((row) => [row.id, row]))
    const hits: IndexHit[] = []
    for (const { id, score } of kept) {
      const row = byId.get(id)
      if (!row) continue
      const entry = {
        ...(JSON.parse(row.meta) as Omit<IndexEntry, "title" | "body">),
        id: row.entry_id,
        spaceId: row.space_id,
        title: row.title,
        body: "",
      } as IndexEntry
      const displayBody =
        row.display_mode === DISPLAY_STORED
          ? (row.display ?? "")
          : row.display_mode === DISPLAY_AFTER_FIRST_LINE
            ? row.body.slice(row.body.indexOf("\n") + 1)
            : row.body
      hits.push({ entry, score, terms, displayBody })
    }
    return { hits, more }
  }

  retire(): void {
    this.#retired = true
  }
}

// ── MiniSearch ───────────────────────────────────────────────

class MiniSearchVariantIndex implements VariantIndex {
  readonly #idx = new MiniSearch<IndexEntry>({
    fields: ["title", "body"],
    storeFields: [
      "spaceId",
      "path",
      "type",
      "title",
      "collectionId",
      "recordId",
      "documentKind",
      "documentView",
      "formatId",
      "sourceVersion",
      "health",
      "archiveOn",
      "view",
      "archived",
      "threadId",
      "messageId",
      "author",
      "createdAt",
      "sequence",
      "archivedFrom",
    ],
    searchOptions: { boost: { title: 3 }, fuzzy: 0.2, prefix: true },
  })
  // MiniSearch keeps no field text; excerpts read from here.
  readonly #displayBodies = new Map<string, string>()

  current(): boolean {
    return engine() === "minisearch" || ftsBroken || unopenable === storePath()
  }

  stored(): StoredEntry[] {
    return []
  }

  put(entry: IndexEntry, displayBody: string): void {
    if (this.#idx.has(entry.id)) this.#idx.replace(entry)
    else this.#idx.add(entry)
    this.#displayBodies.set(entry.id, displayBody)
  }

  drop(id: string): void {
    if (this.#idx.has(id)) this.#idx.discard(id)
    this.#displayBodies.delete(id)
  }

  batch(write: () => void): void {
    write()
  }

  search(query: string, options: IndexSearchOptions): IndexSearch {
    const matched = this.#idx
      .search(query, {
        ...(options.thread ? { fields: ["body"] } : {}),
        filter: (result) => {
          const entry = result as unknown as IndexEntry
          if (options.thread && (entry.type !== "thread" || entry.threadId !== options.thread.id)) return false
          if (options.spaceId !== undefined && entry.spaceId !== options.spaceId) return false
          return options.accept(factsOf(entry, options.now))
        },
      })
      .map(
        (result): IndexHit => ({
          entry: { ...(result as unknown as IndexEntry), id: String(result.id), body: "" },
          score: result.score,
          terms: result.terms,
          displayBody: this.#displayBodies.get(String(result.id)) ?? "",
        })
      )
    const threadsSeen = new Set<string>()
    const found = matched.filter((hit) => {
      if (options.thread || hit.entry.type !== "thread") return true
      const thread = `${hit.entry.spaceId}\0${hit.entry.threadId}`
      if (threadsSeen.has(thread)) return false
      threadsSeen.add(thread)
      return true
    })
    const spaces = options.archivedLast?.spaces
    const parts = spaces
      ? [
          found.filter((hit) => !isArchivedIn(hit.entry, spaces, options.now)),
          found.filter((hit) => isArchivedIn(hit.entry, spaces, options.now)),
        ]
      : [found]
    return {
      hits: parts.flatMap((part) => part.slice(0, options.limit)),
      corrected: [],
      more: {
        current: (parts[0]?.length ?? 0) > options.limit,
        archived: (parts[1]?.length ?? 0) > options.limit,
      },
    }
  }

  retire(): void {}
}

// ── Which index serves ───────────────────────────────────────

function engine(): "fts5" | "minisearch" {
  return process.env["WORKTABLE_SEARCH_INDEX"] === "minisearch" ? "minisearch" : "fts5"
}

let onDisk = false
let ftsBroken = false
/** A store path that could not be opened: search stays in memory there. */
let unopenable: string | null = null
let shared: { path: string; store: Fts5Store } | null = null

function storePath(): string {
  return onDisk ? join(derivedStoreDir(), "search.sqlite") : ":memory:"
}

/**
 * Keep the index on disk, in the served workspace's derived output, from
 * the next index opened on. The server does this when it starts.
 */
export function keepSearchIndexOnDisk(keep: boolean): void {
  if (onDisk === keep) return
  onDisk = keep
  closeSearchStore()
}

/** Closes the index's file, so it can be removed or another opened. */
export function closeSearchStore(): void {
  shared?.store.close()
  shared = null
}

/**
 * The store at `path`. A file that can't be opened is a cache: it is
 * removed and made again from the files, once.
 */
function openStore(path: string): Fts5Store {
  try {
    return new Fts5Store(path)
  } catch (error) {
    if (path === ":memory:" || error instanceof FtsUnavailableError) throw error
    console.warn("[search] search index unreadable; building it again:", logError(error))
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${path}${suffix}`, { force: true })
    return new Fts5Store(path)
  }
}

/** An index for one document access mode, from the store that serves now. */
export function openVariantIndex(variant: string, includesRecords: boolean): VariantIndex {
  const path = storePath()
  if (engine() === "fts5" && !ftsBroken && unopenable !== path) {
    try {
      if (!shared || shared.path !== path || !shared.store.open) {
        shared?.store.close()
        shared = { path, store: openStore(path) }
      }
      return new Fts5VariantIndex(shared.store, variant, includesRecords)
    } catch (error) {
      try {
        closeSearchStore()
      } catch {
        // The open's own error is the one to report; search falls back
        // below, and a later close tries again.
      }
      if (error instanceof FtsUnavailableError) ftsBroken = true
      else unopenable = path
      console.warn("[search] SQLite search index unavailable; searching in memory:", logError(error))
    }
  }
  return new MiniSearchVariantIndex()
}
