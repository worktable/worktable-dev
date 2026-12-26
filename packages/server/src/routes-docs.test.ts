import { ownerIdentity } from "./auth.ts";
import { currentDocContentRevision } from "./document-content-revision.ts";
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getDocCollaborationCacheEpoch,
  getDocCollaborationCacheEpochHistory,
  getDocProvenance,
  writeDoc,
  writeSpace,
} from "./store.ts";
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { yjsManager } from "./yjs-manager.ts";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { spacesRouter } from "./routes/spaces.ts";
import { docsRouter } from "./routes/docs.ts";
import type { SpaceFile } from "@worktable/types";

function makeSpace(id: string): SpaceFile {
  const now = new Date().toISOString();
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: id,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  };
}

function buildTestApp() {
  const app = new Hono();
  // Route behavior fixtures enter after the production identity boundary.
  app.use("*", async (c, next) => {
    c.set("identity", ownerIdentity());
    await next();
  });
  app.use("*", cors());
  app.onError((err, c) =>
    c.json({ error: err.message, code: "INTERNAL_ERROR" }, 500)
  );
  app.route("/api/spaces", spacesRouter);
  app.route("/api/spaces/:spaceId/docs", docsRouter);
  return app;
}

// A valid BlockNote paragraph. The store canonicalizes blocks on write (stable
// ids, default props), so tests assert on semantic text rather than exact bytes.
const para = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text, styles: {} }],
});
function textOf(data: unknown): string {
  if (!Array.isArray(data)) return "";
  return data
    .map((block: any) =>
      Array.isArray(block?.content)
        ? block.content.map((inline: any) => inline?.text ?? "").join("")
        : ""
    )
    .join("\n");
}

async function req(
  app: Hono,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; json: unknown }> {
  const opts: RequestInit = {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  };
  const res = await app.fetch(new Request(`http://localhost${path}`, opts));
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

const testDir = join(tmpdir(), `worktable-docs-routes-test-${Date.now()}`);
const appDir = join(tmpdir(), `worktable-docs-routes-app-${Date.now()}`);
const spacesDir = join(testDir, "spaces");

describe("doc routes", () => {
  let app: Hono;

  beforeEach(async () => {
    setWorkspaceRootOverride(testDir);
    setAppDirOverride(appDir);
    ensureWorkspaceManifest();
    mkdirSync(spacesDir, { recursive: true });
    await writeSpace(makeSpace("test-space"));
    app = buildTestApp();
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
    if (existsSync(appDir)) {
      rmSync(appDir, { recursive: true, force: true });
    }
  });

  // ── Write ──────────────────────────────────────────────

  describe("PUT /api/spaces/:spaceId/docs/*", () => {
    it("replaces an existing doc only from the revision it read", async () => {
      const path = "/api/spaces/test-space/docs/update-me";
      const created = await req(app, "PUT", path, { content: [para("v1")] });
      const read = (await req(app, "GET", path)).json as { revision: string };
      expect((created.json as { revision: string }).revision).toBe(read.revision);

      // Naming no revision is refused before anything is written.
      const unnamed = await req(app, "PUT", path, { content: [para("blind")] });
      expect(unnamed.status).toBe(428);
      expect((unnamed.json as { code: string }).code).toBe("REVISION_REQUIRED");

      const replaced = await req(app, "PUT", path, {
        content: [para("v2")],
        expectedRevision: read.revision,
      });
      expect(replaced.status).toBe(200);
      const current = (replaced.json as { revision: string }).revision;
      expect(current).not.toBe(read.revision);

      // A writer still at the first revision is refused with the current
      // one, and what the other wrote stays.
      const stale = await req(app, "PUT", path, {
        content: [para("stale")],
        expectedRevision: read.revision,
      });
      expect(stale.status).toBe(409);
      expect(stale.json).toMatchObject({ code: "REVISION_CHANGED", revision: current });

      const { json } = await req(app, "GET", path);
      expect(textOf((json as { content: unknown[] }).content)).toBe("v2");
      expect((json as { revision: string }).revision).toBe(current);
    });

    it("rejects invalid Mermaid from REST without persisting the document", async () => {
      const { status, json } = await req(
        app,
        "PUT",
        "/api/spaces/test-space/docs/invalid-mermaid",
        {
          content: [
            {
              type: "mermaid",
              props: { data: "flowchart TD\nA-->" },
              children: [],
            },
          ],
        }
      );

      expect(status).toBe(422);
      expect(json).toMatchObject({
        error: "The document contains invalid Mermaid; no changes were saved.",
        code: "INVALID_MERMAID_DOCUMENT",
        issues: [{ code: "INVALID_MERMAID", representation: "custom-block" }],
      });

      const read = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/invalid-mermaid"
      );
      expect(read.status).toBe(404);
    });
  });

  // ── Rename ─────────────────────────────────────────────

  describe("POST /api/spaces/:spaceId/docs/*/title", () => {
    it("names a new doc by its title, and the next new doc does not reuse the old name", async () => {
      const created = await req(app, "POST", "/api/spaces/test-space/docs", {
        title: "Untitled",
        content: [{ type: "heading", props: { level: 1 }, content: [] }],
      });
      expect((created.json as { path: string }).path).toBe("untitled");

      const renamed = await req(app, "POST", "/api/spaces/test-space/docs/untitled/title", {
        title: "Launch plan",
      });
      expect(renamed.status).toBe(200);
      expect((renamed.json as { renamed: unknown }).renamed).toEqual([
        { from: "untitled", to: "launch-plan" },
      ]);

      // "untitled" stays reserved for the moved doc's old links.
      const next = await req(app, "POST", "/api/spaces/test-space/docs", {
        title: "Untitled",
      });
      expect(next.status).toBe(201);
      expect((next.json as { path: string }).path).toBe("untitled-2");

      // A folder that moved reserves everything inside it: no number helps.
      await req(app, "PUT", "/api/spaces/test-space/docs/plans/brief", {
        content: [para("brief")],
      });
      const moved = await req(app, "POST", "/api/spaces/test-space/docs/plans/rename", {
        newPath: "archive/plans",
        scope: "folder",
      });
      expect(moved.status).toBe(200);
      const insideOld = await req(app, "POST", "/api/spaces/test-space/docs", {
        title: "plans/Untitled",
      });
      expect(insideOld.status).toBe(409);
    });
  });

  describe("POST /api/spaces/:spaceId/docs/*/rename", () => {
    it("renames a doc", async () => {
      await req(app, "PUT", "/api/spaces/test-space/docs/old-name", {
        content: [para("renamed")],
      });

      const { status } = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/old-name/rename",
        { newPath: "new-name" }
      );
      expect(status).toBe(200);

      // Old URL resolves to the canonical path without recreating the old doc.
      const { status: oldStatus, json: oldJson } = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/old-name"
      );
      expect(oldStatus).toBe(200);
      expect((oldJson as { path: string }).path).toBe("new-name");

      // Store-equivalent path variants cannot bypass alias lookup, even if an
      // external sync has recreated a hidden file at the reserved old path.
      writeFileSync(
        join(testDir, "spaces", "test-space", "docs", "old-name.md"),
        "# Hidden conflict\n",
        "utf8"
      );
      const normalizedAliasRead = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/o..ld-name"
      );
      expect(normalizedAliasRead.status).toBe(200);
      expect((normalizedAliasRead.json as { path: string }).path).toBe("new-name");
      const hiddenMetadataWrite = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/old-name/archive",
        {}
      );
      expect(hiddenMetadataWrite.status).toBe(409);

      const reservedWrite = await req(
        app,
        "PUT",
        "/api/spaces/test-space/docs/old-name",
        { content: [para("must not replace the alias")] }
      );
      expect(reservedWrite.status).toBe(409);
      // Creating from a title takes the next free path instead.
      const reservedQuickCreate = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs",
        { title: "Old Name" }
      );
      expect(reservedQuickCreate.status).toBe(201);
      expect((reservedQuickCreate.json as { path: string }).path).toBe("old-name-2");

      // New path has content
      const { json } = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/new-name"
      );
      const j = json as { content: unknown[] };
      expect(textOf(j.content)).toBe("renamed");
    });

    it("renames an explicitly selected folder and preserves auto-detection", async () => {
      await req(app, "PUT", "/api/spaces/test-space/docs/leaf-only", {
        content: [para("leaf")],
      });
      const missingFolder = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/leaf-only/rename",
        { newPath: "must-not-move", scope: "folder" }
      );
      expect(missingFolder.status).toBe(404);
      const untouchedLeaf = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/leaf-only"
      );
      expect(untouchedLeaf.status).toBe(200);
      expect((untouchedLeaf.json as { path: string }).path).toBe("leaf-only");

      await req(app, "PUT", "/api/spaces/test-space/docs/folder", {
        content: [para("folder doc")],
      });
      await req(app, "PUT", "/api/spaces/test-space/docs/folder/one", {
        content: [para("one")],
      });
      await req(app, "PUT", "/api/spaces/test-space/docs/folder/two", {
        content: [para("two")],
      });
      // A hidden name is refused as typed, not renamed without its dot.
      const hidden = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/folder/rename",
        { newPath: ".renamed-folder", scope: "folder" }
      );
      expect(hidden.status).toBe(400);
      expect((hidden.json as { code: string }).code).toBe("HIDDEN_NAME");
      const renameRes = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/folder/rename",
        { newPath: "renamed-folder", scope: "folder" }
      );
      expect(renameRes.status).toBe(200);
      expect((renameRes.json as { count: number }).count).toBe(3);

      const oldParent = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/folder"
      );
      expect(oldParent.status).toBe(200);
      expect((oldParent.json as { path: string }).path).toBe("renamed-folder");

      const oldDoc = await req(app, "GET", "/api/spaces/test-space/docs/folder/one");
      expect(oldDoc.status).toBe(200);
      expect((oldDoc.json as { path: string }).path).toBe("renamed-folder/one");

      const reservedChild = await req(
        app,
        "PUT",
        "/api/spaces/test-space/docs/folder/new-child",
        { content: [para("must not replace the prefix alias")] }
      );
      expect(reservedChild.status).toBe(409);

      const newDoc = await req(app, "GET", "/api/spaces/test-space/docs/renamed-folder/one");
      expect(newDoc.status).toBe(200);
      expect(textOf((newDoc.json as { content: unknown[] }).content)).toBe("one");

      await req(app, "PUT", "/api/spaces/test-space/docs/auto-folder/one", {
        content: [para("auto")],
      });
      const autoRename = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/auto-folder/rename",
        { newPath: "auto-renamed" }
      );
      expect(autoRename.status).toBe(200);
      expect((autoRename.json as { count: number }).count).toBe(1);
    });
  });

  describe("POST /api/spaces/:spaceId/docs/*/{archive,restore}", () => {
    it("archives and restores a doc", async () => {
      await req(app, "PUT", "/api/spaces/test-space/docs/to-archive", {
        content: [{ archived: false }],
      });

      const archiveRes = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/to-archive/archive",
        { archivedBy: "tester", reason: "done" }
      );
      expect(archiveRes.status).toBe(200);

      const archivedDoc = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/to-archive"
      );
      expect((archivedDoc.json as { archived?: { archivedBy: string; reason?: string } }).archived?.archivedBy).toBe("tester");
      expect((archivedDoc.json as { archived?: { archivedBy: string; reason?: string } }).archived?.reason).toBe("done");

      const restoreRes = await req(
        app,
        "POST",
        "/api/spaces/test-space/docs/to-archive/restore",
        {}
      );
      expect(restoreRes.status).toBe(200);

      const restoredDoc = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/to-archive"
      );
      expect((restoredDoc.json as { archived?: unknown }).archived).toBeUndefined();
    });
  });

  describe("POST /api/spaces/:spaceId/docs/*/versions/:versionId/restore", () => {
    it("restores only versions owned by the active Doc generation", async () => {
      const first = await req(app, "PUT", "/api/spaces/test-space/docs/folder/doc", {
        content: [para("first")],
      });
      await req(app, "PUT", "/api/spaces/test-space/docs/folder/doc", {
        content: [para("second")],
        expectedRevision: (first.json as { revision: string }).revision,
      });

      const versionsRes = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/folder/doc/versions?all=true"
      );
      expect(versionsRes.status).toBe(200);
      const versions = (versionsRes.json as { versions: Array<{ id: string }> }).versions;
      let firstVersionId: string | null = null;
      for (const version of versions) {
        const snapshotRes = await req(
          app,
          "GET",
          `/api/spaces/test-space/docs/folder/doc/versions/${version.id}`
        );
        const snapshot = snapshotRes.json as { version: { after: { content: unknown } } };
        if (JSON.stringify(snapshot.version.after.content).includes("first")) {
          firstVersionId = version.id;
          break;
        }
      }
      expect(firstVersionId).toBeTruthy();

      // A restore names the revision it is based on, the one the page
      // loaded: without one it is refused, and so is one the Doc has left.
      const revisionNow = async () =>
        ((await req(app, "GET", "/api/spaces/test-space/docs/folder/doc")).json as {
          revision: string;
        }).revision;
      const restore = async (path: string, expectedRevision?: string) =>
        req(
          app,
          "POST",
          `/api/spaces/test-space/docs/${path}/versions/${firstVersionId}/restore`,
          ...(expectedRevision !== undefined ? [{ expectedRevision }] : [])
        );
      const unnamed = await restore("folder/doc");
      expect(unnamed.status).toBe(428);
      expect(unnamed.json).toMatchObject({ code: "REVISION_REQUIRED" });
      const loaded = await revisionNow();
      // Someone saves a newer version after the page loaded.
      await req(app, "PUT", "/api/spaces/test-space/docs/folder/doc", {
        content: [para("second")],
        expectedRevision: loaded,
      });
      await req(app, "PUT", "/api/spaces/test-space/docs/folder/doc", {
        content: [para("second, edited")],
        expectedRevision: await revisionNow(),
      });
      const stale = await restore("folder/doc", loaded);
      expect(stale.status).toBe(409);
      expect(stale.json).toMatchObject({
        code: "REVISION_CHANGED",
        revision: await revisionNow(),
      });
      expect(
        textOf(
          ((await req(app, "GET", "/api/spaces/test-space/docs/folder/doc")).json as {
            content: unknown[];
          }).content
        )
      ).toBe("second, edited");
      await req(app, "PUT", "/api/spaces/test-space/docs/folder/doc", {
        content: [para("second")],
        expectedRevision: await revisionNow(),
      });

      const cacheEpoch = await getDocCollaborationCacheEpoch(
        "test-space",
        "folder/doc"
      );
      await yjsManager.getOrCreateDoc("test-space", "folder/doc");
      const wrongOwnerRestore = await restore("folder/Doc", await revisionNow());
      expect(wrongOwnerRestore.status).toBe(409);
      expect(
        await getDocCollaborationCacheEpoch("test-space", "folder/doc")
      ).toBe(cacheEpoch);
      expect(
        (wrongOwnerRestore.json as { error: string }).error
      ).toContain("folder/doc");
      const unchangedDoc = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/folder/doc"
      );
      expect(
        textOf((unchangedDoc.json as { content: unknown[] }).content)
      ).toBe("second");

      // A failed cache-fence write must leave the source and provenance intact.
      const beforeFailure = await getDocProvenance("test-space", "folder/doc");
      const metadataTemporary = join(
        spacesDir,
        "test-space",
        "docs.meta.json.tmp"
      );
      mkdirSync(metadataTemporary);
      try {
        const failedRestore = await restore("folder/doc", await revisionNow());
        expect(failedRestore.status).toBe(500);
      } finally {
        rmSync(metadataTemporary, { recursive: true, force: true });
      }
      const afterFailure = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/folder/doc"
      );
      expect(
        textOf((afterFailure.json as { content: unknown[] }).content)
      ).toBe("second");
      expect(await getDocProvenance("test-space", "folder/doc")).toEqual(
        beforeFailure
      );
      expect(
        await getDocCollaborationCacheEpoch("test-space", "folder/doc")
      ).toBe(cacheEpoch);

      // The page names the content revision it loaded, which holds as well,
      // and so does it once the restorer's own editing room saved since.
      const pageLoaded = await currentDocContentRevision("test-space", "folder/doc");
      await writeDoc("test-space", "folder/doc", [para("second, typed")], {
        updatedBy: "user",
        source: "browser-yjs",
      });
      const restoreRes = await restore("folder/doc", pageLoaded);
      expect(restoreRes.status).toBe(200);
      // Restoring retires the room; browsers must also leave its old cache.
      expect(
        await getDocCollaborationCacheEpoch("test-space", "folder/doc")
      ).not.toBe(cacheEpoch);
      expect(
        await getDocCollaborationCacheEpochHistory("test-space", "folder/doc")
      ).toContain(cacheEpoch);

      const restoredDoc = await req(app, "GET", "/api/spaces/test-space/docs/folder/doc");
      expect(textOf((restoredDoc.json as { content: unknown[] }).content)).toBe("first");

      const deleted = await req(
        app,
        "DELETE",
        "/api/spaces/test-space/docs/folder/doc"
      );
      expect(deleted.status).toBe(200);
      const recreated = await req(
        app,
        "PUT",
        "/api/spaces/test-space/docs/folder/doc",
        { content: [para("new generation")] }
      );
      expect(recreated.status).toBe(200);
      const staleRestore = await restore("folder/doc", await revisionNow());
      expect(staleRestore.status).toBe(404);
      const current = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/folder/doc"
      );
      expect(current.status).toBe(200);
      expect(textOf((current.json as { content: unknown[] }).content)).toBe(
        "new generation"
      );
    });
  });

  // ── URL encoding roundtrip (the %20 bug) ──────────────

  describe("URL encoding", () => {
    it("handles doc names with spaces via URL encoding", async () => {
      // Client sends "Planning Onsite" as "Planning%20Onsite" in the URL
      await req(
        app,
        "PUT",
        "/api/spaces/test-space/docs/Planning%20Onsite",
        { content: [para("onsite notes")] }
      );

      // Reading back with encoded URL works
      const { status, json } = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs/Planning%20Onsite"
      );
      expect(status).toBe(200);
      const j = json as { path: string; content: unknown[] };
      expect(j.path).toBe("Planning Onsite");
      expect(textOf(j.content)).toBe("onsite notes");

      // List shows decoded name
      const { json: listJson } = await req(
        app,
        "GET",
        "/api/spaces/test-space/docs"
      );
      const list = listJson as { docs: { path: string; format: string }[] };
      const paths = list.docs.map((d) => d.path);
      expect(paths).toContain("Planning Onsite");
      expect(paths).not.toContain("Planning%20Onsite");
    });
  });
});
