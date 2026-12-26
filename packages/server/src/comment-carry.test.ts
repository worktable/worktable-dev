import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  annotationForReader,
  createAnnotation,
  getAnnotationContext,
  readAnnotation,
} from "./annotation-store.ts"
import {
  commentsCarried,
} from "./comment-carry.ts"
import { writeDoc, writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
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

describe("comments follow their text through edits", () => {
  let root: string
  let appDir: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "worktable-comment-carry-"))
    appDir = await mkdtemp(join(tmpdir(), "worktable-comment-carry-app-"))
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
})
