/**
 * Round trips a BlockNote upgrade must not change: Markdown as written, a
 * room's export, and edits that touch one block.
 */

import { describe, it, expect } from "bun:test";
import fc from "fast-check";
import * as Y from "yjs";
import { normalizeMermaidBlocks } from "@worktable/types";

import { blocksToMarkdown, markdownToBlocks } from "./markdown.ts";
import {
  FRAGMENT_NAME,
  canonicalizeBlocks,
  canonicalizeBlocksForWrite,
  getServerEditor,
} from "./blocknote.ts";
import { projectBlocks, spliceBlockEdits, spliceBlockReplacement } from "./markdown-edit.ts";

// ── Helpers ──────────────────────────────────────────────

const text = (t: string, styles: Record<string, unknown> = {}) => [
  { type: "text", text: t, styles },
];

// ── Fixture corpus: every block type the server schema supports ──

const paragraphWithStyles = {
  type: "paragraph",
  content: [
    { type: "text", text: "plain ", styles: {} },
    { type: "text", text: "bold", styles: { bold: true } },
    { type: "text", text: " ", styles: {} },
    { type: "text", text: "italic", styles: { italic: true } },
    { type: "text", text: " ", styles: {} },
    { type: "text", text: "mono", styles: { code: true } },
    { type: "text", text: " ", styles: {} },
    { type: "link", href: "https://example.com", content: text("a link") },
  ],
};
const heading1 = { type: "heading", props: { level: 1 }, content: text("Heading one") };
const heading2 = { type: "heading", props: { level: 2 }, content: text("Heading two") };
const heading3 = { type: "heading", props: { level: 3 }, content: text("Heading three") };
const bulletItem = { type: "bulletListItem", content: text("bullet item") };
const numberedItem = { type: "numberedListItem", content: text("numbered item") };
const checkedItem = { type: "checkListItem", props: { checked: true }, content: text("done task") };
const uncheckedItem = { type: "checkListItem", props: { checked: false }, content: text("open task") };
const quoteBlock = { type: "quote", content: text("quoted wisdom") };
const tableBlock = {
  type: "table",
  content: {
    type: "tableContent",
    rows: [
      { cells: [text("Name"), text("Role")] },
      { cells: [text("Ada"), text("Engineer")] },
    ],
  },
};
const imageBlock = {
  type: "image",
  props: { url: "https://example.com/pic.png", caption: "A picture" },
};
const codeBlock = {
  type: "codeBlock",
  props: { language: "typescript" },
  content: text("const x: number = 1;"),
};
// Mermaid block props (shared spec in @worktable/types): data / title /
// collapsed / locked — collapsed and locked are STRING booleans.
const mermaidBlock = {
  type: "mermaid",
  props: { data: "graph TD; A-->B", title: "Flow", collapsed: "true", locked: "false" },
};

const corpus = [
  paragraphWithStyles,
  heading1,
  heading2,
  heading3,
  bulletItem,
  numberedItem,
  checkedItem,
  uncheckedItem,
  quoteBlock,
  tableBlock,
  imageBlock,
  codeBlock,
  mermaidBlock,
];

// Hand-written markdown exercising the same constructs as the corpus.
const markdownFixture = [
  "# Heading one",
  "",
  "Some **bold**, *italic*, `mono`, and [a link](https://example.com).",
  "",
  "## Heading two",
  "",
  "### Heading three",
  "",
  "* bullet item",
  "",
  "1. numbered item",
  "",
  "* [x] done task",
  "* [ ] open task",
  "",
  "> quoted wisdom",
  "",
  "| Name       | Role       |",
  "| ---------- | ---------- |",
  "| Ada        | Engineer   |",
  "",
  "![A picture](https://example.com/pic.png)",
  "",
  "```typescript",
  "const x: number = 1;",
  "```",
  "",
  "```mermaid",
  "graph TD; A-->B",
  "```",
  "",
].join("\n");

// ── markdown → blocks → markdown ──────────────────────

describe("markdown → blocks → markdown stability", () => {
  it("Markdown written by hand comes back as written, and stays that way", async () => {
    const blocks1 = await markdownToBlocks(markdownFixture);
    const gen1 = await blocksToMarkdown(blocks1);
    expect(gen1).toBe(markdownFixture);
    const blocks2 = await markdownToBlocks(gen1);
    const gen2 = await blocksToMarkdown(blocks2);
    expect(gen2).toBe(gen1);
  });
});

// ── A collaborative room exports canonical blocks ────
//
// Collaborative saves write a room's export without canonicalizing it again,
// which is sound only while the export already is the canonical form. A room
// holding a Mermaid code block is the known exception; saves send it through
// full canonicalization.

describe("a collaborative room's export", () => {
  const nested = {
    type: "bulletListItem",
    content: text("parent item"),
    children: [
      { type: "numberedListItem", content: text("child item"), children: [quoteBlock] },
      { type: "paragraph", content: [{ type: "text", text: "line one\nline two", styles: {} }] },
    ],
  };

  it("is unchanged by canonicalization, before and after typing", async () => {
    const editor = await getServerEditor();
    const pool = [...corpus, nested, ...(await markdownToBlocks(markdownFixture))];
    const edit = fc.record({
      node: fc.nat(),
      offset: fc.nat(),
      text: fc.string({ unit: fc.constantFrom("a", "b", " ", "é"), maxLength: 4 }),
      mark: fc.constantFrom(null, "bold", "italic", "strike"),
      remove: fc.nat({ max: 3 }),
    });

    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...pool), { minLength: 1, maxLength: 8 }),
        fc.array(edit, { maxLength: 6 }),
        async (blocks, edits) => {
          // Opened the way a room opens a stored document.
          const room: Y.Doc = editor.blocksToYDoc(
            normalizeMermaidBlocks(blocks).blocks,
            FRAGMENT_NAME
          );
          try {
            const opened = editor.yDocToBlocks(room, FRAGMENT_NAME);
            expect(await canonicalizeBlocksForWrite(opened)).toEqual(opened);

            // Typing and deleting in inline text, as an editor's updates do.
            const texts = inlineTexts(room.getXmlFragment(FRAGMENT_NAME));
            if (texts.length > 0) {
              room.transact(() => {
                for (const change of edits) {
                  const node = texts[change.node % texts.length]!;
                  const at = change.offset % (node.length + 1);
                  node.delete(at, Math.min(change.remove, node.length - at));
                  node.insert(at, change.text, change.mark ? { [change.mark]: {} } : {});
                }
              });
            }
            const typed = editor.yDocToBlocks(room, FRAGMENT_NAME);
            expect(await canonicalizeBlocksForWrite(typed)).toEqual(typed);
          } finally {
            room.destroy();
          }
        }
      ),
      { numRuns: 60 }
    );
  });
});

/** Text nodes of blocks with inline content (code blocks take no marks). */
function inlineTexts(parent: Y.XmlFragment | Y.XmlElement): Y.XmlText[] {
  const texts: Y.XmlText[] = [];
  for (const child of parent.toArray()) {
    if (child instanceof Y.XmlText) texts.push(child);
    else if (child instanceof Y.XmlElement && child.nodeName !== "codeBlock") {
      texts.push(...inlineTexts(child));
    }
  }
  return texts;
}

// ── Exact-text edits through the Markdown projection ───

/** Every node by id, with children reduced to ids so each node is compared on its own. */
function nodesById(blocks: any[], into = new Map<string, string>()): Map<string, string> {
  for (const block of blocks) {
    into.set(
      block.id,
      JSON.stringify({ ...block, children: (block.children ?? []).map((child: any) => child.id) })
    );
    nodesById(block.children ?? [], into);
  }
  return into;
}

const run = (t: string, styles: Record<string, unknown> = {}) => ({ type: "text", text: t, styles });

// One node of every kind agents meet in rich Docs, with formatting Markdown cannot show.
const richCorpus = [
  { type: "heading", props: { level: 1 }, content: [run("Project brief")] },
  {
    type: "paragraph",
    content: [
      run("See "),
      { type: "link", href: "https://example.com", content: [run("the site")] },
      run(" and "),
      run("bold", { bold: true }),
      run(" with "),
      run("code()", { code: true }),
      run("."),
    ],
  },
  { type: "paragraph", content: [run("Red words", { textColor: "red" }), run(" then plain.")] },
  {
    type: "paragraph",
    props: { backgroundColor: "yellow", textAlignment: "center" },
    content: [run("Centered highlight")],
  },
  { type: "paragraph", content: [run("Underlined", { underline: true }), run(" tail")] },
  {
    type: "bulletListItem",
    content: [run("Parent bullet")],
    children: [{ type: "bulletListItem", props: { textColor: "blue" }, content: [run("Blue child")] }],
  },
  { type: "bulletListItem", content: [run("Second bullet")] },
  { type: "numberedListItem", content: [run("First step")] },
  { type: "numberedListItem", content: [run("Second step")] },
  { type: "checkListItem", props: { checked: true }, content: [run("Done task")] },
  { type: "checkListItem", props: { checked: false }, content: [run("Open task")] },
  {
    type: "toggleListItem",
    content: [run("Toggle")],
    children: [{ type: "paragraph", content: [run("Hidden detail")] }],
  },
  {
    type: "heading",
    props: { level: 2, isToggleable: true },
    content: [run("Toggle heading")],
    children: [{ type: "paragraph", content: [run("Under toggle heading")] }],
  },
  { type: "quote", content: [run("Quoted wisdom")] },
  { type: "codeBlock", props: { language: "typescript" }, content: [run("const x = 1;\nconst y = 2;")] },
  { type: "mermaid", props: { data: "graph TD; A-->B", title: "Flow" } },
  {
    type: "table",
    content: {
      type: "tableContent",
      columnWidths: [120, 200],
      headerRows: 1,
      rows: [
        { cells: [[run("Name")], [run("Role")]] },
        { cells: [[run("Ada")], [run("Engineer")]] },
      ],
    },
  },
  { type: "image", props: { url: "https://example.com/pic.png", caption: "A picture", previewWidth: 320 } },
  { type: "divider" },
  { type: "file", props: { url: "https://example.com/spec.pdf", name: "spec.pdf" } },
  { type: "heading", props: { level: 3 }, content: [run("Notes")] },
  { type: "paragraph", content: [run("Closing line")] },
  { type: "paragraph", content: [] },
];

describe("exact-text edits keep every block the edit does not touch", () => {
  // [edited node, oldText, newText]; null newText: Markdown cannot represent the node intact.
  const cases: Array<[string, string, string | null]> = [
    ["heading", "# Project brief", "# Project summary"],
    ["link text", "the site", "our site"],
    ["colored text", "Red words", "Red letters"],
    ["block colors and alignment", "Centered highlight", "Centered note"],
    ["underlined text", " tail", " end"],
    ["nested colored child", "Blue child", "Blue kid"],
    ["bullet", "Second bullet", "Next bullet"],
    ["numbered item", "Second step", "Final step"],
    ["checklist item", "[ ] Open task", "[x] Open task"],
    ["toggle", "* Toggle", "* Toggle here"],
    ["toggle child", "Hidden detail", "Hidden details"],
    ["quote", "Quoted wisdom", "Quoted insight"],
    ["code", "const y = 2;", "const y = 3;"],
    ["titled Mermaid diagram", "graph TD; A-->B", "graph TD; A-->C"],
    ["table with column widths", "| Ada        |", "| Grace      |"],
    ["image with width", "A picture", "A photo"],
    ["closing paragraph", "Closing line", "Closing remark"],
    ["toggle heading's child", "Under toggle heading", "Under the toggle heading"],
    ["file", "[spec.pdf]", null],
    // Text that crosses a toggle heading into its children cannot say which is which.
    ["toggle heading with children", "## Toggle heading\n\nUnder", null],
  ];

  it("changes exactly the edited node, and the result reads back as the edited Markdown", async () => {
    const stored = (await canonicalizeBlocks(richCorpus)) as any[];
    const before = nodesById(stored);
    expect(before.size).toBe(26);

    for (const [name, oldText, newText] of cases) {
      if (newText === null) {
        await expect(
          spliceBlockEdits(stored, [{ oldText, newText: `${oldText}!` }])
        ).rejects.toMatchObject({ code: "unsupported_block" });
        continue;
      }
      const result = await spliceBlockEdits(stored, [{ oldText, newText }]);
      const after = (await canonicalizeBlocks(result.blocks)) as any[];
      const afterNodes = nodesById(after);
      const changed = [...before].filter(([id, node]) => afterNodes.get(id) !== node);
      expect({ name, changed: changed.length, nodes: afterNodes.size }).toEqual({
        name,
        changed: 1,
        nodes: before.size,
      });
      expect({ name, markdown: (await projectBlocks(after)).markdown }).toEqual({
        name,
        markdown: result.editedMarkdown,
      });
    }

    // A field another version wrote is never dropped by an edit to its block.
    const foreign = [
      { id: "a", type: "paragraph", props: { foreignProp: "x" }, content: [run("Keep me")], children: [] },
    ];
    await expect(
      spliceBlockEdits(foreign, [{ oldText: "Keep me", newText: "Kept" }])
    ).rejects.toMatchObject({ code: "unsupported_block" });

    // What Markdown cannot show stays with the edited block.
    const colored = await spliceBlockEdits(stored, [{ oldText: "Red words", newText: "Red letters" }]);
    expect(colored.blocks[2].content[0]).toMatchObject({ text: "Red letters", styles: { textColor: "red" } });
    const table = await spliceBlockEdits(stored, [{ oldText: "| Ada        |", newText: "| Grace      |" }]);
    expect(table.blocks[16].content.columnWidths).toEqual([120, 200]);
    const centered = await spliceBlockEdits(stored, [{ oldText: "Centered highlight", newText: "Centered note" }]);
    expect(centered.blocks[3].props).toMatchObject({ backgroundColor: "yellow", textAlignment: "center" });
    expect(centered.changed).toEqual({ kept: 25, modified: [stored[3].id], inserted: 0, removed: 0 });

    // An insertion adds one node; two distant edits change only their own nodes.
    const inserted = await spliceBlockEdits(stored, [
      { oldText: "# Project brief\n", newText: "# Project brief\n\nInserted paragraph.\n" },
    ]);
    const insertedNodes = nodesById((await canonicalizeBlocks(inserted.blocks)) as any[]);
    expect([...before].every(([id, node]) => insertedNodes.get(id) === node)).toBe(true);
    expect(insertedNodes.size).toBe(before.size + 1);

    // Deleting a block next to an edited one never hands its id to the edited text.
    const merged = await spliceBlockEdits(stored, [
      { oldText: "Centered highlight\n\nUnderlined tail", newText: "Underlined end" },
    ]);
    expect(merged.removedIds).toEqual([stored[3].id]);
    expect(merged.changed.modified).toEqual([stored[4].id]);

    const distant = await spliceBlockEdits(stored, [
      { oldText: "Project brief", newText: "Project plan" },
      { oldText: "Closing line", newText: "Closing note" },
    ]);
    const distantNodes = nodesById((await canonicalizeBlocks(distant.blocks)) as any[]);
    expect([...before].filter(([id, node]) => distantNodes.get(id) !== node)).toHaveLength(2);
  }, 20_000);

  async function changedNodes(before: any[], after: any[]): Promise<string[]> {
    const old = nodesById(before);
    const next = nodesById((await canonicalizeBlocks(after)) as any[]);
    return [...old].filter(([id, node]) => next.get(id) !== node).map(([id]) => id);
  }

  it("edits list items with nested paragraphs and hard breaks without touching their neighbours", async () => {
    const stored = (await canonicalizeBlocks([
      { type: "bulletListItem", content: [run("first item")] },
      {
        type: "bulletListItem",
        content: [run("par")],
        children: [{ type: "paragraph", content: [run("child para")] }],
      },
      { type: "bulletListItem", content: [run("line one\nline two")] },
      { type: "bulletListItem", content: [run(" leading space")] },
      { type: "bulletListItem", content: [run("last")] },
    ])) as any[];
    const { markdown } = await projectBlocks(stored);
    // Nested blocks are indented under their item; hard breaks continue it.
    expect(markdown).toContain("* par\n\n  child para\n");
    expect(markdown).toContain("* line one\\\n  line two\n");

    const first = await spliceBlockEdits(stored, [{ oldText: "first item", newText: "first thing" }]);
    expect(await changedNodes(stored, first.blocks)).toEqual([stored[0].id]);

    const child = await spliceBlockEdits(stored, [{ oldText: "child para", newText: "child note" }]);
    expect(await changedNodes(stored, child.blocks)).toEqual([stored[1].children[0].id]);

    const broken = await spliceBlockEdits(stored, [{ oldText: "line two", newText: "line 2" }]);
    expect(await changedNodes(stored, broken.blocks)).toEqual([stored[2].id]);
    expect(broken.blocks[2].content).toEqual([{ type: "text", text: "line one\nline 2", styles: {} }]);

    // Rewriting the document with its own text changes nothing; one changed
    // item changes one node and keeps the nesting.
    expect(await changedNodes(stored, (await spliceBlockReplacement(stored, markdown)).blocks)).toEqual([]);
    const rewritten = await spliceBlockReplacement(stored, markdown.replace("last", "final"));
    expect(rewritten.formattingDropped).toEqual([]);
    expect(await changedNodes(stored, rewritten.blocks)).toEqual([stored[4].id]);

    // Deleting only a parent item's line keeps its nested items, ids and all.
    const nested = (await canonicalizeBlocks([
      {
        type: "bulletListItem",
        content: [run("parent")],
        children: [
          { type: "bulletListItem", content: [run("child one")], children: [{ type: "bulletListItem", content: [run("grandchild")] }] },
          { type: "paragraph", content: [] },
          { type: "bulletListItem", content: [run("child two")] },
        ],
      },
      { type: "bulletListItem", content: [run("solo parent")], children: [{ type: "bulletListItem", content: [run("only child")] }] },
    ])) as any[];
    const promoted = await spliceBlockEdits(nested, [{ oldText: "* parent\n", newText: "" }]);
    expect(promoted.blocks.slice(0, 3)).toEqual(nested[0].children);
    expect(promoted.removedIds).toEqual([nested[0].id]);
    expect(promoted.changed).toMatchObject({ inserted: 0, removed: 1, modified: [] });
    const single = await spliceBlockEdits(nested, [{ oldText: "* solo parent\n", newText: "" }]);
    expect(single.blocks[1]).toEqual(nested[1].children[0]);
    expect(single.removedIds).toEqual([nested[1].id]);
  }, 20_000);

  it("keeps a moved block and pairs changed blocks only with the block they edit", async () => {
    const moved = (await canonicalizeBlocks([
      { type: "heading", props: { level: 1 }, content: [run("Title")] },
      {
        type: "paragraph",
        props: { backgroundColor: "yellow" },
        content: [run("Alpha "), run("important", { textColor: "red" })],
      },
      { type: "paragraph", content: [run("B")] },
      { type: "paragraph", content: [run("C")] },
    ])) as any[];
    const reordered = await spliceBlockReplacement(moved, "# Title\n\nB\n\nC\n\nAlpha important\n");
    expect(reordered.blocks.map((block: any) => block.id)).toEqual([
      moved[0].id,
      moved[2].id,
      moved[3].id,
      moved[1].id,
    ]);
    expect(reordered.blocks[3]).toEqual(moved[1]);
    expect(reordered.formattingDropped).toEqual([]);

    const prose = (await canonicalizeBlocks([
      { type: "paragraph", content: [run("The quarterly report covers revenue growth.")] },
      { type: "paragraph", content: [run("Hiring stays flat until spring.")] },
      { type: "paragraph", content: [run("A1")] },
      { type: "paragraph", content: [run("B1")] },
    ])) as any[];
    // Two paragraphs merged into one unrelated sentence lend it no id.
    const replaced = await spliceBlockEdits(prose, [
      {
        oldText: "The quarterly report covers revenue growth.\n\nHiring stays flat until spring.",
        newText: "Launch moves to Thursday.",
      },
    ]);
    expect(replaced.removedIds).toEqual([prose[0].id, prose[1].id]);
    expect(replaced.changed.inserted).toBe(1);
    // Short blocks rewritten slot for slot keep their ids.
    const rewritten = await spliceBlockEdits(prose, [{ oldText: "A1\n\nB1", newText: "A2\n\nB9" }]);
    expect(rewritten.changed.modified).toEqual([prose[2].id, prose[3].id]);
    expect(rewritten.removedIds).toEqual([]);
  }, 20_000);
});
