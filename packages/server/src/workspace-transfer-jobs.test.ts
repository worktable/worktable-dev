import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import { setWorkspaceReplacementExecutor } from "./workspace-replacement-coordinator.ts"
import {
  appendWorkspaceImportChunk,
  cleanupExpiredWorkspaceTransfers,
  createWorkspaceExportJob,
  createWorkspaceImportJob,
  getWorkspaceImportJob,
  prepareWorkspaceImportJob,
  recoverWorkspaceExportJob,
  getWorkspaceExportJob,
  recoverInterruptedWorkspaceTransferJobs,
  replaceWorkspaceImportJob,
  setWorkspaceExportRunHookForTests,
  setWorkspaceImportRollbackCleanupHookForTests,
  waitForWorkspaceExportJob,
  waitForWorkspaceImportJob,
} from "./workspace-transfer-jobs.ts"
import {
  writeWorkspaceExportV2,
  WorkspacePackageLimitError,
} from "./workspace-transfer-v2.ts"
import { createWorkspaceReplacementPaths } from "./workspace-replacement.ts"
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
  setWorkspaceExportRunHookForTests(null)
  setWorkspaceImportRollbackCleanupHookForTests(null)
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

describe("durable workspace transfer jobs", () => {
  it("persists reviewed recovery and returns one child job for concurrent retries", async () => {
    const bad = join(active, "versions/test-space/docs/legacy-note ")
    await mkdir(bad, { recursive: true })
    await writeFile(join(bad, "snapshot.json"), "history")
    const failed = await waitForWorkspaceExportJob(
      (await createWorkspaceExportJob({ mode: "all" })).id
    )
    expect(failed.failure?.code).toBe("NON_PORTABLE_HISTORY")
    const [first, second] = await Promise.all([
      recoverWorkspaceExportJob(failed.id),
      recoverWorkspaceExportJob(failed.id),
    ])
    expect(first.id).toBe(second.id)
    const recovered = await waitForWorkspaceExportJob(first.id)
    expect(recovered).toMatchObject({
      state: "complete",
      manifest: { history: { recovery: { omittedFiles: 1 } } },
    })
    expect(await readFile(join(bad, "snapshot.json"), "utf8")).toBe("history")
    await utimes(
      join(root, "app/workspace-transfers/jobs", first.id),
      new Date(0),
      new Date(0)
    )
    setWorkspaceRootOverride(source)
    await expect(getWorkspaceExportJob(first.id)).rejects.toThrow("not found")
    await cleanupExpiredWorkspaceTransfers()
    setWorkspaceRootOverride(active)
    expect((await getWorkspaceExportJob(first.id)).state).toBe("complete")
  })

  it("removes a partial artifact when export generation fails", async () => {
    setWorkspaceExportRunHookForTests(async () => {
      const jobsRoot = join(root, "app", "workspace-transfers", "jobs")
      const [id] = await readdir(jobsRoot)
      await writeFile(join(jobsRoot, id!, "workspace.wtb"), "partial")
      throw new Error("injected export failure")
    })

    const created = await createWorkspaceExportJob({ mode: "none" })
    const failed = await waitForWorkspaceExportJob(created.id)
    expect(failed).toMatchObject({
      state: "failed",
      error: expect.stringContaining("injected export failure"),
    })
    // An error from inside isn't shown to people as the outcome.
    expect(failed.errorForPeople).toBeUndefined()
    await expect(
      stat(
        join(
          root,
          "app",
          "workspace-transfers",
          "jobs",
          created.id,
          "workspace.wtb"
        )
      )
    ).rejects.toThrow()

    // A full disk, and a Worktable too large for a package, are said in
    // words a person can act on.
    for (const [thrown, said] of [
      [
        Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }),
        "There isn't enough free disk space to export this Worktable. Free some space, then export again.",
      ],
      [
        new WorkspacePackageLimitError("This Worktable is too large to export with all its history. Export with less history."),
        "This Worktable is too large to export with all its history. Export with less history.",
      ],
    ] as const) {
      setWorkspaceExportRunHookForTests(async () => {
        throw thrown
      })
      const again = await createWorkspaceExportJob({ mode: "none" })
      await expect(waitForWorkspaceExportJob(again.id)).resolves.toMatchObject({
        state: "failed",
        error: said,
        errorForPeople: true,
      })
    }
  })

  it("never prepares an import that failed its expected archive hash", async () => {
    const archive = await writeWorkspaceExportV2(join(root, "wrong-pin"), {
      workspaceRoot: source,
    })
    const bytes = await readFile(archive.destination)
    const created = await createWorkspaceImportJob({
      fileName: "wrong-pin.wtb",
      bytes: bytes.byteLength,
      sha256: "0".repeat(64),
    })

    const verifying = await appendWorkspaceImportChunk({
      id: created.id,
      start: 0,
      total: bytes.byteLength,
      bytes,
    })
    expect(verifying.state).toBe("verifying")
    const failed = await waitForWorkspaceImportJob(created.id)
    expect(failed).toMatchObject({
      state: "failed",
      error: expect.stringContaining("hash does not match"),
    })
    await expect(prepareWorkspaceImportJob(created.id)).rejects.toThrow(
      /not ready to prepare/
    )
  })

  it("resumes verification and rolls back interrupted preparation after restart", async () => {
    const archive = await writeWorkspaceExportV2(join(root, "incoming"), {
      workspaceRoot: source,
    })
    const bytes = await readFile(archive.destination)
    const verifying = await createWorkspaceImportJob({
      fileName: "verifying.wtb",
      bytes: bytes.byteLength,
      sha256: archive.sha256,
    })
    const verifyingDirectory = join(
      root,
      "app",
      "workspace-transfers",
      "jobs",
      verifying.id
    )
    await writeFile(join(verifyingDirectory, "workspace.wtb"), bytes)
    await writeFile(
      join(verifyingDirectory, "job.json"),
      `${JSON.stringify({
        ...verifying,
        state: "verifying",
        receivedBytes: bytes.byteLength,
      })}\n`
    )

    expect(await recoverInterruptedWorkspaceTransferJobs()).toContain(
      verifying.id
    )
    expect((await waitForWorkspaceImportJob(verifying.id)).state).toBe(
      "uploaded"
    )

    const preparation = createWorkspaceReplacementPaths()
    await mkdir(preparation.stagingPath, { recursive: true })
    await writeFile(join(preparation.stagingPath, "partial"), "partial")
    const uploaded = await getWorkspaceImportJob(verifying.id)
    await writeFile(
      join(verifyingDirectory, "job.json"),
      `${JSON.stringify({
        ...uploaded,
        state: "preparing",
        preparation,
      })}\n`
    )

    expect(await recoverInterruptedWorkspaceTransferJobs()).toContain(
      verifying.id
    )
    const recovered = await waitForWorkspaceImportJob(verifying.id)
    expect(recovered).toMatchObject({
      state: "ready",
      prepared: {
        source: { workspaceId: archive.manifest.source.workspaceId },
      },
    })
    expect("preparation" in recovered).toBe(false)
    await expect(stat(preparation.stagingPath)).rejects.toThrow()
  })

  it("cleans staging left by an expired abandoned preparation", async () => {
    const created = await createWorkspaceImportJob({
      fileName: "abandoned-preparation.wtb",
      bytes: 1,
    })
    const directory = join(
      root,
      "app",
      "workspace-transfers",
      "jobs",
      created.id
    )
    const preparation = createWorkspaceReplacementPaths()
    await mkdir(preparation.stagingPath)
    await writeFile(
      join(directory, "job.json"),
      `${JSON.stringify({
        ...created,
        state: "preparing",
        preparation,
        expiresAt: new Date(Date.now() - 1).toISOString(),
      })}\n`
    )

    await cleanupExpiredWorkspaceTransfers()

    await expect(stat(preparation.stagingPath)).rejects.toThrow()
    await expect(stat(directory)).rejects.toThrow()
  })

  it("refreshes upload expiry for an idempotent chunk retry", async () => {
    const created = await createWorkspaceImportJob({
      fileName: "retry.wtb",
      bytes: 2,
    })
    await appendWorkspaceImportChunk({
      id: created.id,
      start: 0,
      total: 2,
      bytes: new Uint8Array([1]),
    })
    const directory = join(
      root,
      "app",
      "workspace-transfers",
      "jobs",
      created.id
    )
    const current = await getWorkspaceImportJob(created.id)
    const expiredAt = new Date(Date.now() - 1).toISOString()
    await writeFile(
      join(directory, "job.json"),
      `${JSON.stringify({ ...current, expiresAt: expiredAt })}\n`
    )

    const retried = await appendWorkspaceImportChunk({
      id: created.id,
      start: 0,
      total: 2,
      bytes: new Uint8Array([1]),
    })

    expect(retried.state).toBe("uploading")
    expect(retried.receivedBytes).toBe(1)
    expect(Date.parse(retried.expiresAt)).toBeGreaterThan(Date.parse(expiredAt))
  })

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
})
