import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { writeDoc } from "./store.ts";
import { setWorkspaceRootOverride } from "./workspace.ts";
import {
  createAnnotation,
  getAnnotationContext,
  listAnnotations,
  replyAnnotation,
  resolveAnnotation,
} from "./annotation-store.ts";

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
});
