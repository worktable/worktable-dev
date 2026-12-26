import { describe, it, expect } from "bun:test";
import {
  isMarkdownSafe,
  blocksToMarkdownSafe,
} from "./markdown.ts";

describe("markdown support", () => {
  // ── isMarkdownSafe ─────────────────────────────────────

  describe("isMarkdownSafe", () => {
    it("detects mermaid UI state that a fence cannot preserve", () => {
      const result = isMarkdownSafe([
        {
          type: "mermaid",
          props: { data: "graph TD", title: "Named flow", locked: "true" },
          content: [],
          children: [],
        },
      ]);
      expect(result.safe).toBe(false);
      expect(result.lossyFields).toContain("mermaid:title");
      expect(result.lossyFields).toContain("mermaid:locked");
    });

    it("detects lossy styles and colored props inside 0.51 tableCell-object cells", () => {
      const cell = (inline: unknown[], props: Record<string, unknown>) => ({
        type: "tableCell",
        content: inline,
        props: { backgroundColor: "default", textColor: "default", textAlignment: "left", ...props },
      });
      const blocks = [
        {
          type: "table",
          props: {},
          content: {
            type: "tableContent",
            rows: [
              { cells: [cell([{ type: "text", text: "u", styles: { underline: true } }], {})] },
              { cells: [cell([{ type: "text", text: "x", styles: {} }], { backgroundColor: "red" })] },
            ],
          },
          children: [],
        },
      ];
      const result = isMarkdownSafe(blocks);
      expect(result.safe).toBe(false);
      expect(result.lossyFields).toContain("style:underline");
      expect(result.lossyFields).toContain("backgroundColor");
    });
  });

  // Real workspaces contain blocks written by other BlockNote versions
  // and by agents: unknown props, unknown styles, unknown types. The
  // converter crashes on all three; reads must not.
  describe("crash-resistant markdown conversion", () => {
    const text = (t: string) => [{ type: "text", text: t, styles: {} }];

    it("degrades unknown block types to paragraphs, keeping their text", async () => {
      const md = await blocksToMarkdownSafe([
        { id: "a", type: "alienBlock", props: { data: "zap" }, content: text("survives"), children: [] },
        { id: "b", type: "paragraph", props: {}, content: text("after"), children: [] },
      ]);
      expect(md).toContain("survives");
      expect(md).toContain("after");
    });

    it("sanitizes nested children and table cells", async () => {
      const md = await blocksToMarkdownSafe([
        {
          id: "a",
          type: "bulletListItem",
          props: {},
          content: text("parent"),
          children: [
            { id: "b", type: "paragraph", props: { weird: 1 }, content: text("child"), children: [] },
          ],
        },
        {
          id: "t",
          type: "table",
          props: {},
          content: {
            type: "tableContent",
            rows: [{ cells: [[{ type: "text", text: "cell", styles: { glow: true } }]] }],
          },
          children: [],
        },
      ]);
      expect(md).toContain("parent");
      expect(md).toContain("child");
      expect(md).toContain("cell");
    });
  });
});
