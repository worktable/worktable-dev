import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  mkdtemp,
  mkdir,
  rm,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildDocumentCatalog } from "./document-catalog.ts"
import { DocumentFormatRegistry } from "./document-format-registry.ts"
import {
  mintDocumentId,
  updateDocumentInventory,
} from "./document-inventory.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { stringifyCanonicalYaml } from "./yaml.ts"

let root = ""
const spaceId = "meta"

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-document-catalog-"))
  setWorkspaceRootOverride(root)
  await mkdir(join(root, "spaces", spaceId, "docs"), { recursive: true })
  await mkdir(join(root, "spaces", spaceId, "widgets"), { recursive: true })
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  await rm(root, { recursive: true, force: true })
})

async function writeWidget(id: string, name = "Status board"): Promise<void> {
  const directory = join(root, "spaces", spaceId, "widgets", ...id.split("/"))
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, "widget.yaml"),
    stringifyCanonicalYaml({
      version: 1,
      kind: "worktable.widget",
      id,
      name,
      createdAt: "2026-08-27T00:00:00.000Z",
      updatedAt: "2026-08-27T00:00:00.000Z",
      createdBy: "test",
      metadata: {},
      runtime: { type: "html", entry: "index.html" },
      permissions: {
        network: false,
        records: {},
        state: { read: true, write: true },
      },
    })
  )
  await writeFile(join(directory, "index.html"), "<h1>Content</h1>")
}

describe("shadow document catalog", () => {
  it("enumerates current formats, names Docs by their titles, and takes JSON as a Doc only when it holds Doc blocks", async () => {
    const docs = join(root, "spaces", spaceId, "docs")
    await mkdir(join(docs, "notes"))
    await mkdir(join(docs, "agent-out"))
    await writeFile(join(docs, "notes", "brief.md"), "# Brief")
    await writeFile(
      join(docs, "plan.json"),
      JSON.stringify([
        {
          type: "heading",
          props: { level: 1 },
          content: [{ type: "text", text: "Launch plan", styles: {} }],
        },
      ])
    )
    // What a shell agent leaves: data, configuration, a half-written file.
    const data = '[{"id":1,"name":"a"},{"id":2,"name":"b"}]'
    await writeFile(join(docs, "agent-out", "data.json"), data)
    await writeFile(join(docs, "package.json"), '{"name":"tool"}')
    await writeFile(join(docs, "broken.json"), "{not blocknote")
    // Worktable already holds these: a Doc an agent overwrote with plain
    // JSON, and an uploaded file that happens to hold Doc blocks.
    const keptId = mintDocumentId()
    const configId = mintDocumentId()
    await writeFile(join(docs, "kept.json"), data)
    await writeFile(join(docs, "config.json"), "[]")
    await updateDocumentInventory(spaceId, {
      upsert: [
        {
          documentId: keptId,
          path: "kept",
          format: { id: "worktable.rich-text", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/kept.json" },
        },
        {
          documentId: configId,
          path: "config.json",
          format: { id: "worktable.file", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/config.json" },
        },
      ],
    })
    await writeFile(
      join(root, "spaces", spaceId, "widgets", "widget.yaml"),
      "stray root metadata"
    )
    await writeWidget("dashboards/status")

    const catalog = await buildDocumentCatalog({ workspaceRoot: root, spaceId })
    expect(
      catalog.entries.map((entry) =>
        entry.kind === "document"
          ? [
              entry.descriptor.path,
              entry.descriptor.format.id,
              entry.descriptor.health,
              entry.handle.identity,
              entry.descriptor.title,
            ]
          : [entry.pathKey, "conflict"]
      )
    ).toEqual([
      [
        "agent-out/data.json",
        "worktable.file",
        "supported",
        "provisional",
        "data.json",
      ],
      ["broken.json", "worktable.file", "supported", "provisional", "broken.json"],
      ["config.json", "worktable.file", "supported", "durable", "config.json"],
      [
        "dashboards/status",
        "worktable.html",
        "supported",
        "provisional",
        "Status board",
      ],
      ["kept", "worktable.rich-text", "invalid", "durable", "Kept"],
      ["notes/brief", "worktable.markdown", "supported", "provisional", "Brief"],
      ["package.json", "worktable.file", "supported", "provisional", "package.json"],
      ["plan", "worktable.rich-text", "supported", "provisional", "Launch plan"],
    ])
    const kept = catalog.entries.find(
      (entry) => entry.kind === "document" && entry.descriptor.path === "kept"
    )
    expect(kept?.kind === "document" && kept.descriptor.documentId).toBe(keptId)

    await writeFile(join(docs, "notes", "brief.md"), "Launch brief\n===\n\nBody")
    await writeFile(join(docs, "plan.json"), data)
    const titles = (await buildDocumentCatalog({ workspaceRoot: root, spaceId }))
      .entries.flatMap((entry) =>
        entry.kind === "document"
          ? [[entry.descriptor.path, entry.descriptor.title]]
          : []
      )
    // A source without an identity is what its bytes are now.
    expect(titles).toContainEqual(["notes/brief", "Launch brief"])
    expect(titles).toContainEqual(["plan.json", "plan.json"])
  })

  it("lists every visible file and Doc by its whole name once files are on", async () => {
    const docs = join(root, "spaces", spaceId, "docs")
    await mkdir(join(docs, "onboarding", "signup-flow"), { recursive: true })
    await mkdir(join(docs, ".git"))
    // Hidden Docs, made on disk or by an earlier Worktable that recorded one.
    await mkdir(join(docs, ".notes"))
    await writeFile(join(docs, ".notes", "plan.md"), "# Plan")
    await writeFile(join(docs, ".hidden.md"), "# Hidden")
    await updateDocumentInventory(spaceId, {
      upsert: [
        {
          documentId: mintDocumentId(),
          path: ".notes/plan",
          format: { id: "worktable.markdown", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/.notes/plan.md" },
        },
      ],
    })
    await writeFile(join(docs, "onboarding", "signup-flow.md"), "# Signup flow")
    await writeFile(
      join(docs, "onboarding", "signup-flow", "signup-error.png"),
      "png"
    )
    await writeFile(join(docs, "feedback.csv"), "id,score\n007,5\n")
    await writeFile(join(docs, ".DS_Store"), "")
    await writeFile(join(docs, ".git", "HEAD"), "ref")

    const listed = async () =>
      (await buildDocumentCatalog({ workspaceRoot: root, spaceId })).entries.map(
        (entry) =>
          entry.kind === "document"
            ? [
                entry.descriptor.path,
                entry.descriptor.format.id,
                entry.descriptor.title,
                entry.handle.storageProfile,
              ]
            : [entry.pathKey, "conflict"]
      )

    const previous = process.env["WORKTABLE_FILES"]
    try {
      process.env["WORKTABLE_FILES"] = "0"
      expect(await listed()).toEqual([
        [
          "onboarding/signup-flow",
          "worktable.markdown",
          "Signup flow",
          "legacy-doc-file",
        ],
      ])

      process.env["WORKTABLE_FILES"] = "1"
      expect(await listed()).toEqual([
        ["feedback.csv", "worktable.file", "feedback.csv", "legacy-doc-file"],
        [
          "onboarding/signup-flow",
          "worktable.markdown",
          "Signup flow",
          "legacy-doc-file",
        ],
        [
          "onboarding/signup-flow/signup-error.png",
          "worktable.file",
          "signup-error.png",
          "legacy-doc-file",
        ],
      ])

      // A file that gained an identity takes no part in the Space once files
      // are off: it is not listed, and a Doc at its path is not in conflict.
      await writeFile(join(docs, "report.png"), "png")
      await writeFile(join(docs, "report.png.md"), "# Report")
      await updateDocumentInventory(spaceId, {
        upsert: [
          {
            documentId: mintDocumentId(),
            path: "report.png",
            format: { id: "worktable.file", sourceVersion: 1 },
            source: { kind: "file", relativePath: "docs/report.png" },
          },
        ],
      })
      expect((await listed()).find(([path]) => path === "report.png")).toEqual(
        ["report.png", "conflict"]
      )
      process.env["WORKTABLE_FILES"] = "0"
      expect(await listed()).toEqual([
        [
          "onboarding/signup-flow",
          "worktable.markdown",
          "Signup flow",
          "legacy-doc-file",
        ],
        ["report.png", "worktable.markdown", "Report", "legacy-doc-file"],
      ])
    } finally {
      if (previous === undefined) delete process.env["WORKTABLE_FILES"]
      else process.env["WORKTABLE_FILES"] = previous
    }
  })

  it("keeps missing, newer, and unknown inventoried formats visible and inert", async () => {
    const newerId = mintDocumentId()
    const unknownId = mintDocumentId()
    const missingId = mintDocumentId()
    const docs = join(root, "spaces", spaceId, "docs")
    await writeFile(join(docs, "newer.source"), "newer")
    await writeFile(join(docs, "unknown.source"), "unknown")
    await updateDocumentInventory(spaceId, {
      upsert: [
        {
          documentId: newerId,
          path: "future/newer",
          format: { id: "worktable.markdown", sourceVersion: 2 },
          source: { kind: "file", relativePath: "docs/newer.source" },
        },
        {
          documentId: unknownId,
          path: "future/unknown",
          format: { id: "future.binary", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/unknown.source" },
        },
        {
          documentId: missingId,
          path: "future/missing",
          format: { id: "future.canvas", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/missing.canvas" },
        },
      ],
    })

    const catalog = await buildDocumentCatalog({ workspaceRoot: root, spaceId })
    const health = Object.fromEntries(
      catalog.entries.map((entry) =>
        entry.kind === "document"
          ? [entry.descriptor.path, entry.descriptor.health]
          : [entry.pathKey, "ambiguous"]
      )
    )
    expect(health).toEqual({
      "future/missing": "invalid",
      "future/newer": "unsupported-version",
      "future/unknown": "unsupported-format",
    })

    const noHandlers = await buildDocumentCatalog({
      workspaceRoot: root,
      spaceId,
      registry: new DocumentFormatRegistry([]),
    })
    expect(
      noHandlers.entries.every(
        (entry) =>
          entry.kind !== "document" ||
          entry.descriptor.health === "invalid" ||
          entry.descriptor.health === "unsupported-format"
      )
    ).toBe(true)
  })

  it("uses one logical namespace and honors paths reserved by aliases", async () => {
    const docs = join(root, "spaces", spaceId, "docs")
    await writeFile(join(docs, "same.md"), "markdown")
    await writeFile(join(docs, "same.json"), "[]")
    await writeFile(join(docs, "old.md"), "stale sync copy")
    await writeWidget("same", "HTML same")
    await writeWidget("old", "HTML at aliased path")
    await updateDocumentInventory(spaceId, {
      upsert: [
        {
          documentId: mintDocumentId(),
          path: "old",
          format: { id: "worktable.markdown", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/old.md" },
        },
      ],
    })
    await writeFile(
      join(root, "spaces", spaceId, "doc-aliases.json"),
      JSON.stringify({
        type: "worktable.doc-aliases",
        version: 1,
        exact: { old: "new" },
        prefixes: {},
      })
    )

    const catalog = await buildDocumentCatalog({ workspaceRoot: root, spaceId })
    expect(catalog.entries).toHaveLength(2)
    expect(catalog.entries[0]).toMatchObject({
      kind: "conflict",
      pathKey: "old",
      claims: [
        { kind: "document", format: { id: "worktable.html" } },
        { kind: "alias", path: "old", targetPath: "new" },
      ],
    })
    expect(catalog.entries[1]).toMatchObject({
      kind: "conflict",
      pathKey: "same",
    })
    if (catalog.entries[1]?.kind === "conflict") {
      expect(
        catalog.entries[1].claims.flatMap((claim) =>
          claim.kind === "document" ? [claim.format.id] : []
        )
      ).toEqual(["worktable.rich-text", "worktable.markdown", "worktable.html"])
    }
  })

  it("matches durable sources by their portable comparison key", async () => {
    const id = mintDocumentId()
    await writeFile(
      join(root, "spaces", spaceId, "docs", "Brief.md"),
      "# Brief"
    )
    await updateDocumentInventory(spaceId, {
      upsert: [
        {
          documentId: id,
          path: "Brief",
          format: { id: "worktable.markdown", sourceVersion: 1 },
          source: { kind: "file", relativePath: "docs/brief.md" },
        },
      ],
    })

    const catalog = await buildDocumentCatalog({ workspaceRoot: root, spaceId })
    expect(catalog.entries).toEqual([
      expect.objectContaining({
        kind: "document",
        descriptor: expect.objectContaining({ documentId: id, path: "Brief" }),
        handle: expect.objectContaining({
          identity: "durable",
          source: { kind: "file", relativePath: "docs/Brief.md" },
        }),
      }),
    ])
  })

  it("fails closed when Space or alias authority is invalid", async () => {
    await expect(
      buildDocumentCatalog({ workspaceRoot: root, spaceId: "../outside" })
    ).rejects.toThrow()

    await writeFile(join(root, "spaces", spaceId, "docs", "brief.md"), "brief")
    await writeFile(
      join(root, "spaces", spaceId, "doc-aliases.json"),
      "{not json"
    )

    await expect(
      buildDocumentCatalog({ workspaceRoot: root, spaceId })
    ).rejects.toThrow("Corrupt document alias file")
  })
})
