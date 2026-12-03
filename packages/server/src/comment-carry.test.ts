import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  annotationForReader,
  createAnnotation,
  getAnnotationContext,
  readAnnotation,
} from "./annotation-store.ts"
import type { Annotation } from "@worktable/types"
import {
  carriedTargets,
  carryComments,
  commentsCarried,
  noteCommentMade,
} from "./comment-carry.ts"
import {
  readRegisteredDocumentSource,
  replaceRegisteredDocument,
} from "./document-write-service.ts"
import { recordExternalDocChange, writeDoc, writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
  writeWorkspaceManifest,
} from "./workspace.ts"

const prices = (refunds: string) =>
  `# Pricing\n\nWe charge per month. Billing is monthly.\n\n## Support\n\n${refunds}\n`

const paragraph = (id: string, text: string) => ({
  id,
  type: "paragraph",
  props: {},
  content: [{ type: "text", text, styles: {} }],
  children: [],
})

for (const layout of ["Storage V2", "Storage V1"] as const) {
  describe(`comments follow their text through edits (${layout})`, () => {
    let root: string
    let appDir: string

    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), "worktable-comment-carry-"))
      appDir = await mkdtemp(join(tmpdir(), "worktable-comment-carry-app-"))
      setWorkspaceRootOverride(root)
      setAppDirOverride(appDir)
      const manifest = ensureWorkspaceManifest()
      if (layout === "Storage V1")
        writeWorkspaceManifest({ ...manifest, version: 1 })
      const now = new Date().toISOString()
      await writeSpace({
        type: "worktable.space",
        version: 1,
        id: "space",
        name: "Space",
        createdAt: now,
        updatedAt: now,
        createdBy: "test",
        settings: {},
      })
    })

    afterEach(async () => {
      await commentsCarried("space")
      setWorkspaceRootOverride(null)
      setAppDirOverride(null)
      await rm(root, { recursive: true, force: true })
      await rm(appDir, { recursive: true, force: true })
    })

    const edit = async (docPath: string, content: string | unknown[]) => {
      const written = await writeDoc("space", docPath, content)
      expect(written.ok).toBe(true)
      await commentsCarried("space")
    }

    it("stays on the copy that was edited, through edit after edit, and never moves to a copy once its words are gone", async () => {
      await writeDoc(
        "space",
        "pricing",
        prices("We charge per month. Refunds within 30 days.")
      )
      const { annotation } = await createAnnotation("space", {
        target: {
          type: "doc",
          docPath: "pricing",
          quote: "charge per month",
          prefix: "Support\nWe ",
          suffix: ". Refunds within 30 days.",
        },
        category: "comment",
        body: "Still true?",
      })

      await edit(
        "pricing",
        prices("We charge per year. Refunds within 30 days.")
      )
      expect(await getAnnotationContext("space", annotation.id)).toMatchObject({
        targetExists: true,
        startLine: 7,
        excerpt: "We charge per year. Refunds within 30 days.",
      })

      await edit(
        "pricing",
        `Intro.\n\n${prices("We charge yearly. Refunds within 30 days.")}`
      )
      const moved = await readAnnotation("space", annotation.id)
      expect(moved.target).toMatchObject({
        quote: "charge yearly",
        original: { quote: "charge per month" },
      })
      // Where it went is the Doc's text: a reader who may not read Docs
      // sees the words it was made on.
      const blind = annotationForReader(moved, ["annotations:read"]).target
      expect(blind).toMatchObject({ quote: "charge per month" })
      expect(blind).not.toHaveProperty("prefix")
      expect(blind).not.toHaveProperty("original")
      expect(await getAnnotationContext("space", annotation.id)).toMatchObject({
        targetExists: true,
        startLine: 9,
      })

      // Its sentence goes while the same words are written elsewhere: the
      // comment waits under Text Changed instead of moving to them.
      await edit(
        "pricing",
        "Intro.\n\n# Pricing\n\nWe charge yearly. Billing is yearly.\n\n## Support\n\nRefunds within 30 days.\n"
      )
      expect(await getAnnotationContext("space", annotation.id)).toMatchObject({
        targetExists: false,
        selectorMatch: "stale",
      })
      expect(
        (await readAnnotation("space", annotation.id)).target
      ).toMatchObject({ removed: true })

      // Undone, it is about its words again.
      await edit(
        "pricing",
        `Intro.\n\n${prices("We charge yearly. Refunds within 30 days.")}`
      )
      expect(await getAnnotationContext("space", annotation.id)).toMatchObject({
        targetExists: true,
        startLine: 9,
      })
    })

    it("follows a rich Doc's text into the block that holds it once the blocks are written again", async () => {
      await writeDoc("space", "notes", [
        paragraph("intro", "Intro."),
        paragraph(
          "plan",
          "The launch happens in early March for all customers."
        ),
      ])
      const { annotation } = await createAnnotation("space", {
        target: {
          type: "block",
          docPath: "notes",
          blockId: "plan",
          quote: "early March",
          prefix: "Intro.\nThe launch happens in ",
          suffix: " for all customers.",
        },
        category: "comment",
        body: "Confirm the date.",
      })

      // As when the Doc is rewritten as Markdown: new block ids.
      await edit("notes", [
        paragraph("fresh-1", "Intro, rewritten."),
        paragraph(
          "fresh-2",
          "The launch happens in late April for all customers."
        ),
      ])
      expect(
        (await readAnnotation("space", annotation.id)).target
      ).toMatchObject({
        type: "block",
        blockId: "fresh-2",
        quote: "late April",
      })
      const context = await getAnnotationContext("space", annotation.id)
      expect((context.block as { id: string }).id).toBe("fresh-2")
    })

    it("tells blocks that read the same apart by which of them is still there", async () => {
      await writeDoc("space", "same", [
        paragraph("a", "Same words."),
        paragraph("b", "Same words."),
      ])
      const on = async (blockId: string) =>
        (
          await createAnnotation("space", {
            target: {
              type: "block",
              docPath: "same",
              blockId,
              quote: "Same words",
            },
            category: "comment",
            body: `On ${blockId}`,
          })
        ).annotation.id
      const onA = await on("a")
      const onB = await on("b")
      await edit("same", [paragraph("b", "Same words.")])
      expect((await readAnnotation("space", onA)).target).toMatchObject({
        removed: true,
      })
      const kept = (await readAnnotation("space", onB)).target
      expect(kept).toMatchObject({ blockId: "b", quote: "Same words" })
      expect(kept).not.toHaveProperty("removed")
    })

    it("keeps comments on their words when a paragraph is split in two", async () => {
      await writeDoc("space", "split", [
        paragraph("a", "First sentence. Second sentence."),
      ])
      const on = async (quote: string) =>
        (
          await createAnnotation("space", {
            target: { type: "block", docPath: "split", blockId: "a", quote },
            category: "comment",
            body: quote,
          })
        ).annotation.id
      const second = await on("Second sentence.")
      const both = await on("First sentence. Second sentence.")
      await edit("split", [
        paragraph("a", "First sentence."),
        paragraph("b", "Second sentence."),
      ])
      const moved = (await readAnnotation("space", second)).target
      expect(moved).toMatchObject({ blockId: "b", quote: "Second sentence." })
      expect(moved).not.toHaveProperty("removed")
      // Across both halves now, still whole.
      const spanning = (await readAnnotation("space", both)).target
      expect(spanning).toMatchObject({
        blockId: "a",
        quote: "First sentence. Second sentence.",
      })
      expect(spanning).not.toHaveProperty("removed")
      expect(await getAnnotationContext("space", both)).toMatchObject({
        targetExists: true,
      })
    })

    it("carries a comment made between two saves that waited together", async () => {
      await writeDoc(
        "space",
        "colors",
        "# Colors\n\nThe theme is silver maple.\n"
      )
      const { annotation } = await createAnnotation("space", {
        target: { type: "doc", docPath: "colors", quote: "silver maple" },
        category: "comment",
        body: "Warmer?",
      })
      await commentsCarried("space")
      // As though the first save were still waiting its turn when the
      // comment was made on the text it wrote.
      carryComments(
        "space",
        "colors",
        "# Colors\n\nThe theme is cobalt amber.\n",
        "# Colors\n\nThe theme is silver maple.\n"
      )
      noteCommentMade("space", "colors", "a comment made elsewhere")
      carryComments(
        "space",
        "colors",
        "# Colors\n\nThe theme is silver maple.\n",
        "# Colors\n\nThe theme is velvet orchid.\n"
      )
      await commentsCarried("space")
      expect(
        (await readAnnotation("space", annotation.id)).target
      ).toMatchObject({
        quote: "velvet orchid",
      })
    })

    it("follows the saves of an editing session, which may record no version", async () => {
      const session = {
        updatedBy: "person",
        source: "browser",
        continueSession: true,
      }
      await writeDoc("space", "notes", [paragraph("plan", "We launch soon.")])
      await writeDoc(
        "space",
        "notes",
        [paragraph("plan", "We launch in March.")],
        session
      )
      const { annotation } = await createAnnotation("space", {
        target: {
          type: "block",
          docPath: "notes",
          blockId: "plan",
          quote: "March",
        },
        category: "comment",
        body: "Sure?",
      })
      const saved = await writeDoc(
        "space",
        "notes",
        [paragraph("plan", "We launch in April.")],
        session
      )
      expect(saved.ok).toBe(true)
      await commentsCarried("space")
      expect(
        (await readAnnotation("space", annotation.id)).target
      ).toMatchObject({ quote: "April" })
    })

    it("follows a change made to the file on disk", async () => {
      await writeDoc(
        "space",
        "pricing",
        prices("We charge per month. Refunds within 30 days.")
      )
      const { annotation } = await createAnnotation("space", {
        target: {
          type: "doc",
          docPath: "pricing",
          quote: "Refunds within 30 days",
        },
        category: "comment",
        body: "Which plans?",
      })
      await edit(
        "pricing",
        prices("We charge per month. Refunds within 30 days, in full.")
      )
      await writeFile(
        join(root, "spaces", "space", "docs", "pricing.md"),
        prices("We charge per month. Refunds within 14 days, in full.")
      )
      await recordExternalDocChange("space", "pricing")
      await commentsCarried("space")
      expect(
        (await readAnnotation("space", annotation.id)).target
      ).toMatchObject({
        quote: "Refunds within 14 days",
      })
    })
  })
}

describe("comments follow a document replaced through the documents API", () => {
  let root: string
  let appDir: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "worktable-comment-carry-v2-"))
    appDir = await mkdtemp(join(tmpdir(), "worktable-comment-carry-v2-app-"))
    setWorkspaceRootOverride(root)
    setAppDirOverride(appDir)
    ensureWorkspaceManifest()
    const now = new Date().toISOString()
    await writeSpace({
      type: "worktable.space",
      version: 1,
      id: "space",
      name: "Space",
      createdAt: now,
      updatedAt: now,
      createdBy: "test",
      settings: {},
    })
  })

  afterEach(async () => {
    await commentsCarried("space")
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    await rm(root, { recursive: true, force: true })
    await rm(appDir, { recursive: true, force: true })
  })

  it("carries a comment through the replacement", async () => {
    await writeDoc(
      "space",
      "pricing",
      prices("We charge per month. Refunds within 30 days.")
    )
    const { annotation } = await createAnnotation("space", {
      target: {
        type: "doc",
        docPath: "pricing",
        quote: "Refunds within 30 days",
      },
      category: "comment",
      body: "Which plans?",
    })
    const read = await readRegisteredDocumentSource({
      spaceId: "space",
      path: "pricing",
    })
    await replaceRegisteredDocument({
      spaceId: "space",
      path: "pricing",
      bytes: new TextEncoder().encode(
        prices("We charge per month. Refunds within 14 days.")
      ),
      expectedRevision: read.sourceRevision,
      updatedBy: "test",
      source: "test",
    })
    await commentsCarried("space")
    expect((await readAnnotation("space", annotation.id)).target).toMatchObject(
      {
        quote: "Refunds within 14 days",
      }
    )
  })
})

describe("carrying comments, edge cases", () => {
  const passage = (id: string, target: Record<string, unknown>) =>
    ({
      id,
      status: "open",
      target: { docPath: "d", ...target },
    }) as unknown as Annotation

  it("keeps a passage between two large rewrites where it is", () => {
    const prose = (word: string) =>
      Array.from({ length: 700 }, (_, n) => `${word}${n}`).join(" ")
    const before = `# Plan\n\n${prose("old")}\n\nThe launch stays in March.\n\n${prose("was")}\n`
    const after = `# Plan\n\n${prose("new")}\n\nThe launch stays in March.\n\n${prose("now")}\n`
    const moves = carriedTargets(
      [
        passage("a", {
          type: "doc",
          quote: "launch stays in March",
          prefix: "The ",
          suffix: ".",
        }),
      ],
      before,
      after
    )
    expect(moves.get("a")).toBeUndefined()
  })

  it("keeps a comment whose block went off the same words in another block", () => {
    const blocks = (...ids: string[]) =>
      ids.map((id) => paragraph(id, "Repeat"))
    const moves = carriedTargets(
      [
        passage("a", {
          type: "block",
          blockId: "a",
          quote: "Repeat",
          prefix: "",
          suffix: "\nRepeat",
        }),
      ],
      blocks("a", "b"),
      blocks("b", "c")
    )
    expect(moves.get("a")).toMatchObject({ removed: true })
    // Nor does one marked removed come back on another block's words.
    const removed = passage("r", {
      type: "block",
      blockId: "a",
      quote: "Repeat",
      removed: true,
    })
    expect(carriedTargets([removed], blocks("a", "b"), blocks("b")).size).toBe(
      0
    )
  })
  it("never moves a comment off a deleted block onto another, past the bound on comparisons", () => {
    // Enough other commented blocks change first to use up the bound.
    const others = Array.from({ length: 20 }, (_, n) => n)
    const before = [
      ...others.map((n) => paragraph(`x${n}`, `Note ${n} reads one way.`)),
      paragraph("a", "Repeat"),
      paragraph("b", "Repeat"),
    ]
    const after = [
      ...others.map((n) => paragraph(`x${n}`, `Note ${n} reads another way.`)),
      paragraph("b", "Repeat"),
      paragraph("c", "Repeat"),
    ]
    const moves = carriedTargets(
      [
        ...others.map((n) =>
          passage(`n${n}`, {
            type: "block",
            blockId: `x${n}`,
            quote: "reads one way",
          })
        ),
        passage("a", { type: "block", blockId: "a", quote: "Repeat" }),
      ],
      before,
      after
    )
    expect(moves.get("a")).toMatchObject({ removed: true })
  })

  it("leaves a comment made after a change to the changes after it", () => {
    const comment = passage("late", {
      type: "block",
      blockId: "b",
      quote: "Repeat",
    })
    const moves = carriedTargets(
      [comment],
      [paragraph("a", "Repeat")],
      [paragraph("a", "Repeat"), paragraph("b", "Repeat")],
      new Set(["late"])
    )
    expect(moves.size).toBe(0)
  })

  it("leaves a comment on a block a change made to the changes after it", () => {
    const comment = passage("new", {
      type: "block",
      blockId: "b",
      quote: "Repeat",
    })
    const moves = carriedTargets(
      [comment],
      [paragraph("a", "Repeat")],
      [paragraph("a", "Repeat"), paragraph("b", "Repeat")]
    )
    expect(moves.size).toBe(0)
  })
})
