import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { type SpaceFile } from "@worktable/types"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import {
  prepareDocumentContent,
  MermaidDocumentValidationError,
} from "./mermaid-document.ts"
import { getDocPath, readDoc, writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const testDir = join(tmpdir(), `worktable-mermaid-document-${Date.now()}`)
const spaceId = "mermaid-pipeline"

function makeSpace(): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id: spaceId,
    name: "Mermaid Pipeline",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

describe("automatic Mermaid document pipeline", () => {
  beforeEach(async () => {
    mkdirSync(testDir, { recursive: true })
    setWorkspaceRootOverride(testDir)
    ensureWorkspaceManifest()
    await writeSpace(makeSpace())
  })

  afterEach(() => {
    setWorkspaceRootOverride(null)
    rmSync(testDir, { recursive: true, force: true })
  })

  it("rejects an invalid agent write atomically with diagram location", async () => {
    const failure = dispatchOperation("docs.write", { lifetime: "durable",
      spaceId,
      docPath: "invalid-new",
      content: "# Broken\n\n```mermaid\nflowchart TD\nA-->\n```\n",
    })

    await expect(failure).rejects.toBeInstanceOf(MermaidDocumentValidationError)
    await failure.catch((error: MermaidDocumentValidationError) => {
      expect(error.issues[0]).toMatchObject({
        code: "INVALID_MERMAID",
        representation: "markdown-fence",
        diagramIndex: 1,
        startLine: 3,
        endLine: 6,
      })
    })
    expect(existsSync(await getDocPath(spaceId, "invalid-new"))).toBe(false)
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

  it("keeps Mermaid helpers callable for HTML docs and existing clients", async () => {
    const validation = (await dispatchOperation("mermaid.validate", {
      source: "flowchart TD\nA-->B",
    })) as { ok: boolean }
    const preview = (await dispatchOperation("mermaid.preview", {
      source: "flowchart TD\nA-->B",
      theme: "light",
    })) as { ok: boolean; svg?: string }

    expect(validation.ok).toBe(true)
    expect(preview.ok).toBe(true)
    expect(preview.svg).toContain("<svg")

    const guide = (await dispatchOperation("html.guide", {
      profile: "runtime",
    })) as { guide: string }
    expect(guide.guide).toContain("worktable_mermaid")
    expect(guide.guide).toContain("preview: true")
  })
})

// Grammar variants share the actual parser; MCP write/edit atomicity is above.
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
