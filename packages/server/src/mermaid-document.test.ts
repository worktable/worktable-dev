import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import { prepareDocumentContent } from "./mermaid-document.ts"
import { readDoc, writeSpace } from "./store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

const testDir = join(tmpdir(), `worktable-mermaid-document-${Date.now()}`)
const spaceId = "mermaid-pipeline"

describe("Mermaid fence grammar", () => {
  it("validates and repairs fenced diagrams in Markdown containers", async () => {
    for (const { prefix, prelude, marker, language, startLine } of [
      {
        prefix: "> ",
        prelude: "",
        marker: "```",
        language: "mermaid",
        startLine: 1,
      },
      {
        prefix: "    ",
        prelude: "- Outer item\n  - Inner item\n",
        marker: "```",
        language: "mmd",
        startLine: 3,
      },
      { prefix: "", prelude: "", marker: "~~~", language: "mmd", startLine: 1 },
    ]) {
      const content = `${prelude}${prefix}${marker}${language}\n${prefix}flowchart TD\n${prefix}A-->B\n${prefix}${marker}\n`
      const escaped = content.replaceAll(
        marker,
        [...marker].map((char) => `\\${char}`).join(""),
      )
      const result = await prepareDocumentContent(escaped, {
        validation: "strict",
      })
      expect(result.content).toBe(content)
      expect(result.repairs).toEqual([
        expect.objectContaining({ code: "ESCAPED_MERMAID_FENCE_REPAIRED" }),
      ])
      await expect(
        prepareDocumentContent(content.replace("A-->B", "A-->"), {
          validation: "strict",
        }),
      ).rejects.toMatchObject({
        issues: [
          expect.objectContaining({
            code: "INVALID_MERMAID",
            startLine,
            endLine: startLine + 3,
          }),
        ],
      })
    }
  })
})

describe("automatic Mermaid document pipeline", () => {
  beforeEach(async () => {
    mkdirSync(testDir, { recursive: true })
    setWorkspaceRootOverride(testDir)
    ensureWorkspaceManifest()
    const now = new Date().toISOString()
    await writeSpace({
      type: "worktable.space",
      version: 1,
      id: spaceId,
      name: "Mermaid Pipeline",
      createdAt: now,
      updatedAt: now,
      createdBy: "test",
      settings: {},
    })
  })

  afterEach(() => {
    setWorkspaceRootOverride(null)
    rmSync(testDir, { recursive: true, force: true })
  })

  it("keeps escaped Mermaid examples verbatim while editing unrelated content", async () => {
    const source =
      "# Mermaid syntax\n\n\\`\\`\\`mermaid\nflowchart TD\nA-->B\n\\`\\`\\`\n"
    writeFileSync(
      join(testDir, "spaces", spaceId, "docs", "literal-edit.md"),
      source
    )

    await dispatchOperation("docs.edit", {
      spaceId,
      docPath: "literal-edit",
      edits: [{ oldText: "# Mermaid syntax", newText: "# Mermaid syntax notes" }],
    })

    expect((await readDoc(spaceId, "literal-edit")).data).toBe(
      source.replace("# Mermaid syntax", "# Mermaid syntax notes")
    )
  })
})
