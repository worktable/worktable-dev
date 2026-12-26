import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import fc from "fast-check"
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { getVersionsDir, setWorkspaceRootOverride } from "./workspace.ts"
import { versionKeyDir } from "./version-store.ts"
import {
  invalidateServerSettingsCache,
  type RetentionPolicy,
} from "./settings-store.ts"
import { runRetentionSweep } from "./version-retention.ts"
import type { DocumentId } from "@worktable/types"
import { BUILTIN_DOCUMENT_FORMATS } from "./document-format-registry.ts"
import {
  listDocumentGenerationsV2,
  writeDocumentGenerationV2,
} from "./document-version-store-v2.ts"

let appDir: string
let workspaceDir: string
const originalEnv = { ...process.env }

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "wt-retain-app-"))
  workspaceDir = mkdtempSync(join(tmpdir(), "wt-retain-ws-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  invalidateServerSettingsCache()
  delete process.env["WORKTABLE_REQUIRE_AUTH"]
  delete process.env["HOST"]
})

afterEach(() => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  invalidateServerSettingsCache()
  rmSync(appDir, { recursive: true, force: true })
  rmSync(workspaceDir, { recursive: true, force: true })
  process.env = { ...originalEnv }
})

// Mirror mintVersionId's format: an ISO timestamp with `:`/`.` → `-`, then a
// suffix. `versionIdTimestamp` reverses exactly this, so ordering + age come
// from the encoded time — no Date mocking.
function vid(date: Date, suffix: string): string {
  return `${date.toISOString().replace(/[:.]/g, "-")}-${suffix}`
}

async function writeVersionFile(
  spaceId: string,
  docPath: string,
  versionId: string
): Promise<string> {
  const dir = versionKeyDir(spaceId, "docs", docPath)
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${versionId}.json`)
  await writeFile(
    path,
    JSON.stringify({
      type: "worktable.doc-version",
      version: 1,
      id: versionId,
      spaceId,
      createdAt: new Date().toISOString(),
      after: { format: "md", storedAs: "md", contentHash: "x", content: "x" },
    })
  )
  return path
}

function remainingIds(spaceId: string, docPath: string): string[] {
  const dir = versionKeyDir(spaceId, "docs", docPath)
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .map((n) => n.replace(/\.json$/, ""))
}

const DAY = 24 * 60 * 60 * 1000

async function writeV2Generation(
  spaceId: string,
  documentId: DocumentId,
  createdAt: string,
  suffix: string,
  meaningful = false
): Promise<void> {
  await writeDocumentGenerationV2({
    workspaceRoot: workspaceDir,
    spaceId,
    documentId,
    generationId: vid(new Date(createdAt), suffix),
    logicalPath: `notes/${documentId}`,
    format: { id: BUILTIN_DOCUMENT_FORMATS.markdown, sourceVersion: 1 },
    operation: meaningful ? "checkpoint" : "update",
    createdAt,
    createdBy: "test",
    source: "retention-test",
    ...(meaningful
      ? { checkpoint: { meaningful: true, kind: "manual" as const } }
      : {}),
    authoredSource: {
      kind: "file",
      entries: [{ path: "document.md", bytes: Buffer.from(suffix) }],
    },
  })
}

// ============================================================
// Property-based invariants
// ============================================================

describe("runRetentionSweep — property invariants", () => {
  // Per-doc: distinct offsets back from a fixed base, six hours apart and up to
  // 100 days, so every snapshot has an unambiguous timestamp and age policies
  // really remove some.
  const docArb = fc.record({
    name: fc.stringMatching(/^[a-z][a-z0-9-]{0,10}$/),
    offsets: fc.uniqueArray(fc.integer({ min: 0, max: 400 }), {
      minLength: 1,
      maxLength: 8,
    }),
  })

  const policyArb: fc.Arbitrary<RetentionPolicy> = fc.oneof(
    fc.constant<RetentionPolicy>({ mode: "all" }),
    fc
      .integer({ min: 1, max: 365 })
      .map((d) => ({ mode: "age", maxAgeDays: d }) as const),
    fc
      .integer({ min: 1, max: 6 })
      .map((n) => ({ mode: "count", maxPerDoc: n }) as const)
  )

  it("holds all five invariants across random docs × timestamps × policies", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(docArb, {
          minLength: 1,
          maxLength: 4,
          selector: (d) => d.name,
        }),
        policyArb,
        async (docs, policy) => {
          // Fresh versions tree per run.
          rmSync(getVersionsDir(), { recursive: true, force: true })
          const base = Date.now()
          const spaceId = "sp"

          // A sentinel OUTSIDE the versions dir — invariant 2 (only files under
          // getVersionsDir() are touched) means it must survive every sweep.
          const sentinel = join(workspaceDir, "sentinel.json")
          await writeFile(sentinel, "keep")

          const created = new Map<string, string[]>() // doc → ids (any order)
          const tsById = new Map<string, number>()
          for (const doc of docs) {
            const ids: string[] = []
            for (const off of doc.offsets) {
              const t = base - off * (DAY / 4) - DAY / 48
              const id = vid(new Date(t), `${off}`)
              await writeVersionFile(spaceId, doc.name, id)
              ids.push(id)
              tsById.set(id, t)
            }
            created.set(doc.name, ids)
          }

          await runRetentionSweep(policy)

          // Sentinel untouched (invariant 2).
          expect(existsSync(sentinel)).toBe(true)

          for (const [name, ids] of created) {
            const survivors = remainingIds(spaceId, name)
            const sortedNewestFirst = [...ids].sort(
              (a, b) => tsById.get(b)! - tsById.get(a)!
            )
            const newest = sortedNewestFirst[0]!

            // (1) newest always present.
            expect(survivors).toContain(newest)
            // survivors ⊆ original.
            for (const s of survivors) expect(ids).toContain(s)

            if (policy.mode === "all") {
              // (4) hard no-op.
              expect(new Set(survivors)).toEqual(new Set(ids))
            } else if (policy.mode === "count") {
              const expected = sortedNewestFirst.slice(0, policy.maxPerDoc)
              expect(new Set(survivors)).toEqual(new Set(expected))
            } else {
              // Age: everything inside the window, and the newest regardless.
              const cutoff = base - policy.maxAgeDays * DAY
              const expected = sortedNewestFirst.filter(
                (id) => id === newest || tsById.get(id)! >= cutoff
              )
              expect(new Set(survivors)).toEqual(new Set(expected))
            }
          }

          // (5) idempotent — a second sweep changes nothing.
          const before = docs.map((d) => remainingIds(spaceId, d.name).sort())
          await runRetentionSweep(policy)
          const after = docs.map((d) => remainingIds(spaceId, d.name).sort())
          expect(after).toEqual(before)

          return true
        }
      ),
      { numRuns: 80 }
    )
  }, 30_000)
})

// ============================================================
// Integration — age / count / all
// ============================================================

describe("runRetentionSweep — integration", () => {
  const SP = "space1"

  it("applies count and age policies to active V2 generations", async () => {
    const countDocument = "doc_AAAAAAAAAAAAAAAAAAAAAA" as DocumentId
    const ageDocument = "doc_BBBBBBBBBBBBBBBBBBBBBB" as DocumentId
    const now = Date.now()
    for (let index = 0; index < 3; index += 1) {
      await writeV2Generation(
        SP,
        countDocument,
        new Date(now - index * DAY).toISOString(),
        `count-${index}`,
        index === 2
      )
    }

    await runRetentionSweep({ mode: "count", maxPerDoc: 1 })
    expect(
      await listDocumentGenerationsV2({
        workspaceRoot: workspaceDir,
        spaceId: SP,
        documentId: countDocument,
      })
    ).toHaveLength(2)

    await writeV2Generation(
      SP,
      ageDocument,
      new Date(now - DAY).toISOString(),
      "age-recent"
    )
    await writeV2Generation(
      SP,
      ageDocument,
      new Date(now - 60 * DAY).toISOString(),
      "age-old"
    )
    await runRetentionSweep({ mode: "age", maxAgeDays: 30 })
    const ageVersions = await listDocumentGenerationsV2({
      workspaceRoot: workspaceDir,
      spaceId: SP,
      documentId: ageDocument,
    })
    expect(ageVersions).toHaveLength(1)
    expect(ageVersions[0]?.reason).toBeUndefined()
    expect(ageVersions[0]?.createdAt).toBe(new Date(now - DAY).toISOString())
  })

  it("never deletes a legacy meaningful checkpoint", async () => {
    const now = Date.now()
    await writeVersionFile(SP, "kept", vid(new Date(now - 1 * DAY), "new"))
    const checkpoint = await writeVersionFile(
      SP,
      "kept",
      vid(new Date(now - 300 * DAY), "mark")
    )
    const marked = JSON.parse(readFileSync(checkpoint, "utf8"))
    marked.checkpoint = { meaningful: true, kind: "manual", sourceCategory: "human" }
    writeFileSync(checkpoint, JSON.stringify(marked))
    await writeVersionFile(SP, "kept", vid(new Date(now - 250 * DAY), "plain"))

    const res = await runRetentionSweep({ mode: "age", maxAgeDays: 180 })
    expect(res.filesDeleted).toBe(1)
    const ids = remainingIds(SP, "kept")
    expect(ids.some((i) => i.endsWith("-mark"))).toBe(true)
    expect(ids.some((i) => i.endsWith("-plain"))).toBe(false)
  })
})
