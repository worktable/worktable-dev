import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeDoc } from "./store.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import { runWithTeamIdentity } from "./team-policy.ts";
import type { TokenIdentity } from "./token-store.ts";
import {
  createAnnotation,
  getAnnotationContext,
  listAnnotations,
  readAnnotation,
  renameAnnotationDocPath,
  replyAnnotation,
  resolveAnnotation,
} from "./annotation-store.ts";
import { commentsCarried } from "./comment-carry.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "worktable-annotations-"));
  setWorkspaceRootOverride(dir);
});

afterEach(async () => {
  setWorkspaceRootOverride(null);
  await rm(dir, { recursive: true, force: true });
});

const block = {
  id: "block-a",
  type: "paragraph",
  props: {},
  content: [{ type: "text", text: "Hello annotated world", styles: {} }],
  children: [],
};

describe("annotation store", () => {
  it("creates, lists, replies, resolves, and reads context", async () => {
    await writeDoc("space", "doc", [block]);

    const created = await createAnnotation("space", {
      target: { type: "block", docPath: "doc", blockId: "block-a" },
      category: "instruction",
      body: "Tighten this section.",
      author: { type: "user", id: "user", name: "User" },
    });

    expect(created.created).toBe(true);
    const listed = await listAnnotations("space", { target: { docPath: "doc" } });
    expect(listed.total).toBe(1);
    expect(listed.annotations[0]?.category).toBe("instruction");

    const reply = await replyAnnotation("space", created.annotation.id, "Done", { type: "agent", id: "agent-1" });
    expect(reply.annotation.thread).toHaveLength(1);

    const context = await getAnnotationContext("space", created.annotation.id);
    expect(context.targetExists).toBe(true);
    expect(context.selectorMatch).toBe("exact");
    expect(context.excerpt).toContain("annotated world");

    const resolved = await resolveAnnotation("space", created.annotation.id, "Applied", "agent-1");
    expect(resolved.status).toBe("resolved");
    expect((await listAnnotations("space", { target: { docPath: "doc" } })).total).toBe(0);
    expect((await listAnnotations("space", { target: { docPath: "doc" }, includeResolved: true })).total).toBe(1);
  });

  it("re-anchors to the block by quote when the blockId drifts", async () => {
    await writeDoc("space", "doc", [block]);

    const created = await createAnnotation("space", {
      target: { type: "block", docPath: "doc", blockId: "block-a", quote: "annotated world" },
      category: "comment",
      body: "Anchor me.",
      author: { type: "user", id: "user" },
    });

    // Simulate a markdown reparse: same text, fresh block id.
    await writeDoc("space", "doc", [{ ...block, id: "fresh-id-123" }]);

    const context = await getAnnotationContext("space", created.annotation.id);
    expect(context.targetExists).toBe(true);
    expect(context.selectorMatch).toBe("fuzzy");
    expect((context.block as { id: string }).id).toBe("fresh-id-123");
    expect(context.excerpt).toContain("annotated world");
  });

  it("reports stale when the quoted text no longer exists", async () => {
    await writeDoc("space", "doc", [block]);

    const created = await createAnnotation("space", {
      target: { type: "block", docPath: "doc", blockId: "block-a", quote: "annotated world" },
      category: "comment",
      body: "Anchor me.",
    });

    await writeDoc("space", "doc", [
      { ...block, id: "fresh-id-123", content: [{ type: "text", text: "totally different text", styles: {} }] },
    ]);

    const context = await getAnnotationContext("space", created.annotation.id);
    expect(context.targetExists).toBe(false);
    expect(context.selectorMatch).toBe("stale");
  });

  it("reports missing when the blockId drifts and no quote was stored", async () => {
    await writeDoc("space", "doc", [block]);

    const created = await createAnnotation("space", {
      target: { type: "block", docPath: "doc", blockId: "block-a" },
      category: "comment",
      body: "No quote.",
    });

    await writeDoc("space", "doc", [{ ...block, id: "fresh-id-123" }]);

    const context = await getAnnotationContext("space", created.annotation.id);
    expect(context.targetExists).toBe(false);
    expect(context.selectorMatch).toBe("missing");
  });

  it("finds a Markdown passage after the file is rewritten around it, and reports it stale once it's gone", async () => {
    await writeDoc("space", "notes", "# Notes\n\nIntro.\n\nThe **launch date** moves to May.\n");
    const created = await createAnnotation("space", {
      target: { type: "doc", docPath: "notes", quote: "launch date moves", prefix: "The ", suffix: " to May." },
      category: "comment",
      body: "Confirm with finance.",
    });

    await writeDoc(
      "space",
      "notes",
      "# Notes\n\nA new opening paragraph.\n\nIntro, rewritten.\n\n- The **launch date** moves to May.\n"
    );
    const moved = await getAnnotationContext("space", created.annotation.id);
    expect(moved).toMatchObject({ targetExists: true, selectorMatch: "exact", startLine: 7, endLine: 7 });
    expect(moved.excerpt).toBe("- The **launch date** moves to May.");

    await writeDoc("space", "notes", "# Notes\n\nNothing about dates here.\n");
    const gone = await getAnnotationContext("space", created.annotation.id);
    expect(gone).toMatchObject({ targetExists: false, selectorMatch: "stale" });
  });

  it("places a passage in a rich Doc by the text around a repeated quote", async () => {
    const paragraph = (id: string, text: string) => ({ ...block, id, content: [{ type: "text", text, styles: {} }] });
    await writeDoc("space", "doc", [paragraph("first", "Ship it on Monday."), paragraph("second", "Review it on Monday.")]);
    const created = await createAnnotation("space", {
      target: { type: "doc", docPath: "doc", quote: "it on Monday", prefix: "Ship it on Monday.\nReview " },
      category: "comment",
      body: "Which Monday?",
    });
    const context = await getAnnotationContext("space", created.annotation.id);
    expect(context).toMatchObject({ targetExists: true, selectorMatch: "exact" });
    expect((context.block as { id: string }).id).toBe("second");
  });

  it("keeps a comment named by its words alone on its own copy when that copy changes", async () => {
    await writeDoc("space", "notes", "# Notes\n\nWe charge per month.\n\nSupport: we charge per month.\n");
    const created = await createAnnotation("space", {
      target: { type: "doc", docPath: "notes", quote: "charge per month" },
      category: "comment",
      body: "Is this still true?",
    });
    expect(await getAnnotationContext("space", created.annotation.id)).toMatchObject({ targetExists: true, startLine: 3 });

    await writeDoc("space", "notes", "# Notes\n\nWe charge per year.\n\nSupport: we charge per month.\n");
    await commentsCarried("space");
    expect(await getAnnotationContext("space", created.annotation.id)).toMatchObject({
      targetExists: true,
      startLine: 3,
      excerpt: "We charge per year.",
    });
  });

  it("keeps the text beside a quote named alone, table cells too, for a writer who may read the Doc", async () => {
    const table = {
      id: "prices",
      type: "table",
      props: {},
      content: {
        type: "tableContent",
        rows: [{ cells: [[{ type: "text", text: "Team", styles: {} }], [{ type: "text", text: "$49", styles: {} }]] }],
      },
      children: [],
    };
    await writeDoc("space", "doc", [table, { ...block, id: "after", content: [{ type: "text", text: "Billed monthly.", styles: {} }] }]);
    const comment = () =>
      createAnnotation("space", {
        target: { type: "block", docPath: "doc", blockId: "after", quote: "Billed" },
        category: "comment",
        body: "Yearly too?",
      });
    expect((await comment()).annotation.target).toMatchObject({ prefix: "Team\n$49\n", suffix: " monthly." });
    const writer: TokenIdentity = {
      user: "owner",
      workspace: "test",
      scopes: ["annotations:read", "annotations:write"],
      agent: "claude-code@work",
      principal: { id: "token:writer", type: "agent", displayName: "Writer", authorizedBy: "local:owner" },
    };
    const blind = await runWithTeamIdentity(writer, comment);
    expect(blind.annotation.target).not.toHaveProperty("prefix");
  });

  it("moves annotation sidecars when a doc is renamed", async () => {
    await createAnnotation("space", {
      target: { type: "block", docPath: "old", blockId: "block-a" },
      category: "comment",
      body: "Move with me.",
    });

    await renameAnnotationDocPath("space", "old", "folder/new");
    const listed = await listAnnotations("space", { target: { docPath: "folder/new" }, includeResolved: true });
    expect(listed.total).toBe(1);
    const annotation = await readAnnotation("space", listed.annotations[0]!.id);
    expect("docPath" in annotation.target && annotation.target.docPath).toBe("folder/new");
  });
});
