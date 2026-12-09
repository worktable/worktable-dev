import { randomBytes } from "node:crypto"
import { mkdir, open, readFile, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { ensureAppDir } from "./app-storage.ts"
import { BoundedFileReadError } from "./bounded-file.ts"
import { healthPayload } from "./routes/health.ts"
import { listTokens } from "./token-store.ts"
import { SNAPSHOT_OPERATION_ID } from "./operator-snapshot.ts"
import {
  checkRestoredAgents,
  checkRestoredLinks,
  checkRestoredPeople,
  readBackupManifest,
  type RestoredCopyResult,
} from "./restored-copy-check.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import { readWorkspaceStorageLayoutAt } from "./workspace-storage-v2.ts"

export const LOCAL_OPERATOR_SELF_TEST_PATH = "/internal/operator/self-test"

export interface SelfTestCheck {
  name:
    | "ready"
    | "workspace-read"
    | "credentials-read"
    | "scratch-write"
    | "links-open"
    | "agents-accepted"
    | "people-signed-in"
  ok: boolean
  ms: number
  /** For a check against a backup: how many it held that should work. */
  checked?: number
  /** Why it failed: a code or an error name, never workspace content. */
  detail?: string
}

export interface SelfTestResult {
  command: "self-test"
  ok: boolean
  checks: SelfTestCheck[]
}

async function check(
  name: SelfTestCheck["name"],
  run: () => Promise<string | null | RestoredCopyResult>
): Promise<SelfTestCheck> {
  const started = performance.now()
  let detail: string | null
  let checked: number | undefined
  try {
    const outcome = await run()
    if (outcome !== null && typeof outcome === "object") {
      checked = outcome.checked
      detail = outcome.failed
    } else detail = outcome
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    detail =
      code ??
      (error instanceof BoundedFileReadError
        ? error.reason
        : (error as Error).name)
  }
  const ms = Math.round(performance.now() - started)
  return {
    name,
    ok: detail === null,
    ms,
    ...(checked === undefined ? {} : { checked }),
    ...(detail === null ? {} : { detail: detail.slice(0, 80) }),
  }
}

/**
 * Whether this running server can do its job, asked on request by an
 * operator after a change: it reports ready, reads its workspace and its
 * agent credentials, and writes to its own disk. Nothing runs on a timer, and
 * nothing the owner sees is touched: the write goes to a scratch file in the
 * app folder and is removed.
 *
 * Given the operation that rebuilt it, it also checks the copy against the
 * backup still on disk from that operation (restored-copy-check.ts).
 */
export async function runSelfTest(
  options: { backup?: string } = {}
): Promise<SelfTestResult> {
  const checks = [
    await check("ready", async () => {
      const health = healthPayload()
      return health.ready ? null : health.readiness
    }),
    await check("workspace-read", async () => {
      const root = getWorkspaceRoot()
      const layout = await readWorkspaceStorageLayoutAt(root)
      if (layout.kind !== "v1" && layout.kind !== "v2") return layout.kind
      await readdir(root)
      return null
    }),
    await check("credentials-read", async () => {
      await listTokens()
      return null
    }),
    await check("scratch-write", async () => {
      const directory = join(ensureAppDir(), "operator-runtime")
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const path = join(directory, `self-test-${randomBytes(8).toString("hex")}`)
      const written = randomBytes(32)
      try {
        const file = await open(path, "wx", 0o600)
        try {
          await file.writeFile(written)
          await file.sync()
        } finally {
          await file.close()
        }
        const read = await readFile(path)
        return read.equals(written) ? null : "read-back-differs"
      } finally {
        await rm(path, { force: true })
      }
    }),
  ]
  if (options.backup !== undefined) {
    if (!SNAPSHOT_OPERATION_ID.test(options.backup))
      throw new Error("invalid backup operation")
    // Read where the rebuild left it; nothing is made for a missing one.
    const root = join(
      ensureAppDir(),
      "operator-snapshots",
      options.backup,
      "download"
    )
    const manifest = readBackupManifest(root)
    // One bad manifest fails each check, never the whole self-test.
    manifest.catch(() => {})
    checks.push(
      await check("links-open", async () =>
        checkRestoredLinks(root, await manifest)
      ),
      await check("agents-accepted", async () =>
        checkRestoredAgents(root, await manifest)
      ),
      await check("people-signed-in", async () =>
        checkRestoredPeople(root, await manifest)
      )
    )
  }
  return { command: "self-test", ok: checks.every((c) => c.ok), checks }
}
