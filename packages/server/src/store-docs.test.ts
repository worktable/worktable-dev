import { writeWorkspaceManifest as writeLegacyFixtureManifest } from "./workspace.ts"
import { describe, it, expect, beforeEach, afterEach } from "bun:test"
import fc from "fast-check"
import {
  mkdirSync,
  rmSync,
  existsSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve, sep } from "node:path"

import {
  readDoc,
  writeDoc,
  writeSpace,
  getDocPath,
} from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"
import { setAppDirOverride } from "./app-storage.ts"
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
