import {
  requestLiveOperatorWorkspaceExport,
  type LiveOperatorWorkspaceExportResult,
} from "./operator-export.ts"
import { readFileSync } from "node:fs"
import {
  localOperatorTokenPath,
  LOCAL_OPERATOR_TOKEN_HEADER,
} from "./operator-export.ts"
import {
  LOCAL_OPERATOR_SNAPSHOT_PATH,
  SNAPSHOT_OPERATION_ID,
} from "./operator-snapshot.ts"
import { inspectWorkspaceSnapshot } from "./workspace-snapshot.ts"
import { readWorkspaceStorageLayoutAt } from "./workspace-storage-v2.ts"
import { LOCAL_OPERATOR_BACKUP_AUDIT_PATH } from "./workspace-backup-notifier.ts"
import { LOCAL_OPERATOR_SELF_TEST_PATH } from "./self-test.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import {
  LOCAL_OPERATOR_SNAPSHOT_RESTORE_PATH,
  recoverMissingWorkspaceSnapshot,
  readWorkspaceSnapshotRestoreStatus,
} from "./workspace-snapshot-restore.ts"
import { runVisitorCommentCaptureCommand } from "./visitor-comment-backup.ts"
import { runShareLinksCaptureCommand } from "./worktable-store-backup.ts"

export type WorkspaceExportMaintenanceResult = LiveOperatorWorkspaceExportResult

/**
 * Print a command's result and wait until it is written. A pipe takes a large
 * result in pieces, and the process must not end before the last one.
 */
function writeStdoutLine(value: string): Promise<void> {
  return new Promise((resolve, reject) =>
    process.stdout.write(`${value}\n`, (error) =>
      error ? reject(error) : resolve()
    )
  )
}

/**
 * Handle deployment-neutral maintenance commands for the compiled server.
 *
 * The hosted provisioner can execute the same server binary beside a running
 * service. This command delegates to that live server so its writer flush,
 * mutation barrier, and replacement lease remain the only snapshot boundary.
 */
export async function runServerMaintenance(
  argv: string[],
  writeResult: (value: string) => unknown = writeStdoutLine,
  requestExport: (
    destination: string
  ) => Promise<WorkspaceExportMaintenanceResult> = requestLiveOperatorWorkspaceExport
): Promise<boolean> {
  if (await runVisitorCommentCaptureCommand(argv, writeResult)) return true
  if (await runShareLinksCaptureCommand(argv, writeResult)) return true
  // Both ask the running server, so they test what it actually has open.
  // `self-test --backup <operation>` checks a rebuilt copy against the
  // backup it was made from; the operation is a value, whatever it is named.
  const backup =
    argv.at(-3) === "self-test" && argv.at(-2) === "--backup"
      ? argv.at(-1)!
      : undefined
  const askedIndex =
    backup !== undefined
      ? argv.length - 3
      : Math.max(
          argv.lastIndexOf("workspace-backup-audit"),
          argv.lastIndexOf("self-test")
        )
  if (askedIndex !== -1) {
    const command = argv[askedIndex]!
    if (askedIndex !== argv.length - 1 && backup === undefined)
      throw new Error(
        command === "self-test"
          ? "usage: worktable-server self-test [--backup <operation-id>]"
          : `usage: worktable-server ${command}`
      )
    const port = Number(process.env["PORT"] ?? "7480")
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
      throw new Error("invalid local operator port")
    const response = await fetch(
      `http://127.0.0.1:${port}${
        command === "self-test"
          ? `${LOCAL_OPERATOR_SELF_TEST_PATH}${
              backup === undefined
                ? ""
                : `?backup=${encodeURIComponent(backup)}`
            }`
          : LOCAL_OPERATOR_BACKUP_AUDIT_PATH
      }`,
      {
        method: "POST",
        headers: {
          [LOCAL_OPERATOR_TOKEN_HEADER]: readFileSync(
            localOperatorTokenPath(),
            "utf8"
          ).trim(),
        },
      }
    )
    if (!response.ok)
      throw new Error(`${command} failed: HTTP ${response.status}`)
    await writeResult(JSON.stringify(await response.json()))
    return true
  }
  const statusIndex = argv.lastIndexOf("workspace-snapshot-restore-status")
  if (statusIndex !== -1) {
    if (statusIndex !== argv.length - 5 && statusIndex !== argv.length - 6)
      throw new Error(
        "usage: worktable-server workspace-snapshot-restore-status <operation-id> <workspace-id> <source-checkpoint> <safety-checkpoint> [private-checkpoint-json]"
      )
    await writeResult(
      JSON.stringify(
        await readWorkspaceSnapshotRestoreStatus({
          operationId: argv[statusIndex + 1]!,
          workspaceId: argv[statusIndex + 2]!,
          sourceCheckpoint: argv[statusIndex + 3]!,
          safetyCheckpoint: argv[statusIndex + 4]!,
          ...(argv[statusIndex + 5] === undefined
            ? {}
            : {
                safetyVisitorCommentsCheckpoint: JSON.parse(
                  argv[statusIndex + 5]!
                ),
              }),
        })
      )
    )
    return true
  }
  const restoreIndex = argv.lastIndexOf("workspace-snapshot-restore")
  if (restoreIndex !== -1) {
    if (restoreIndex !== argv.length - 5 && restoreIndex !== argv.length - 6)
      throw new Error(
        "usage: worktable-server workspace-snapshot-restore <operation-id> <workspace-id> <source-checkpoint> <safety-checkpoint> [private-checkpoint-json]"
      )
    const port = Number(process.env["PORT"] ?? "7480")
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
      throw new Error("invalid local operator port")
    const response = await fetch(
      `http://127.0.0.1:${port}${LOCAL_OPERATOR_SNAPSHOT_RESTORE_PATH}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [LOCAL_OPERATOR_TOKEN_HEADER]: readFileSync(
            localOperatorTokenPath(),
            "utf8"
          ).trim(),
        },
        body: JSON.stringify({
          operationId: argv[restoreIndex + 1],
          workspaceId: argv[restoreIndex + 2],
          sourceCheckpoint: argv[restoreIndex + 3],
          safetyCheckpoint: argv[restoreIndex + 4],
          ...(argv[restoreIndex + 5] === undefined
            ? {}
            : {
                safetyVisitorCommentsCheckpoint: JSON.parse(
                  argv[restoreIndex + 5]!
                ),
              }),
        }),
      }
    )
    if (!response.ok)
      throw new Error(`live snapshot restore failed: HTTP ${response.status}`)
    await writeResult(JSON.stringify(await response.json()))
    return true
  }
  const recoverIndex = argv.lastIndexOf("workspace-snapshot-recover")
  if (recoverIndex !== -1) {
    if (recoverIndex !== argv.length - 4)
      throw new Error(
        "usage: worktable-server workspace-snapshot-recover <operation-id> <workspace-id> <source-checkpoint>"
      )
    await writeResult(
      JSON.stringify(
        await recoverMissingWorkspaceSnapshot(
          argv[recoverIndex + 1]!,
          argv[recoverIndex + 2]!,
          argv[recoverIndex + 3]!
        )
      )
    )
    return true
  }
  const snapshotIndex = argv.lastIndexOf("workspace-snapshot")
  if (snapshotIndex !== -1) {
    const operationId = argv[snapshotIndex + 1]
    const maxCaptureMs =
      argv[snapshotIndex + 2] === undefined
        ? undefined
        : Number(argv[snapshotIndex + 2])
    if (
      (snapshotIndex !== argv.length - 2 &&
        snapshotIndex !== argv.length - 3) ||
      !operationId ||
      !SNAPSHOT_OPERATION_ID.test(operationId) ||
      (maxCaptureMs !== undefined &&
        (!Number.isSafeInteger(maxCaptureMs) ||
          maxCaptureMs < 1 ||
          maxCaptureMs > 30000))
    )
      throw new Error(
        "usage: worktable-server workspace-snapshot <operation-id> [max-capture-ms]"
      )
    const port = Number(process.env["PORT"] ?? "7480")
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535)
      throw new Error("invalid local operator port")
    const response = await fetch(
      `http://127.0.0.1:${port}${LOCAL_OPERATOR_SNAPSHOT_PATH}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [LOCAL_OPERATOR_TOKEN_HEADER]: readFileSync(
            localOperatorTokenPath(),
            "utf8"
          ).trim(),
        },
        body: JSON.stringify({ operationId, maxCaptureMs }),
      }
    )
    if (!response.ok) {
      // The live server reports why the capture failed; keep it for the worker.
      const body = await response.json().catch(() => null)
      const reason = typeof body?.error === "string" ? `: ${body.error}` : ""
      throw new Error(`live snapshot failed: HTTP ${response.status}${reason}`)
    }
    await writeResult(JSON.stringify(await response.json()))
    return true
  }
  const inspectIndex = argv.lastIndexOf("workspace-snapshot-inspect")
  if (inspectIndex !== -1) {
    // `--captured`: a fresh capture's own record vouches for unchanged files.
    const byCaptureIdentity = argv.at(-1) === "--captured"
    if (inspectIndex !== argv.length - (byCaptureIdentity ? 4 : 3))
      throw new Error(
        "usage: worktable-server workspace-snapshot-inspect <directory> <workspace-id> [--captured]"
      )
    const report = { hashedFiles: 0, hashedBytes: 0 }
    const result = await inspectWorkspaceSnapshot(
      argv[inspectIndex + 1]!,
      { workspaceId: argv[inspectIndex + 2]! },
      { byCaptureIdentity, report }
    )
    // The worker reads the manifest line among others; whole-output readers
    // of the plain form still get the manifest alone.
    if (byCaptureIdentity)
      await writeResult(
        JSON.stringify({
          type: "worktable.workspace-snapshot-inspection",
          files: result.files.length,
          ...report,
        })
      )
    await writeResult(JSON.stringify(result))
    return true
  }
  const identityIndex = argv.lastIndexOf("workspace-inspect")
  if (identityIndex !== -1) {
    if (identityIndex !== argv.length - 1)
      throw new Error("usage: worktable-server workspace-inspect")
    const layout = await readWorkspaceStorageLayoutAt(getWorkspaceRoot())
    if (layout.kind !== "v1" && layout.kind !== "v2")
      throw new Error("workspace manifest is invalid or unsupported")
    await writeResult(
      JSON.stringify({
        command: "workspace-inspect",
        workspaceId: layout.manifest["id"],
        workspaceStorageVersion: layout.version,
      })
    )
    return true
  }
  const commandIndex = argv.lastIndexOf("workspace-export")
  if (commandIndex === -1) return false
  if (commandIndex !== argv.length - 2 || !argv[commandIndex + 1]) {
    throw new Error("usage: worktable-server workspace-export <destination>")
  }

  const destination = argv[commandIndex + 1]!
  const result = await requestExport(destination)
  await writeResult(JSON.stringify(result))
  return true
}
