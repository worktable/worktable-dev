import { describe, expect, it } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  BUILTIN_DOCUMENT_FORMATS,
  createBuiltinDocumentFormatRegistry,
  type DocumentOperationBudget,
} from "./document-format-registry.ts"
import { canonicalizeBlocks, serverSchema } from "./blocknote.ts"
import { markdownToBlocks } from "./markdown.ts"
import { buildWhatAgentsCanMakeBlocks } from "./starter-space.ts"

describe("document format registry", () => {

  it("takes JSON as a rich-text Doc only when it holds Doc blocks", async () => {
    const registry = createBuiltinDocumentFormatRegistry()
    const richText = registry.get(BUILTIN_DOCUMENT_FORMATS.richText)!
    const budget: DocumentOperationBudget = {
      maxInputBytes: 1024 * 1024,
      maxOutputBytes: 1024 * 1024,
      maxDepth: 128,
      maxElements: 100_000,
      timeoutMs: 1_000,
    }
    const write = (value: unknown) =>
      richText.prepareWrite!({
        bytes: new TextEncoder().encode(JSON.stringify(value)),
        sourceVersion: 1,
        budget,
        signal: new AbortController().signal,
      })

    // Every rich-text Doc the repository ships, as written and as the editor
    // saves it, and the shapes agents and earlier versions wrote.
    const fixtureDocs: unknown[] = []
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) visit(path)
        else if (/\/spaces\/[^/]+\/docs\/.+\.json$/.test(path)) {
          fixtureDocs.push(JSON.parse(readFileSync(path, "utf8")))
        }
      }
    }
    visit(resolve(import.meta.dir, "../../../fixtures/workspaces"))
    expect(fixtureDocs.length).toBeGreaterThan(0)
    const gettingStarted = await buildWhatAgentsCanMakeBlocks()
    // What a Markdown import, a conversion and an agent's Markdown write make.
    const imported = await markdownToBlocks(
      [
        "# One", "## Two", "### Three", "#### Four", "##### Five", "###### Six",
        "Text with **bold**, *italic*, ~~strike~~, `code` and [a link](https://example.com).",
        "- bullet", "  - nested", "1. first", "2. second", "5. from five",
        "- [ ] open", "- [x] done", "> quoted", "---",
        "```ts\nconst a = 1\n```", "```mermaid\ngraph TD\nA-->B\n```",
        "| A | B |\n| :-- | --: |\n| 1 | 2 |",
        "![alt](https://example.com/a.png)",
      ].join("\n\n")
    )
    // Every block type the editor knows, with every prop it has, as it saves.
    const everyType = Object.entries(
      serverSchema.blockSchema as Record<
        string,
        { content: string; propSchema: Record<string, { default?: unknown }> }
      >
    ).map(([type, config]) => ({
      type,
      props: Object.fromEntries(
        Object.entries(config.propSchema).map(([key, spec]) => [
          key,
          spec.default ?? (key === "level" ? 2 : ""),
        ])
      ),
      ...(config.content === "inline" || config.content === "plain"
        ? { content: "words" }
        : config.content === "table"
          ? { content: { type: "tableContent", rows: [{ cells: ["A", "B"] }] } }
          : {}),
    }))
    const docs: unknown[] = [
      ...fixtureDocs,
      gettingStarted,
      await canonicalizeBlocks(gettingStarted),
      imported,
      await canonicalizeBlocks(imported),
      everyType,
      await canonicalizeBlocks(everyType),
      // Props earlier Worktables wrote, which today's schema doesn't give.
      [
        {
          type: "codeBlock",
          props: {
            language: "ts",
            backgroundColor: "default",
            textColor: "default",
            textAlignment: "left",
          },
          content: "const a = 1",
        },
        {
          type: "table",
          props: { textColor: "default", backgroundColor: "default", textAlignment: "left" },
          content: { type: "tableContent", rows: [{ cells: ["A"] }] },
        },
        { type: "mermaid", props: { code: "graph TD", language: "mermaid" } },
      ],
      [],
      [{ type: "paragraph" }],
      [{ type: "paragraph", content: "Plain words" }],
      [{ type: "paragraph", content: [{ text: "Untyped text" }] }],
      [
        {
          type: "bulletListItem",
          props: { textColor: "default" },
          content: [
            { type: "link", href: "https://example.com", content: "a link" },
          ],
          children: [{ type: "checkListItem", props: { checked: true } }],
        },
      ],
      [
        {
          type: "table",
          content: {
            type: "tableContent",
            columnWidths: [null, 120],
            rows: [
              { cells: [[{ type: "text", text: "A", styles: {} }], "B"] },
              { cells: [{ type: "tableCell", content: "C" }] },
            ],
          },
        },
      ],
      [{ type: "mermaid", props: { code: "graph TD" }, content: [] }],
      [{ type: "image", props: { url: "https://example.com/a.png" } }],
    ]
    for (const doc of docs) {
      await expect(write(doc)).resolves.toBeDefined()
    }
    expect(everyType.length).toBe(
      Object.keys(serverSchema.blockSchema).length
    )

    // A field the editor would drop on its next save is refused by name.
    await expect(
      write([
        {
          type: "bulletListItem",
          props: { textColor: "default", extraFromNewerVersion: "dropped" },
          content: "words",
        },
      ])
    ).rejects.toThrow("Unknown field `extraFromNewerVersion` on bulletListItem")
    await expect(
      write([
        {
          type: "table",
          content: {
            type: "tableContent",
            rows: [{ cells: [{ type: "tableCell", props: { tint: "red" }, content: "A" }] }],
          },
        },
      ])
    ).rejects.toThrow("Unknown field `tint` on a table cell")

    // An agent's data, configuration and anything else is not a Doc.
    for (const data of [
      [{ id: 1, name: "a" }, { id: 2, name: "b" }],
      { name: "package", version: "1.0.0" },
      [1, 2, 3],
      ["a", "b"],
      [{ type: "user", name: "Ada" }],
      [{ type: "paragraph", text: "a field the editor would drop" }],
      [{ type: "paragraph", props: { nested: { value: 1 } } }],
      [{ type: "paragraph", content: [{ type: "mention", user: "x" }] }],
      [{ type: "image", content: [{ type: "text", text: "x" }] }],
      [{ type: "paragraph", children: [{ id: 3 }] }],
    ]) {
      await expect(write(data)).rejects.toThrow(
        "Rich-text source must contain Doc blocks"
      )
    }
  })
})
