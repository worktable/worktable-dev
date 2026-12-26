import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { setAppDirOverride } from "./app-storage.ts";
import { recordIndex } from "./record-index.ts";
import {
  invalidateSearchIndex,
  setSearchIndexRebuildHookForTests,
  setSearchWaitForTests,
} from "./search-index.ts";
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts";
import { spacesRouter } from "./routes/spaces.ts";
import { docsRouter } from "./routes/docs.ts";
import { recordsRouter } from "./routes/records.ts";
import { searchRouter } from "./routes/search.ts";
import { widgetsRouter } from "./routes/widgets.ts";
import type { SearchResult } from "@worktable/types";
import { ownerIdentity } from "./auth.ts";
import {
  mintDocumentId,
  updateDocumentInventory,
} from "./document-inventory.ts";
import { closeSearchStore, keepSearchIndexOnDisk } from "./search-store.ts";
import * as storeModule from "./store.ts";

function buildTestApp() {
  const app = new Hono();
  app.onError((err, c) => c.json({ error: err.message, code: "INTERNAL_ERROR" }, 500));
  app.use("*", async (c, next) => {
    const scopes = c.req.header("x-test-scopes")?.split(",") ?? ["*"];
    c.set("identity", { ...ownerIdentity(), scopes });
    return next();
  });
  app.route("/api/spaces", spacesRouter);
  app.route("/api/spaces/:spaceId/docs", docsRouter);
  app.route("/api/spaces/:spaceId/records", recordsRouter);
  app.route("/api/spaces/:spaceId/widgets", widgetsRouter);
  app.route("/api/search", searchRouter);
  return app;
}

async function req(
  app: Hono,
  method: string,
  path: string,
  body?: unknown,
  scopes?: string[],
) {
  const res = await app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(scopes ? { "x-test-scopes": scopes.join(",") } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  }));
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

async function searchResults(
  app: Hono,
  query: string,
  options?: {
    scopes?: string[];
    documentMode?: "common";
    maxResults?: number;
  },
): Promise<SearchResult[]> {
  const params = new URLSearchParams({ query });
  if (options?.documentMode) params.set("documentMode", options.documentMode);
  if (options?.maxResults) params.set("maxResults", String(options.maxResults));
  const res = await req(
    app,
    "GET",
    `/api/search?${params.toString()}`,
    undefined,
    options?.scopes,
  );
  expect(res.status).toBe(200);
  return res.json.results as SearchResult[];
}

function ageDocuments(dir: string): void {
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) ageDocuments(path);
    else if (entry.isFile()) utimesSync(path, hourAgo, hourAgo);
  }
}

let workspaceDir: string;
let appDir: string;
let app: Hono;

const LONG_TAIL = Array.from({ length: 60 }, (_, i) => `filler${i}`).join(" ");

describe("search excerpts", () => {
  beforeEach(async () => {
    // A new fixture needs its own vocabulary. Invalidating indexed documents
    // alone keeps the previous workspace's word list until a later refresh.
    closeSearchStore();
    workspaceDir = mkdtempSync(join(tmpdir(), "worktable-excerpt-ws-"));
    appDir = mkdtempSync(join(tmpdir(), "worktable-excerpt-app-"));
    setWorkspaceRootOverride(workspaceDir);
    const manifest = ensureWorkspaceManifest();
    writeFileSync(join(workspaceDir, "worktable.workspace.json"), JSON.stringify({ ...manifest, version: 1 }));
    mkdirSync(join(workspaceDir, "spaces"), { recursive: true });
    setAppDirOverride(appDir);
    app = buildTestApp();

    await req(app, "POST", "/api/spaces", { name: "Meta" });
    // Markdown docs are seeded on disk (the REST route only accepts BlockNote).
    const docsDir = join(workspaceDir, "spaces", "meta", "docs");
    mkdirSync(docsDir, { recursive: true });
    writeFileSync(
      join(docsDir, "pairing-notes.md"),
      `# Connection design\n\n${LONG_TAIL} The cross-process pairing lock prevents concurrent connects from racing. ${LONG_TAIL}`,
    );
    writeFileSync(join(docsDir, "zeppelin.md"), "# Zeppelin roadmap\n\nShort body without the query word.");
    await req(app, "PUT", "/api/spaces/meta/docs/richdoc", {
      content: [
        { type: "heading", props: { level: 1 }, content: [{ type: "text", text: "Rich doc", styles: {} }] },
        { type: "paragraph", content: [{ type: "text", text: `${LONG_TAIL} the observatory dome rotates nightly ${LONG_TAIL}`, styles: {} }] },
      ],
    });
    invalidateSearchIndex();
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "tasks",
      name: "Launch Tasks",
      fields: { title: { type: "string", required: true } },
    });
    await req(app, "POST", "/api/spaces/meta/records/tasks", {
      data: { title: "Inspect the aqueduct", status: "open", notes: "the aqueduct span needs a survey" },
    });
    // Collection whose NAME is the only place a query term appears.
    await req(app, "POST", "/api/spaces/meta/records", {
      id: "audits",
      name: "Winter Surveys",
      fields: { title: { type: "string", required: true } },
    });
    await req(app, "POST", "/api/spaces/meta/records/audits", {
      data: { title: "Check the granary roof" },
    });
  });

  afterEach(() => {
    setSearchIndexRebuildHookForTests(null);
    setSearchWaitForTests(null);
    recordIndex.stop();
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    invalidateSearchIndex();
    for (const dir of [workspaceDir, appDir]) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps common search authorized, inert, and metadata-safe", async () => {
    const manifest = ensureWorkspaceManifest();
    writeFileSync(join(workspaceDir, "worktable.workspace.json"), JSON.stringify({ ...manifest, version: 2 }));
    const created = await req(app, "POST", "/api/spaces/meta/widgets", {
      id: "dashboards/lighthouse",
      name: "Lighthousebeacon status",
      html: [
        "<!doctype html><html><head><script>runtimephantom</script></head>",
        "<body><h1>Operations</h1>",
        "<p>The lighthousebeacon is visible to the team.</p>",
        "</body></html>",
      ].join(""),
    });
    expect(created.status).toBe(201);

    const docsDir = join(workspaceDir, "spaces", "meta", "docs");
    writeFileSync(join(docsDir, "same.md"), "# Markdown claim");
    writeFileSync(join(docsDir, "same.json"), "[]");
    writeFileSync(join(docsDir, "canvas.bin"), "opaque");
    writeFileSync(
      join(docsDir, "oversized.md"),
      `# Oversized reference\n\n${"x".repeat(600 * 1024)}`,
    );
    writeFileSync(
      join(docsDir, "legacy-visible.md"),
      "# Legacy visible\n\nThe lighthousebeacon appears in this Doc.",
    );
    await updateDocumentInventory("meta", {
      upsert: [
        {
          documentId: mintDocumentId(),
          path: "future/canvas",
          format: { id: "future.canvas", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/canvas.bin" },
        },
      ],
    });

    const denied = await req(
      app,
      "GET",
      "/api/search?query=lighthousebeacon",
      undefined,
      ["documents:read"],
    );
    expect(denied.status).toBe(403);

    const legacy = await searchResults(app, "lighthousebeacon", {
      maxResults: 1,
    });
    expect(legacy).toEqual([
      expect.objectContaining({ path: "legacy-visible" }),
    ]);

    const commonWithoutDocuments = await req(
      app,
      "GET",
      "/api/search?query=lighthousebeacon&documentMode=common",
      undefined,
      ["search:read"],
    );
    expect(commonWithoutDocuments.status).toBe(403);

    const scopes = ["search:read", "documents:read"];
    const common = { scopes, documentMode: "common" as const };
    const visible = await searchResults(app, "lighthousebeacon", common);
    expect(visible).toContainEqual(
      expect.objectContaining({
        type: "doc",
        path: "dashboards/lighthouse",
        title: "Lighthousebeacon status",
        documentKind: "document",
        documentView: "html",
        format: { id: "worktable.html", sourceVersion: 1 },
        health: "supported",
        excerpt: expect.stringContaining("lighthousebeacon"),
      }),
    );
    expect(visible).toContainEqual(
      expect.objectContaining({
        type: "doc",
        path: "legacy-visible",
        documentKind: "document",
        documentView: "doc",
        format: { id: "worktable.markdown", sourceVersion: 1 },
        health: "supported",
      }),
    );
    expect(await searchResults(app, "runtimephantom", common)).toEqual([]);

    const unknown = await searchResults(app, "future/canvas", common);
    expect(unknown).toEqual([
      expect.objectContaining({
        path: "future/canvas",
        documentKind: "document",
        format: { id: "future.canvas", sourceVersion: 1 },
        health: "unsupported-format",
      }),
    ]);
    expect(unknown[0]).not.toHaveProperty("excerpt");

    const conflict = await searchResults(app, "same", common);
    expect(conflict).toEqual([
      expect.objectContaining({
        path: "same",
        documentKind: "conflict",
        health: "ambiguous",
      }),
    ]);
    expect(conflict[0]).not.toHaveProperty("excerpt");

    const oversized = await searchResults(app, "oversized", common);
    expect(oversized).toEqual([
      expect.objectContaining({
        path: "oversized",
        format: { id: "worktable.markdown", sourceVersion: 1 },
        health: "supported",
      }),
    ]);
    expect(oversized[0]).not.toHaveProperty("excerpt");

    const serialized = JSON.stringify([
      ...visible,
      ...unknown,
      ...conflict,
      ...oversized,
    ]);
    expect(serialized).not.toMatch(/documentId|relativePath|doc_[A-Za-z0-9_-]+/);

    const records = await searchResults(app, "aqueduct", common);
    expect(records.some((result) => result.type === "record")).toBe(true);
  });

  it("indexes every document's content, however many there are", async () => {
    const docsDir = join(workspaceDir, "spaces", "meta", "docs");
    // More documents than the 128 whose content search once indexed.
    for (let index = 0; index < 140; index += 1) {
      writeFileSync(
        join(docsDir, `a-bulk-${String(index).padStart(3, "0")}.md`),
        `# Bulk ${index}\n\nProjected body ${index}.`,
      );
    }
    const created = await req(app, "POST", "/api/spaces", { name: "Zulu" });
    expect(created.status).toBe(201);
    writeFileSync(
      join(workspaceDir, "spaces", "zulu", "docs", "late-sentinel.md"),
      "# Late sentinel\n\nThe quetzalcoatl survey sits after every other document.",
    );
    const common = {
      scopes: ["search:read", "documents:read"],
      documentMode: "common" as const,
    };

    expect(await searchResults(app, "quetzalcoatl", common)).toEqual([
      expect.objectContaining({
        spaceId: "zulu",
        path: "late-sentinel",
        excerpt: expect.stringContaining("quetzalcoatl survey"),
      }),
    ]);
  });

  it.skipIf(process.env["WORKTABLE_SEARCH_INDEX"] === "minisearch")(
    "keeps its index on disk, so a restart re-reads only what changed", async () => {
    keepSearchIndexOnDisk(true);
    try {
      const docsDir = join(workspaceDir, "spaces", "meta", "docs");
      writeFileSync(join(docsDir, "gone-soon.md"), "# Gone soon\n\nThe marmoset enclosure.");
      ageDocuments(join(workspaceDir, "spaces"));
      const common = { scopes: ["search:read", "documents:read"], documentMode: "common" as const };
      expect(await searchResults(app, "zeppelin", common)).toEqual([
        expect.objectContaining({ path: "zeppelin" }),
      ]);
      const derived = join(appDir, "derived");
      expect(readdirSync(derived).some((key) => existsSync(join(derived, key, "search.sqlite")))).toBe(true);

      // While the server is down, one document changes and one is deleted.
      keepSearchIndexOnDisk(false);
      writeFileSync(join(docsDir, "zeppelin.md"), "# Zeppelin roadmap\n\nThe dirigible hangar opens.");
      rmSync(join(docsDir, "gone-soon.md"));
      invalidateSearchIndex();
      keepSearchIndexOnDisk(true);

      const reread = new Map<string, number>();
      setSearchIndexRebuildHookForTests(async ({ spaceId, documents }) => {
        if (documents > 0) reread.set(spaceId, (reread.get(spaceId) ?? 0) + documents);
      });
      expect(await searchResults(app, "dirigible", common)).toEqual([
        expect.objectContaining({ path: "zeppelin", excerpt: "The dirigible hangar opens." }),
      ]);
      expect(Object.fromEntries(reread)).toEqual({ meta: 1 });
      expect(await searchResults(app, "marmoset", common)).toEqual([]);
      expect(await searchResults(app, "observatory", common)).toEqual([
        expect.objectContaining({ path: "richdoc" }),
      ]);

      // A Doc changed while it runs is found by its new words, not its old.
      const { revision } = (await req(app, "GET", "/api/spaces/meta/docs/richdoc")).json as { revision: string };
      const edited = await req(app, "PUT", "/api/spaces/meta/docs/richdoc", {
        expectedRevision: revision,
        content: [{ type: "paragraph", content: [{ type: "text", text: "The narwhal census is complete.", styles: {} }] }],
      });
      expect(edited.status).toBe(200);
      expect((await searchResults(app, "narwhal", common)).map((result) => result.path)).toEqual(["richdoc"]);
      expect(await searchResults(app, "observatory", common)).toEqual([]);

      // A Space archived while the server is down stays out of a search
      // that answers before the Spaces are listed again.
      expect((await req(app, "POST", "/api/spaces", { name: "Zulu" })).status).toBe(201);
      writeFileSync(join(workspaceDir, "spaces", "zulu", "docs", "kiwi.md"), "# Kiwi\n\nThe kiwi orchard.");
      ageDocuments(join(workspaceDir, "spaces"));
      invalidateSearchIndex();
      expect((await searchResults(app, "kiwi", common)).map((result) => result.path)).toEqual(["kiwi"]);
      keepSearchIndexOnDisk(false);
      expect((await req(app, "POST", "/api/spaces/zulu/archive", {})).status).toBe(200);
      keepSearchIndexOnDisk(true);
      const listing = spyOn(storeModule, "listSpaces").mockReturnValue(new Promise(() => {}));
      try {
        setSearchWaitForTests(200);
        expect(await searchResults(app, "kiwi", common)).toEqual([]);
      } finally {
        listing.mockRestore();
      }
    } finally {
      keepSearchIndexOnDisk(false);
    }
  });
});
