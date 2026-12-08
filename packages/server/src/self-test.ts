import { randomBytes } from "node:crypto"
import { mkdir, open, readFile, readdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { ensureAppDir } from "./app-storage.ts"
import { healthPayload } from "./routes/health.ts"
import { listTokens } from "./token-store.ts"
import { getWorkspaceRoot } from "./workspace.ts"
import { readWorkspaceStorageLayoutAt } from "./workspace-storage-v2.ts"

export const LOCAL_OPERATOR_SELF_TEST_PATH = "/internal/operator/self-test"

export interface SelfTestCheck {
  name: "ready" | "workspace-read" | "credentials-read" | "scratch-write"
  ok: boolean
  ms: number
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
  run: () => Promise<string | null>
): Promise<SelfTestCheck> {
  const started = performance.now()
  let detail: string | null
  try {
    detail = await run()
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    detail = code ?? (error as Error).name
  }
  const ms = Math.round(performance.now() - started)
  return detail === null
    ? { name, ok: true, ms }
    : { name, ok: false, ms, detail: detail.slice(0, 80) }
}

/**
 * Whether this running server can do its job, asked on request by an
 * operator after a change: it reports ready, reads its workspace and its
 * agent credentials, and writes to its own disk. Nothing runs on a timer, and
 * nothing the owner sees is touched: the write goes to a scratch file in the
 * app folder and is removed.
 */
export async function runSelfTest(): Promise<SelfTestResult> {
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
  return { command: "self-test", ok: checks.every((c) => c.ok), checks }
}
