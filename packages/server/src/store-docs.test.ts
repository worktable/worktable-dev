import { writeWorkspaceManifest as writeLegacyFixtureManifest } from "./workspace.ts"
import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import fc from "fast-check"
import {
  mkdirSync,
  rmSync,
  existsSync,
  readFileSync,
  renameSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"

import {
  readDoc,
  writeDoc,
  getDocProvenance,
  listDocsDetailed,
  writeSpace,
  getDocPath,
  isPathSuppressed,
  notePathEventIfSuppressed,
  suppressPath,
  unsuppressPath,
} from "./store.ts"
import { withDocPathLock } from "./doc-path-lock.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { setAppDirOverride } from "./app-storage.ts"
import { onWorkspaceChange } from "./workspace-events.ts"
import {
  whenVersionKeyLockDepthForTests,
  withVersionKeyLock,
} from "./version-store.ts"
import type { SpaceFile } from "@worktable/types"

const testDir = join(tmpdir(), `worktable-docs-test-${Date.now()}`)
const appDir = join(tmpdir(), `worktable-docs-app-${Date.now()}`)
const spacesDir = join(testDir, "spaces")

// A valid BlockNote paragraph. writeDoc canonicalizes blocks on write (stable
// ids, default props), so tests assert on semantic text rather than exact bytes.
const para = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text, styles: {} }],
})

function makeSpace(id: string): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: `Test Space ${id}`,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

describe("doc store", () => {
  beforeEach(async () => {
    setWorkspaceRootOverride(testDir)
    setAppDirOverride(appDir)
    writeLegacyFixtureManifest({ ...ensureWorkspaceManifest(), version: 1 })
    mkdirSync(spacesDir, { recursive: true })
    await writeSpace(makeSpace("test-space"))
  })

  afterEach(() => {
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true })
    }
    if (existsSync(appDir)) {
      rmSync(appDir, { recursive: true, force: true })
    }
  })

  describe("writes", () => {
    it("preserves both sources when a Doc path is ambiguous", async () => {
      await writeDoc("test-space", "ambiguous", [para("Rich source")])
      const docs = join(spacesDir, "test-space", "docs")
      const richPath = join(docs, "ambiguous.json")
      const markdownPath = join(docs, "ambiguous.md")
      const richBefore = readFileSync(richPath, "utf8")
      writeFileSync(markdownPath, "# External source\n")

      const result = await writeDoc("test-space", "ambiguous", [
        para("Replacement"),
      ])

      expect(result.ok).toBe(false)
      expect(readFileSync(richPath, "utf8")).toBe(richBefore)
      expect(readFileSync(markdownPath, "utf8")).toBe(
        "# External source\n"
      )
    })

    it("re-writing identical id-less content is a version no-op with stable block ids", async () => {
      // Agents commonly write blocks without ids. Canonicalization inherits
      // ids positionally from the existing doc, so an idempotent re-write
      // keeps the same ids (annotation anchors survive) and the same content
      // hash (no phantom version).
      await writeDoc("test-space", "idem-doc", [para("same"), para("content")])
      const first = await getDocProvenance("test-space", "idem-doc")
      const { data: firstData } = await readDoc("test-space", "idem-doc")

      await writeDoc("test-space", "idem-doc", [para("same"), para("content")])
      const second = await getDocProvenance("test-space", "idem-doc")
      const { data: secondData } = await readDoc("test-space", "idem-doc")

      expect(second?.versionId).toBe(first!.versionId)
      expect((secondData as any[]).map((b) => b.id)).toEqual(
        (firstData as any[]).map((b) => b.id)
      )
    })

    it("an id-less insert keeps unchanged blocks' ids and never re-donates them", async () => {
      await writeDoc("test-space", "insert-doc", [para("alpha"), para("beta")])
      const { data: before } = await readDoc("test-space", "insert-doc")
      const [alphaId, betaId] = (before as any[]).map((b) => b.id)

      await writeDoc("test-space", "insert-doc", [
        para("new first"),
        para("alpha"),
        para("beta"),
      ])
      const { data: after } = await readDoc("test-space", "insert-doc")

      // The moved-but-unchanged blocks keep their ids (annotations stay put);
      // the inserted block gets a FRESH id, never a shifted existing one.
      expect((after as any[])[1].id).toBe(alphaId)
      expect((after as any[])[2].id).toBe(betaId)
      expect((after as any[])[0].id).not.toBe(alphaId)
      expect((after as any[])[0].id).not.toBe(betaId)
    })
  })

  describe("outside edits", () => {
    it("lists an outside edit that keeps the file's size and modification time", async () => {
      // Sync clients and git replace files and can restore their timestamps.
      const docsDir = join(spacesDir, "test-space", "docs")
      const file = join(docsDir, "notes.md")
      const replace = (content: string, at: Date) => {
        const staged = join(docsDir, ".notes.md.sync")
        writeFileSync(staged, content)
        utimesSync(staged, at, at)
        renameSync(staged, file)
      }
      const headings = async () =>
        (await listDocsDetailed("test-space")).find((doc) => doc.path === "notes")
          ?.headings
      const longAgo = new Date(Date.now() - 60_000)
      mkdirSync(docsDir, { recursive: true })
      replace("# Before\n", longAgo)
      expect(await headings()).toEqual(["Before"])

      replace("# Change\n", longAgo)
      expect(await headings()).toEqual(["Change"])
    })
  })

  describe("watcher suppression", () => {
    it("replays a suppressed external edit but drops the internal watcher echo", async () => {
      const docBase = resolve(spacesDir, "test-space", "docs", "replay-doc")
      const mdPath = `${docBase}.md`
      const jsonPath = `${docBase}.json`
      const events: unknown[] = []
      // Earlier tests' events can arrive late; count only this document's.
      const off = onWorkspaceChange((event) => {
        if ("docPath" in event && event.docPath === "replay-doc")
          events.push(event)
      })
      try {
        suppressPath(mdPath)
        await writeDoc("test-space", "replay-doc", "# Internal\n", {
          updatedBy: "agent",
          source: "test",
        })
        expect(notePathEventIfSuppressed(mdPath)).toBe(true)
        unsuppressPath(mdPath)
        await withDocPathLock("test-space", async () => {})
        expect(events).toEqual([])

        let releaseVersionLock!: () => void
        let reportVersionLock!: () => void
        const versionLockAcquired = new Promise<void>((resolve) => {
          reportVersionLock = resolve
        })
        const holdVersionLock = new Promise<void>((resolve) => {
          releaseVersionLock = resolve
        })
        const versionLock = withVersionKeyLock(
          "test-space",
          "docs",
          "replay-doc",
          async () => {
            reportVersionLock()
            await holdVersionLock
          }
        )
        await versionLockAcquired
        const internalWrite = writeDoc(
          "test-space",
          "replay-doc",
          "# Internal two\n",
          {
            updatedBy: "agent",
            source: "test",
          }
        )
        await whenVersionKeyLockDepthForTests(
          "test-space",
          "docs",
          "replay-doc",
          2
        )
        expect(readFileSync(mdPath, "utf8")).toBe("# Internal two\n")
        writeFileSync(mdPath, "# External wins\n")
        expect(notePathEventIfSuppressed(mdPath)).toBe(true)
        expect(notePathEventIfSuppressed(jsonPath)).toBe(true)
        releaseVersionLock()
        await Promise.all([versionLock, internalWrite])
        await withDocPathLock("test-space", async () => {})
        expect(events).toEqual([
          { type: "doc", spaceId: "test-space", docPath: "replay-doc" },
        ])
      } finally {
        if (isPathSuppressed(mdPath)) unsuppressPath(mdPath)
        if (isPathSuppressed(jsonPath)) unsuppressPath(jsonPath)
        off()
      }
    })
  })
})

// ── Path Security ────────────────────────────────────────

describe("path security", () => {
  beforeEach(async () => {
    setWorkspaceRootOverride(testDir)
    setAppDirOverride(appDir)
    writeLegacyFixtureManifest({ ...ensureWorkspaceManifest(), version: 1 })
    mkdirSync(spacesDir, { recursive: true })
    await writeSpace(makeSpace("test-space"))
  })

  afterEach(() => {
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true, force: true })
    }
    if (existsSync(appDir)) {
      rmSync(appDir, { recursive: true, force: true })
    }
  })

  it("PBT: path traversal sequences never escape the docs directory", async () => {
    const docsBase = resolve(spacesDir, "test-space", "docs")

    // Generate strings that are likely to contain traversal attempts
    const traversalArb = fc.oneof(
      fc.constant(".."),
      fc.constant("../.."),
      fc.constant("../../etc/passwd"),
      fc.constant("....//"),
      fc.constant(".../...//"),
      fc.constant("/etc/passwd"),
      fc.constant("//etc/passwd"),
      fc.stringMatching(/^[.\/\\a-zA-Z0-9_ %]{1,100}$/)
    )

    await fc.assert(
      fc.asyncProperty(traversalArb, async (input) => {
        if (input.includes("\0")) return true
        const resolved = resolve(await getDocPath("test-space", input))
        return resolved.startsWith(docsBase + sep)
      }),
      { numRuns: 1000 }
    )
  })
})
