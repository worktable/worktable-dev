import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, readFile, rm, writeFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceReplacementExecutor } from "./workspace-replacement-coordinator.ts"
import {
  appendWorkspaceImportChunk,
  createWorkspaceImportJob,
  getWorkspaceImportJob,
  prepareWorkspaceImportJob,
  replaceWorkspaceImportJob,
  setWorkspaceImportRollbackCleanupHookForTests,
  waitForWorkspaceImportJob, createWorkspaceExportJob, waitForWorkspaceExportJob, openWorkspaceExportDownload, cleanupExpiredWorkspaceTransfers,
} from "./workspace-transfer-jobs.ts"
import { writeWorkspaceExportV2 } from "./workspace-transfer-v2.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

let root: string
let active: string
let source: string

async function seed(workspace: string, body: string): Promise<void> {
  await mkdir(join(workspace, "spaces", "notes", "docs"), { recursive: true })
  await writeFile(join(workspace, "spaces", "notes", "docs", "note.md"), body)
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-transfer-jobs-"))
  active = join(root, "active")
  source = join(root, "source")
  setAppDirOverride(join(root, "app"))

  setWorkspaceRootOverride(active)
  ensureWorkspaceManifest()
  await seed(active, "# Before\n")
  setWorkspaceRootOverride(source)
  ensureWorkspaceManifest()
  await seed(source, "# After\n")
  setWorkspaceRootOverride(active)
})

afterEach(async () => {
  setWorkspaceReplacementExecutor(null)
  setWorkspaceImportRollbackCleanupHookForTests(null)
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

describe("durable workspace transfer jobs", () => {
  it("retains incomplete rollback state and refreshes expiry on terminal failure", async () => {
    const archive = await writeWorkspaceExportV2(join(root, "incoming"), {
      workspaceRoot: source,
    })
    const bytes = await readFile(archive.destination)
    const created = await createWorkspaceImportJob({
      fileName: "incoming.wtb",
      bytes: bytes.byteLength,
      sha256: archive.sha256,
    })
    await appendWorkspaceImportChunk({
      id: created.id,
      start: 0,
      total: bytes.byteLength,
      bytes,
    })
    await waitForWorkspaceImportJob(created.id)
    await prepareWorkspaceImportJob(created.id)
    await waitForWorkspaceImportJob(created.id)

    let rollbackIncomplete!: () => void
    let continueRollback!: () => void
    let terminalFailure!: () => void
    let retryCleanup!: () => Promise<void>
    const incompleteCallback = new Promise<void>((resolve) => {
      rollbackIncomplete = resolve
    })
    const rollbackGate = new Promise<void>((resolve) => {
      continueRollback = resolve
    })
    const terminalCallback = new Promise<void>((resolve) => {
      terminalFailure = resolve
    })
    setWorkspaceReplacementExecutor((replacement) => {
      retryCleanup = () =>
        replacement.onFailed(new Error("rollback completed with error"))
      void (async () => {
        await replacement.onFailed(new Error("rollback restart failed"), {
          recoveryIncomplete: true,
        })
        rollbackIncomplete()
        await rollbackGate
        await replacement.onFailed(new Error("rollback completed with error"))
        terminalFailure()
      })()
    })
    const ready = await getWorkspaceImportJob(created.id)
    const directory = join(
      root,
      "app",
      "workspace-transfers",
      "jobs",
      created.id
    )
    const expiredAt = new Date(Date.now() - 1).toISOString()
    await writeFile(
      join(directory, "job.json"),
      `${JSON.stringify({ ...ready, expiresAt: expiredAt })}\n`
    )
    await replaceWorkspaceImportJob(created.id)
    await incompleteCallback

    expect(await getWorkspaceImportJob(created.id)).toMatchObject({
      state: "replacing",
      error: expect.stringContaining("rollback restart failed"),
      prepared: {
        stagingPath: expect.any(String),
        backupPath: expect.any(String),
      },
    })

    setWorkspaceImportRollbackCleanupHookForTests(async () => {
      throw new Error("injected cleanup failure")
    })
    continueRollback()
    await terminalCallback
    const failed = await getWorkspaceImportJob(created.id)
    expect(failed).toMatchObject({
      state: "failed",
      error: expect.stringContaining("rollback completed with error"),
      prepared: {
        stagingPath: expect.any(String),
        backupPath: expect.any(String),
      },
    })
    expect(Date.parse(failed.expiresAt)).toBeGreaterThan(Date.parse(expiredAt))

    setWorkspaceImportRollbackCleanupHookForTests(null)
    await retryCleanup()
    expect((await getWorkspaceImportJob(created.id)).prepared).toBeUndefined()
  })


  it("keeps an expired export while its download stream is active", async () => {
    const created = await createWorkspaceExportJob({ mode: "none" })
    const finished = await waitForWorkspaceExportJob(created.id)
    const download = await openWorkspaceExportDownload(created.id)
    const directory = join(
      root,
      "app",
      "workspace-transfers",
      "jobs",
      created.id
    )
    await writeFile(
      join(directory, "job.json"),
      `${JSON.stringify({
        ...finished,
        expiresAt: new Date(Date.now() - 1).toISOString(),
      })}\n`
    )

    await cleanupExpiredWorkspaceTransfers()
    await expect(stat(directory)).resolves.toBeDefined()

    await download.body.cancel()
    await cleanupExpiredWorkspaceTransfers()
    await expect(stat(directory)).rejects.toThrow()
  })})
