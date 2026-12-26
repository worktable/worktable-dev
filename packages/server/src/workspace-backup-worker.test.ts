import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises"
import { spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  incrementalUploadArguments,
  runBackupWorkerJob,
  type BackupParent,
  type UploadedFile,
} from "./workspace-backup-worker.ts"

const JOB = `bkp_${"a".repeat(32)}`
const SECRETS = {
  repository: "s3:https://r2.example.invalid/bucket/tenant-prefix",
  repositoryPassword: "repository-password-value",
  accessKeyId: "access-key-id-value",
  secretAccessKey: "secret-access-key-value",
  sessionToken: "session-token-value",
}
const RESTIC_STDERR = "restic-stderr-marker"

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-backup-worker-"))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function executable(name: string, body: string) {
  const path = join(root, "bin", name)
  await mkdir(join(root, "bin"), { recursive: true })
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o700)
  return path
}

/** Restic always echoes its credentials to stderr, as a backend error can. */
async function fakeRestic(backupExit: number) {
  return executable(
    "restic",
    `echo "${RESTIC_STDERR} $RESTIC_REPOSITORY $RESTIC_PASSWORD $AWS_ACCESS_KEY_ID $AWS_SECRET_ACCESS_KEY $AWS_SESSION_TOKEN" >&2
while [ "\${1#-}" != "$1" ]; do
  case "$1" in --cache-dir|--stuck-request-timeout) shift 2 ;; *) shift ;; esac
done
case "$1" in
  cat) printf '{"id":"${"b".repeat(64)}"}\\n' ;;
  backup) printf '%s\\n' "$@" > ../restic-args.txt; exit ${backupExit} ;;
  *) exit 1 ;;
esac`
  )
}

/** The capture succeeds in the job directory; inspect runs `inspectBody`. */
async function fakeServer(inspectBody: string) {
  return executable(
    "worktable-server",
    `case "$1" in
  workspace-snapshot) mkdir -p capture/workspace && printf '{}' > capture/snapshot.json && echo '{}' ;;
  workspace-snapshot-inspect) ${inspectBody} ;;
  *) exit 2 ;;
esac`
  )
}

async function runJob(tools: { restic: string; server: string }) {
  const appDirectory = join(root, "app")
  const directory = join(appDirectory, "operator-snapshots", JOB)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, "input.json"),
    JSON.stringify({
      version: 1,
      jobId: JOB,
      kind: "backup",
      workspaceId: "ws_backup_test",
      repository: SECRETS.repository,
      repositoryPassword: SECRETS.repositoryPassword,
      credentials: {
        accessKeyId: SECRETS.accessKeyId,
        secretAccessKey: SECRETS.secretAccessKey,
        sessionToken: SECRETS.sessionToken,
      },
      expiresAt: Date.now() + 60_000,
    })
  )
  const succeeded = await runBackupWorkerJob(JOB, {
    appDirectory,
    restic: tools.restic,
    server: [tools.server],
  })
  const failure = await readFile(join(directory, "failure.json"), "utf8")
  const progress = await readFile(join(directory, "progress.json"), "utf8")
  for (const text of [failure, progress]) {
    expect(text).not.toContain(RESTIC_STDERR)
    for (const secret of Object.values(SECRETS))
      expect(text).not.toContain(secret)
    expect(text).not.toContain("r2.example.invalid")
  }
  expect(existsSync(join(directory, "input.json"))).toBe(false)
  const uploadArguments = existsSync(join(directory, "restic-args.txt"))
    ? (await readFile(join(directory, "restic-args.txt"), "utf8"))
        .trimEnd()
        .split("\n")
    : undefined
  return {
    succeeded,
    failure: JSON.parse(failure),
    progress: JSON.parse(progress),
    uploadPaths: uploadArguments?.slice(uploadArguments.indexOf("--") + 1),
  }
}

describe("backup worker failures", () => {
  it("records a failed upload by step and exit code only", async () => {
    const manifest = JSON.stringify({
      type: "worktable.workspace-snapshot",
      workspaceId: "ws_backup_test",
      files: [],
      visitorComments: {
        size: 3,
        checkpoint: { incarnation: "a".repeat(32), revision: 1 },
      },
    })
    const job = await runJob({
      restic: await fakeRestic(3),
      server: await fakeServer(`echo '${manifest}'`),
    })
    expect(job.succeeded).toBe(false)
    expect(job.failure.detail).toEqual({
      step: "upload",
      exitCode: 3,
      errorName: "BackupCommandError",
      message: "backup upload failed (exit 3)",
    })
    expect(job.progress).toMatchObject({ phase: "uploading", step: "upload" })
    expect(job.uploadPaths).toEqual([
      "workspace",
      "snapshot.json",
      "app/visitor-comments.sqlite",
    ])
  })
})

describe("incremental uploads", () => {
  const at = "2026-01-01T00:00:00.000Z"
  const parent: BackupParent = {
    version: 1,
    repositoryId: "b".repeat(64),
    workspaceId: "ws_backup_test",
    snapshotId: "c".repeat(64),
    files: [
      ["workspace/kept.md", 4, at, "1".repeat(64)],
      ["workspace/edited.md", 4, at, "2".repeat(64)],
    ],
  }

  it("reads every file when new bytes kept the parent's size and mtime", () => {
    // Restic would take the parent's content for it.
    const files: UploadedFile[] = [
      ["workspace/kept.md", 4, at, "1".repeat(64)],
      ["workspace/edited.md", 4, at, "3".repeat(64)],
    ]
    expect(incrementalUploadArguments(parent, files)).toEqual([])
  })
})

const WORKSPACE = "ws_backup_test"
const DAY = 86_400_000
const digest = (text: string) => createHash("sha256").update(text).digest("hex")

/** Writes a maintenance job and runs it, as the control plane would. */
async function runMaintain(restic: string, fields: Record<string, unknown>) {
  const appDirectory = join(root, "app")
  const directory = join(appDirectory, "operator-snapshots", JOB)
  await mkdir(directory, { recursive: true })
  await rm(join(directory, "failure.json"), { force: true })
  await writeFile(
    join(directory, "input.json"),
    JSON.stringify({
      version: 1,
      jobId: JOB,
      kind: "maintain",
      workspaceId: WORKSPACE,
      repository: join(root, "repository"),
      repositoryPassword: SECRETS.repositoryPassword,
      repositoryId: "b".repeat(64),
      expiresAt: Date.now() + 10 * 60_000,
      forget: [],
      keep: [],
      orphanBefore: Date.now() - 2 * DAY,
      ...fields,
    })
  )
  const succeeded = await runBackupWorkerJob(JOB, {
    appDirectory,
    restic,
    server: ["false"],
  })
  const read = async (name: string) =>
    existsSync(join(directory, name))
      ? JSON.parse(await readFile(join(directory, name), "utf8"))
      : undefined
  return {
    succeeded,
    result: await read("result.json"),
    failure: await read("failure.json"),
  }
}

describe("maintenance refusals", () => {
  const a = "1".repeat(64)
  const b = "2".repeat(64)
  const snapshot = (id: string, hostname: string, time: string) => ({
    id,
    hostname,
    time,
  })
  // An old uncatalogued snapshot `a`, and `b`, whose manifest holds another
  // checkpoint than the catalog's.
  const repository = [
    snapshot(a, WORKSPACE, "2026-01-01T00:00:00Z"),
    snapshot(b, WORKSPACE, "2099-01-01T00:00:00Z"),
  ]

  const verify = { snapshotId: b, sourceCheckpoint: "4".repeat(64) }
  const refusals: Array<
    [string, Record<string, unknown>, string, string, typeof repository]
  > = [
    [
      "would forget a kept snapshot",
      { forget: [a, b], keep: [b] },
      "input",
      "maintenance would forget a kept snapshot",
      repository,
    ],
    [
      "reads back another checkpoint than the catalog's",
      { keep: [b], verify },
      "repository-check",
      "backup manifest read-back failed",
      repository,
    ],
    [
      "finds another workspace's snapshot",
      { keep: [b], verify },
      "repository-check",
      "maintenance found another workspace's snapshot",
      [...repository, snapshot("3".repeat(64), "ws_other", "2026-01-01T00:00:00Z")],
    ],
  ]

  it.each(refusals)(
    "refuses a job that %s, before forgetting anything",
    async (_, fields, step, message, snapshots) => {
      const restic = await executable(
        "restic",
        `while [ "\${1#-}" != "$1" ]; do
  case "$1" in --cache-dir|--stuck-request-timeout) shift 2 ;; *) shift ;; esac
done
case "$1" in
  cat) printf '{"id":"${"b".repeat(64)}"}\\n' ;;
  snapshots) printf '%s\\n' '${JSON.stringify(snapshots)}' ;;
  dump) printf '%s' '${JSON.stringify({ type: "worktable.workspace-snapshot", workspaceId: WORKSPACE, sourceCheckpoint: "5".repeat(64) })}' ;;
  *) touch "${root}/restic-changed"; exit 1 ;;
esac`
      )
      const job = await runMaintain(restic, fields)
      expect(job.succeeded).toBe(false)
      expect(job.failure.detail).toEqual({ step, errorName: "Error", message })
      expect(existsSync(join(root, "restic-changed"))).toBe(false)
    }
  )

  it("lets restic drop its lock when the deadline stops it", async () => {
    // Restic removes its repository lock when asked to stop. Killed outright,
    // it leaves one that blocks every later job until someone removes it.
    const released = join(root, "released")
    const restic = await executable(
      "restic",
      `while [ "\${1#-}" != "$1" ]; do
  case "$1" in --cache-dir|--stuck-request-timeout) shift 2 ;; *) shift ;; esac
done
case "$1" in
  cat) printf '{"id":"${"b".repeat(64)}"}\\n' ;;
  snapshots)
    sleep 60 &
    trap 'kill $!; sleep 0.2; touch "${released}"; exit 130' TERM
    wait ;;
esac`
    )
    // The deadline comes 15 seconds of stop grace before expiry.
    const job = await runMaintain(restic, {
      keep: [b],
      verify,
      expiresAt: Date.now() + 15_000 + 3_000,
    })
    expect(job.failure.detail).toMatchObject({
      message: "backup deadline exceeded",
    })
    expect(existsSync(released)).toBe(true)
  })
})

/** CI installs a pinned restic; elsewhere one on PATH is used if present. */
const RESTIC = process.env["WORKTABLE_TEST_RESTIC"] || Bun.which("restic")

describe.skipIf(!RESTIC && !process.env["CI"])(
  "maintenance against a real repository",
  () => {
    const repository = () => join(root, "repository")
    const run = (args: string[], cwd = root) => {
      if (!RESTIC) throw new Error("CI needs restic in WORKTABLE_TEST_RESTIC")
      const result = spawnSync(RESTIC, ["--no-cache", ...args], {
        cwd,
        encoding: "utf8",
        env: {
          PATH: process.env["PATH"],
          HOME: root,
          RESTIC_REPOSITORY: repository(),
          RESTIC_PASSWORD: SECRETS.repositoryPassword,
        },
      })
      if (result.status !== 0)
        throw new Error(`restic ${args[0]} failed: ${result.stderr}`)
      return result.stdout
    }
    /** A backup laid out as the worker uploads one. Returns its full id. */
    const backup = async (files: Record<string, string>, time?: string) => {
      const source = join(root, "sources", randomUUID())
      await mkdir(join(source, "workspace"), { recursive: true })
      for (const [path, text] of Object.entries(files))
        await writeFile(join(source, path), text)
      return JSON.parse(
        run(
          [
            "backup",
            "--json",
            "--quiet",
            "--host",
            WORKSPACE,
            ...(time ? ["--time", time] : []),
            "--",
            "workspace",
            "snapshot.json",
          ],
          source
        )
          .trim()
          .split("\n")
          .at(-1)!
      ).snapshot_id as string
    }
    const old = "2026-01-01 00:00:00"
    const sourceCheckpoint = "c".repeat(64)
    const manifest = JSON.stringify({
      type: "worktable.workspace-snapshot",
      workspaceId: WORKSPACE,
      sourceCheckpoint,
    })

    it("forgets expired and orphaned snapshots, prunes their bytes and keeps the rest", async () => {
      run(["init", "--repository-version", "2"])
      const repositoryId = JSON.parse(run(["cat", "config"])).id as string
      const shared = `shared ${randomUUID()}`
      const expiredOnly = `expired ${randomUUID()}`
      const orphanOnly = `orphan ${randomUUID()}`
      const expired = await backup(
        {
          "snapshot.json": "{}",
          "workspace/shared.md": shared,
          "workspace/expired.md": expiredOnly,
        },
        old
      )
      const kept = await backup(
        { "snapshot.json": manifest, "workspace/shared.md": shared },
        old
      )
      const orphan = await backup(
        { "snapshot.json": "{}", "workspace/orphan.md": orphanOnly },
        old
      )
      // Too recent to be an orphan: a backup the catalog has yet to record.
      await backup({ "snapshot.json": "{}" })
      const gone = "f".repeat(64)

      const job = await runMaintain(RESTIC!, {
        repositoryId,
        forget: [expired, gone],
        keep: [kept],
        readDataSubset: "50%",
        verify: { snapshotId: kept, sourceCheckpoint },
      })

      expect(job.failure).toBeUndefined()
      expect(job.result).toMatchObject({
        kind: "maintain",
        state: "complete",
        repositoryId,
        forgotten: [expired],
        missing: [gone],
        orphans: [orphan],
        remaining: 2,
        checked: "subset",
        verified: kept,
      })
      // Only the forgotten snapshots held these bytes, and the prune removed them.
      const pruned = run(["list", "blobs"])
      expect(pruned).toContain(digest(shared))
      expect(pruned).not.toContain(digest(expiredOnly))
      expect(pruned).not.toContain(digest(orphanOnly))
      run(["restore", kept, "--target", join(root, "restored")])
      expect(
        await readFile(join(root, "restored", "workspace", "shared.md"), "utf8")
      ).toBe(shared)
    }, 60_000)
  }
)
