import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test"
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import {
  initializeLocalOperatorToken,
  LOCAL_OPERATOR_TOKEN_HEADER,
} from "./operator-export.ts"
import { operatorRouter } from "./routes/operator.ts"
import { runSelfTest, type SelfTestResult } from "./self-test.ts"
import { runServerMaintenance } from "./server-maintenance.ts"
import {
  beginWorkspaceStartup,
  resetWorkspaceSafetyForTests,
} from "./workspace-safety.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

let root: string
let appDir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-self-test-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-self-test-app-"))
  setWorkspaceRootOverride(root)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
})

afterEach(async () => {
  resetWorkspaceSafetyForTests()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await chmod(join(appDir, "operator-runtime"), 0o700).catch(() => {})
  await rm(root, { recursive: true, force: true })
  await rm(appDir, { recursive: true, force: true })
})

const failed = (result: SelfTestResult) =>
  Object.fromEntries(
    result.checks.filter((c) => !c.ok).map((c) => [c.name, c.detail])
  )

describe("operator self-test", () => {
  it("asks for a backup by operation, whatever the operation is named", async () => {
    initializeLocalOperatorToken()
    const asked: string[] = []
    const answer = spyOn(globalThis, "fetch").mockImplementation((async (
      input: RequestInfo | URL
    ) => {
      asked.push(new URL(String(input)).search)
      return Response.json({ command: "self-test", ok: true, checks: [] })
    }) as typeof fetch)
    try {
      for (const argv of [
        ["self-test", "--backup", "self-test"],
        ["self-test", "--backup", "bkp_0123456789"],
        ["self-test"],
      ])
        await runServerMaintenance(["/app/bin/worktable-server", ...argv], () => {})
    } finally {
      answer.mockRestore()
    }
    expect(asked).toEqual(["?backup=self-test", "?backup=bkp_0123456789", ""])
  })

  it("passes a running server that reads its workspace and credentials and writes to its disk, and leaves nothing behind", async () => {
    beginWorkspaceStartup().opened()
    const result = await runSelfTest()
    expect(result.ok).toBe(true)
    expect(result.checks.map((c) => c.name)).toEqual([
      "ready",
      "workspace-read",
      "credentials-read",
      "scratch-write",
    ])
    expect(await readdir(join(appDir, "operator-runtime"))).toEqual([])
  })

  it("names what is wrong: not ready, an unreadable credential store, a disk it cannot write", async () => {
    beginWorkspaceStartup()
    await writeFile(join(appDir, "tokens.json"), "{")
    const writable = process.getuid?.() !== 0
    if (writable) {
      await mkdir(join(appDir, "operator-runtime"), { recursive: true })
      await chmod(join(appDir, "operator-runtime"), 0o500)
    }
    const result = await runSelfTest()
    expect(result.ok).toBe(false)
    expect(failed(result)).toEqual({
      ready: "starting",
      "credentials-read": "SyntaxError",
      ...(writable ? { "scratch-write": "EACCES" } : {}),
    })
  })

  it("answers only the local operator", async () => {
    beginWorkspaceStartup().opened()
    const app = new Hono()
    app.route("/internal/operator", operatorRouter)
    const url = "http://127.0.0.1/internal/operator/self-test"
    expect((await app.fetch(new Request(url, { method: "POST" }))).status).toBe(403)
    const token = initializeLocalOperatorToken()
    const response = await app.fetch(
      new Request(url, {
        method: "POST",
        headers: { [LOCAL_OPERATOR_TOKEN_HEADER]: token },
      })
    )
    expect(response.status).toBe(200)
    expect(((await response.json()) as SelfTestResult).ok).toBe(true)
    // Against a backup that isn't there, each check says so.
    const missing = (await (
      await app.fetch(
        new Request(`${url}?backup=no-such-rebuild`, {
          method: "POST",
          headers: { [LOCAL_OPERATOR_TOKEN_HEADER]: token },
        })
      )
    ).json()) as SelfTestResult
    expect(failed(missing)).toEqual({
      "links-open": "missing",
      "agents-accepted": "missing",
      "people-signed-in": "missing",
    })
    expect(await readdir(join(appDir, "operator-snapshots")).catch(() => [])).toEqual([])
  })
})
