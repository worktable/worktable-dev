import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import fc from "fast-check"
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  recordIndex,
  setRacyFingerprintWindowForTests,
} from "./record-index.ts"
import {
  buildRecordFile,
  createRecord,
  deleteRecord,
  updateRecord,
  writeRecord,
  writeRecordCollectionSchema,
  buildRecordCollectionSchema,
} from "./record-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { stringifyCanonicalYaml } from "./yaml.ts"
import { runRecordReconcileSweep } from "./index.ts"
import { wsManager } from "./ws.ts"

let workspaceDir: string
let appDir: string

function recordFilePath(
  spaceId: string,
  collectionId: string,
  recordId: string
): string {
  return join(
    workspaceDir,
    "spaces",
    spaceId,
    "records",
    collectionId,
    `${recordId}.yaml`
  )
}

function writeRecordFileDirectly(
  spaceId: string,
  collectionId: string,
  recordId: string,
  data: Record<string, unknown>
): void {
  const record = buildRecordFile({
    id: recordId,
    collectionId,
    data,
    createdBy: "external",
  })
  mkdirSync(join(workspaceDir, "spaces", spaceId, "records", collectionId), {
    recursive: true,
  })
  writeFileSync(
    recordFilePath(spaceId, collectionId, recordId),
    stringifyCanonicalYaml(record)
  )
}

// Rows normalized for deep comparison: json key order differs between the
// write-through path (builder object) and the file-parse path (zod shape), so
// compare parsed objects, not strings.
function normalizedRows() {
  return recordIndex
    .dumpRowsForTests()
    .map((row) => ({ ...row, json: row.json ? JSON.parse(row.json) : null }))
}

describe("record index", () => {
  beforeEach(async () => {
    workspaceDir = mkdtempSync(join(tmpdir(), "worktable-recidx-ws-"))
    appDir = mkdtempSync(join(tmpdir(), "worktable-recidx-app-"))
    mkdirSync(join(workspaceDir, "spaces"), { recursive: true })
    setWorkspaceRootOverride(workspaceDir)
    setAppDirOverride(appDir)
    recordIndex.start()
    await recordIndex.whenReady()
  })

  afterEach(async () => {
    await recordIndex.whenIdle()
    recordIndex.stop()
    setRacyFingerprintWindowForTests(null)
    setWorkspaceRootOverride(null)
    setAppDirOverride(null)
    for (const dir of [workspaceDir, appDir]) {
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    }
  })

  it("detects count-neutral id and content drift", async () => {
    await createRecord("meta", "tasks", {
      id: "alpha",
      data: { title: "Alpha" },
    })
    await createRecord("meta", "tasks", { id: "beta", data: { title: "Beta" } })
    expect(await recordIndex.collectionHealth("meta", "tasks")).toMatchObject({
      state: "ready",
      canonicalFileCount: 2,
      indexedFileCount: 2,
    })

    rmSync(recordFilePath("meta", "tasks", "beta"), { force: true })
    writeRecordFileDirectly("meta", "tasks", "gamma", { title: "Gamma" })
    expect(await recordIndex.collectionHealth("meta", "tasks")).toMatchObject({
      state: "drifted",
      canonicalFileCount: 2,
      indexedFileCount: 2,
    })
    await recordIndex.reconcileCollection("meta", "tasks")

    writeRecordFileDirectly("meta", "tasks", "alpha", {
      title: "Alpha changed without an event",
    })
    expect(await recordIndex.collectionHealth("meta", "tasks")).toMatchObject({
      state: "drifted",
      canonicalFileCount: 2,
      indexedFileCount: 2,
    })
  })

  it("rejects non-canonical projection-health identities before filesystem access", async () => {
    expect(await recordIndex.collectionHealth("meta", "..")).toMatchObject({
      state: "disabled",
      canonicalFileCount: 0,
      indexedFileCount: 0,
    })
    expect(recordIndex.cachedCollectionHealth("meta", "..")).toBeNull()
  })

  it("indexes a path/embedded-identity mismatch as an actionable diagnostic", async () => {
    const mismatched = buildRecordFile({
      id: "other-id",
      collectionId: "other-collection",
      data: { title: "Mismatch" },
    })
    mkdirSync(join(workspaceDir, "spaces", "meta", "records", "tasks"), {
      recursive: true,
    })
    writeFileSync(
      recordFilePath("meta", "tasks", "expected-id"),
      stringifyCanonicalYaml(mismatched)
    )

    await recordIndex.reconcileCollection("meta", "tasks")
    expect(recordIndex.listCollection("meta", "tasks", true)).toEqual([])
    expect(recordIndex.listDiagnostics("meta", "tasks")).toEqual([
      {
        file: "expected-id.yaml",
        error:
          "Record identity does not match its canonical path (expected tasks/expected-id, found other-collection/other-id)",
      },
    ])
    expect(await recordIndex.collectionHealth("meta", "tasks")).toMatchObject({
      state: "degraded",
      canonicalFileCount: 1,
      indexedFileCount: 1,
      invalidRecordCount: 1,
    })
  })

  it("starts fresh for a different workspace root (no cache bleed)", async () => {
    await createRecord("meta", "tasks", {
      id: "alpha",
      data: { title: "Alpha" },
    })
    expect(recordIndex.listCollection("meta", "tasks", true)).toHaveLength(1)

    const otherWorkspace = mkdtempSync(join(tmpdir(), "worktable-recidx-ws2-"))
    try {
      recordIndex.stop()
      setWorkspaceRootOverride(otherWorkspace)
      mkdirSync(join(otherWorkspace, "spaces"), { recursive: true })
      recordIndex.start()
      await recordIndex.whenReady()
      expect(recordIndex.listCollection("meta", "tasks", true)).toHaveLength(0)
    } finally {
      rmSync(otherWorkspace, { recursive: true, force: true })
    }
  })

  it("a store write racing collection reconciliation survives its stale-listing prune", async () => {
    await createRecord("meta", "tasks", {
      id: "alpha",
      data: { title: "Alpha" },
    })
    const originalIngest = recordIndex.ingestFile.bind(recordIndex)
    let entered!: () => void
    let release!: () => void
    const ingestEntered = new Promise<void>((resolve) => {
      entered = resolve
    })
    const continueIngest = new Promise<void>((resolve) => {
      release = resolve
    })
    recordIndex.ingestFile = async (spaceId, collectionId, recordId) => {
      if (recordId === "alpha") {
        entered()
        await continueIngest
      }
      await originalIngest(spaceId, collectionId, recordId)
    }
    try {
      const reconciling = recordIndex.reconcileCollection("meta", "tasks")
      await ingestEntered
      await createRecord("meta", "tasks", {
        id: "mid-reconcile",
        data: { title: "Created during reconcile" },
      })
      release()
      await reconciling
      expect(
        recordIndex
          .listCollection("meta", "tasks", true)
          ?.map((record) => record.id)
          .sort()
      ).toEqual(["alpha", "mid-reconcile"])
    } finally {
      recordIndex.ingestFile = originalIngest
      release()
    }
  })

  it("the periodic sweep re-reads changed files and announces only the collections it changed", async () => {
    // Trust fingerprints of files written moments ago.
    setRacyFingerprintWindowForTests(0)
    for (const [collectionId, recordId] of [
      ["notes", "unchanged"],
      ["ideas", "edited"],
      ["plans", "kept"],
    ] as const) {
      await writeRecordCollectionSchema(
        "meta",
        buildRecordCollectionSchema({ id: collectionId, name: collectionId })
      )
      await createRecord("meta", collectionId, {
        id: recordId,
        data: { title: "Before" },
      })
    }
    await runRecordReconcileSweep()
    // Changes the watcher never reported: an edited record and a schema
    // file that no longer parses.
    writeRecordFileDirectly("meta", "ideas", "edited", { title: "After" })
    writeFileSync(
      join(workspaceDir, "spaces", "meta", "records", "plans", "schema.yaml"),
      "fields: [broken\n"
    )

    const broadcasts: { spaceId: string; collectionId?: string }[] = []
    const originalBroadcast = wsManager.broadcast.bind(wsManager)
    wsManager.broadcast = ((spaceId, message) => {
      broadcasts.push({
        spaceId,
        collectionId:
          "collectionId" in message ? message.collectionId : undefined,
      })
    }) as typeof wsManager.broadcast
    try {
      await runRecordReconcileSweep()
    } finally {
      wsManager.broadcast = originalBroadcast
    }
    expect(
      broadcasts.map((broadcast) => broadcast.collectionId).sort()
    ).toEqual(["ideas", "plans"])
    expect(
      recordIndex.listCollection("meta", "ideas", true)?.[0]?.data["title"]
    ).toBe("After")
  })

  it("re-reads a same-size rewrite that restores the file's mtime", async () => {
    setRacyFingerprintWindowForTests(0)
    const path = recordFilePath("meta", "tasks", "alpha")
    const past = new Date(Date.now() - 60_000)
    writeRecordFileDirectly("meta", "tasks", "alpha", { title: "Alpha" })
    utimesSync(path, past, past)
    await recordIndex.ingestFile("meta", "tasks", "alpha")

    // Copy and sync tools can keep the size, inode and mtime of a rewrite.
    writeFileSync(path, readFileSync(path, "utf8").replace("Alpha", "Omega"))
    utimesSync(path, past, past)
    await recordIndex.rebuild()
    expect(
      recordIndex.listCollection("meta", "tasks", true)?.[0]?.data["title"]
    ).toBe("Omega")
  })

  it("upgrades an index from before fingerprints in place", async () => {
    await createRecord("meta", "tasks", {
      id: "alpha",
      data: { title: "Fix the bridge" },
    })
    const before = normalizedRows()
    recordIndex.stop()
    // The layout an older Worktable wrote, without the fingerprint column.
    const { Database } = await import("bun:sqlite")
    const dbPath = join(appDir, "records-index")
    const dirs = (await import("node:fs")).readdirSync(dbPath)
    const db = new Database(join(dbPath, dirs[0]!, "index.db"))
    db.run("ALTER TABLE records DROP COLUMN file_fingerprint")
    db.close()

    // Rows and search are kept rather than rebuilt from scratch.
    recordIndex.start()
    expect(normalizedRows()).toEqual(before)
    await recordIndex.whenReady()
    expect(normalizedRows()).toEqual(before)
    expect(
      recordIndex.searchRecords("bridge", 10)?.map((h) => h.recordId)
    ).toEqual(["alpha"])
  })

  it("property: incremental maintenance is equivalent to a rebuild from files", async () => {
    const ids = ["a", "b", "c"] as const
    const opArb = fc.oneof(
      fc.record({
        op: fc.constant("store-write" as const),
        id: fc.constantFrom(...ids),
        value: fc.string({ maxLength: 8 }),
      }),
      fc.record({
        op: fc.constant("store-update" as const),
        id: fc.constantFrom(...ids),
        value: fc.string({ maxLength: 8 }),
      }),
      fc.record({
        op: fc.constant("store-delete" as const),
        id: fc.constantFrom(...ids),
      }),
      fc.record({
        op: fc.constant("external-write" as const),
        id: fc.constantFrom(...ids),
        value: fc.string({ maxLength: 8 }),
      }),
      fc.record({
        op: fc.constant("external-corrupt" as const),
        id: fc.constantFrom(...ids),
      }),
      fc.record({
        op: fc.constant("external-delete" as const),
        id: fc.constantFrom(...ids),
      })
    )

    await fc.assert(
      fc.asyncProperty(
        fc.array(opArb, { minLength: 1, maxLength: 12 }),
        async (ops) => {
          // Clean collection per run (same index instance, same workspace).
          rmSync(join(workspaceDir, "spaces", "meta", "records", "prop"), {
            recursive: true,
            force: true,
          })
          await recordIndex.rebuild()

          for (const op of ops) {
            if (op.op === "store-write") {
              await writeRecord(
                "meta",
                buildRecordFile({
                  id: op.id,
                  collectionId: "prop",
                  data: { title: op.value },
                })
              )
            } else if (op.op === "store-update") {
              await updateRecord("meta", "prop", op.id, {
                data: { note: op.value },
              })
            } else if (op.op === "store-delete") {
              await deleteRecord("meta", "prop", op.id)
            } else if (op.op === "external-write") {
              writeRecordFileDirectly("meta", "prop", op.id, {
                title: op.value,
              })
              await recordIndex.ingestFile("meta", "prop", op.id)
            } else if (op.op === "external-corrupt") {
              mkdirSync(
                join(workspaceDir, "spaces", "meta", "records", "prop"),
                { recursive: true }
              )
              writeFileSync(
                recordFilePath("meta", "prop", op.id),
                "data: [broken\n  x: {\n"
              )
              await recordIndex.ingestFile("meta", "prop", op.id)
            } else {
              rmSync(recordFilePath("meta", "prop", op.id), { force: true })
              await recordIndex.ingestFile("meta", "prop", op.id)
            }
          }

          const incremental = normalizedRows()
          await recordIndex.rebuild()
          expect(normalizedRows()).toEqual(incremental)
        }
      ),
      { numRuns: 25 }
    )
  })
})
