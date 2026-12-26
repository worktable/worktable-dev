import { describe, it, expect } from "bun:test";
import {
  isMarkdownSafe,
} from "./markdown.ts";

describe("markdown support", () => {
  // ── isMarkdownSafe ─────────────────────────────────────

  describe("isMarkdownSafe", () => {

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

    it("checks nested children", () => {
      const blocks = [
        {
          type: "bulletListItem", props: {}, content: [],
          children: [
            {
              type: "mermaid",
              props: { collapsed: "true" },
              content: [],
              children: [],
            },
          ],
        },
      ];
      const result = isMarkdownSafe(blocks);
      expect(result.safe).toBe(false);
      expect(result.lossyFields).toContain("mermaid:collapsed");
    });
  });
});
