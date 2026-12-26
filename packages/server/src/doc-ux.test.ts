import { writeManagedFixtureDoc as writeDoc } from "./fixtures/managed-content.ts"
import { ownerIdentity } from "./auth.ts";
import { describe, it, expect, beforeEach, afterEach } from "bun:test";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  writeSpace,
  readDoc,
  readSpace,
} from "./store.ts";
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts";
import { setAppDirOverride } from "./app-storage.ts";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { spacesRouter } from "./routes/spaces.ts";
import { docsRouter } from "./routes/docs.ts";
import { createAnnotation } from "./annotation-store.ts";
import { buildDocumentCatalog } from "./document-catalog.ts";
import {
  readDocumentInventory,
  updateDocumentInventory,
} from "./document-inventory.ts";
import { DEFAULT_AGENT_TOKEN_SCOPES, type SpaceFile } from "@worktable/types";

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
    const scopes = c.req.header("x-test-scopes")?.split(",");
    c.set("identity", scopes ? { ...ownerIdentity(), scopes } : ownerIdentity());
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

const para = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text, styles: {} }],
});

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

const testDir = join(tmpdir(), `worktable-doc-ux-test-${Date.now()}`);
const spacesDir = join(testDir, "spaces");

describe("doc UX routes", () => {
  let app: Hono;

  beforeEach(async () => {
    mkdirSync(testDir, { recursive: true });
    setWorkspaceRootOverride(testDir);
    setAppDirOverride(join(testDir, "app"));
    ensureWorkspaceManifest();
    mkdirSync(spacesDir, { recursive: true });
    await writeSpace(makeSpace("doc-ux-space"));
    app = buildTestApp();
  });

  afterEach(() => {
    setWorkspaceRootOverride(null);
    setAppDirOverride(null);
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true });
    }
  });

  describe("GET /api/spaces/:spaceId/docs/*?format=markdown", () => {
    it("converts a BlockNote doc to markdown", async () => {
      await req(app, "PUT", "/api/spaces/doc-ux-space/docs/block-doc", {
        content: [para("Hello from blocks")],
      });

      const { status, json } = await req(
        app,
        "GET",
        "/api/spaces/doc-ux-space/docs/block-doc?format=markdown"
      );
      expect(status).toBe(200);
      const j = json as { markdown: string };
      expect(j.markdown).toContain("Hello from blocks");
    });
  });

  describe("POST /api/spaces/:spaceId/docs/*/convert-to-markdown", () => {
    it("replaces a compatible rich doc with Markdown", async () => {
      await writeDoc("doc-ux-space", "safe-rich", [
        {
          type: "heading",
          props: { level: 1 },
          content: [{ type: "text", text: "Safe rich doc", styles: {} }],
          children: [],
        },
        para("Body copy"),
      ]);
      const documentId = [...(await readDocumentInventory("doc-ux-space")).entries.values()].find(entry => entry.path === "safe-rich")!.documentId;
      await updateDocumentInventory("doc-ux-space", {
        upsert: [{
          documentId,
          path: "safe-rich",
          format: { id: "worktable.rich-text", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/safe-rich.json" },
        }],
      });
      const expectDurableClaim = async (formatId: string, relativePath: string) => {
        const catalog = await buildDocumentCatalog({
          workspaceRoot: testDir,
          spaceId: "doc-ux-space",
        });
        expect(catalog.entries.find((entry) =>
          entry.kind === "document" && entry.descriptor.documentId === documentId
        )).toMatchObject({
          descriptor: { documentId, path: "safe-rich", format: { id: formatId } },
          handle: { identity: "durable", source: { relativePath } },
        });
      };

      const before = await req(
        app,
        "GET",
        "/api/spaces/doc-ux-space/docs/safe-rich?conversionCheck=include"
      );
      expect(before.status).toBe(200);
      const beforeMeta = before.json as {
        markdownCompatible: boolean;
        collaborationCacheEpoch: string;
      };
      expect(beforeMeta.markdownCompatible).toBe(true);
      const plainRead = await req(
        app,
        "GET",
        "/api/spaces/doc-ux-space/docs/safe-rich"
      );
      expect(plainRead.status).toBe(200);
      expect(plainRead.json).toEqual({
        ...(before.json as object),
        markdownCompatible: null,
      });

      const converted = await req(
        app,
        "POST",
        "/api/spaces/doc-ux-space/docs/safe-rich/convert-to-markdown"
      );
      expect(converted.status).toBe(200);
      expect(converted.json).toMatchObject({
        ok: true,
        format: "markdown",
        storedAs: "md",
      });

      const stored = await readDoc("doc-ux-space", "safe-rich");
      expect(stored.storedAs).toBe("md");
      expect(stored.data).toContain("# Safe rich doc");
      expect(stored.data).toContain("Body copy");
      expect(existsSync(join(spacesDir, "doc-ux-space", "docs", "safe-rich.json"))).toBe(false);
      await expectDurableClaim("worktable.markdown", "docs/safe-rich.md");

      const editableAgain = await req(
        app,
        "POST",
        "/api/spaces/doc-ux-space/docs/safe-rich/convert"
      );
      expect(editableAgain.status).toBe(200);
      await expectDurableClaim("worktable.rich-text", "docs/safe-rich.json");
      const after = await req(app, "GET", "/api/spaces/doc-ux-space/docs/safe-rich");
      const afterMeta = after.json as {
        collaborationCacheEpoch: string;
        collaborationCacheEpochHistory: string[];
      };
      expect(afterMeta.collaborationCacheEpoch).not.toBe(
        beforeMeta.collaborationCacheEpoch
      );
      expect(afterMeta.collaborationCacheEpochHistory).toContain(
        beforeMeta.collaborationCacheEpoch
      );

      const savedAgain = await req(
        app,
        "POST",
        "/api/spaces/doc-ux-space/docs/safe-rich/convert-to-markdown"
      );
      expect(savedAgain.status).toBe(200);
      const editedAgain = await req(
        app,
        "POST",
        "/api/spaces/doc-ux-space/docs/safe-rich/convert"
      );
      expect(editedAgain.status).toBe(200);
      const afterSecondCycle = await req(
        app,
        "GET",
        "/api/spaces/doc-ux-space/docs/safe-rich"
      );
      const secondCycleMeta = afterSecondCycle.json as {
        collaborationCacheEpochHistory: string[];
      };
      expect(secondCycleMeta.collaborationCacheEpochHistory).toEqual(
        expect.arrayContaining([
          beforeMeta.collaborationCacheEpoch,
          afterMeta.collaborationCacheEpoch,
        ])
      );
    }, 20_000);

    it("rejects formatting Markdown cannot preserve without changing the doc", async () => {
      const blocks = [
        {
          type: "paragraph",
          props: { textColor: "red" },
          content: [{ type: "text", text: "Keep the color", styles: {} }],
          children: [],
        },
      ];
      await writeDoc("doc-ux-space", "rich-formatting", blocks);
      const storedBefore = await readDoc("doc-ux-space", "rich-formatting");

      const before = await req(app, "GET", "/api/spaces/doc-ux-space/docs/rich-formatting?conversionCheck=include");
      expect((before.json as { markdownCompatible: boolean }).markdownCompatible).toBe(false);

      const converted = await req(
        app,
        "POST",
        "/api/spaces/doc-ux-space/docs/rich-formatting/convert-to-markdown"
      );
      expect(converted.status).toBe(422);
      expect(converted.json).toMatchObject({ code: "MARKDOWN_INCOMPATIBLE" });

      const stored = await readDoc("doc-ux-space", "rich-formatting");
      expect(stored.storedAs).toBe("json");
      expect(stored.data).toEqual(storedBefore.data);
    });

    it("keeps the action unavailable for block-only annotation anchors", async () => {
      await writeDoc("doc-ux-space", "annotated-rich", [
        para("Keep this annotation anchored"),
      ]);
      const stored = await readDoc("doc-ux-space", "annotated-rich");
      const blockId = (stored.data as Array<{ id: string }>)[0]!.id;
      await createAnnotation("doc-ux-space", {
        target: {
          type: "block",
          docPath: "annotated-rich",
          blockId,
        },
        category: "comment",
        body: "Block comment",
      });

      const before = await req(
        app,
        "GET",
        "/api/spaces/doc-ux-space/docs/annotated-rich?conversionCheck=include"
      );
      expect(
        (before.json as { markdownCompatible: boolean }).markdownCompatible
      ).toBe(false);

      const converted = await req(
        app,
        "POST",
        "/api/spaces/doc-ux-space/docs/annotated-rich/convert-to-markdown"
      );
      expect(converted.status).toBe(422);
      expect((await readDoc("doc-ux-space", "annotated-rich")).storedAs).toBe(
        "json"
      );
    });
  });

  // ── Untitled quick-create ──────────────────────────────

  describe("POST /api/spaces/:spaceId/docs with Untitled", () => {
    it("dedupes repeated Untitled creates", async () => {
      const first = await req(app, "POST", "/api/spaces/doc-ux-space/docs", {
        title: "Untitled",
      });
      const second = await req(app, "POST", "/api/spaces/doc-ux-space/docs", {
        title: "Untitled",
      });
      const third = await req(app, "POST", "/api/spaces/doc-ux-space/docs", {
        title: "Untitled",
      });

      expect(first.status).toBe(201);
      expect((first.json as { path: string }).path).toBe("untitled");
      expect((second.json as { path: string }).path).toBe("untitled-2");
      expect((third.json as { path: string }).path).toBe("untitled-3");
    });
  });

  // ── Manual doc order ───────────────────────────────────

  describe("PUT /api/spaces/:spaceId/doc-order", () => {
    it("lets a content-scoped agent edit Space metadata but not the order", async () => {
      const asAgent = (path: string, body: unknown) =>
        app.fetch(
          new Request(`http://localhost${path}`, {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              "x-test-scopes": DEFAULT_AGENT_TOKEN_SCOPES.join(","),
            },
            body: JSON.stringify(body),
          })
        );
      expect((await asAgent("/api/spaces/doc-ux-space", { name: "Renamed" })).status).toBe(200);
      expect((await readSpace("doc-ux-space")).data?.name).toBe("Renamed");
      expect(
        (await asAgent("/api/spaces/doc-ux-space/doc-order", { order: ["a"] })).status
      ).toBe(403);
    });

    it("survives an unrelated space metadata update", async () => {
      await req(app, "PUT", "/api/spaces/doc-ux-space/doc-order", {
        order: ["b", "a"],
      });
      await req(app, "PUT", "/api/spaces/doc-ux-space", { name: "Renamed" });

      const onDisk = await readSpace("doc-ux-space");
      expect(onDisk.data?.name).toBe("Renamed");
      expect(onDisk.data?.settings["docOrder"]).toEqual(["b", "a"]);
    });

    it("doc rename moves the Doc's folder and its order entries with it", async () => {
      // "guide" is BOTH a doc and a folder; the folder is the Doc's, so its
      // children move with it and keep their place in the order.
      await req(app, "PUT", "/api/spaces/doc-ux-space/docs/guide", { content: [] });
      await req(app, "PUT", "/api/spaces/doc-ux-space/docs/guide/intro", { content: [] });
      await req(app, "PUT", "/api/spaces/doc-ux-space/doc-order", {
        order: ["guide", "guide/intro"],
      });

      await req(app, "POST", "/api/spaces/doc-ux-space/docs/guide/rename", {
        newPath: "manual",
        scope: "document",
      });

      const onDisk = await readSpace("doc-ux-space");
      expect(onDisk.data?.settings["docOrder"]).toEqual(["manual", "manual/intro"]);
    });

    it("folder rename migrates nested and folder order entries", async () => {
      await req(app, "PUT", "/api/spaces/doc-ux-space/docs/proj/one", { content: [] });
      await req(app, "PUT", "/api/spaces/doc-ux-space/docs/proj/two", { content: [] });
      await req(app, "PUT", "/api/spaces/doc-ux-space/doc-order", {
        order: ["proj", "proj/two", "proj/one"],
      });

      await req(app, "POST", "/api/spaces/doc-ux-space/docs/proj/rename", {
        newPath: "work",
      });

      const onDisk = await readSpace("doc-ux-space");
      expect(onDisk.data?.settings["docOrder"]).toEqual([
        "work",
        "work/two",
        "work/one",
      ]);
    });
  });
});
