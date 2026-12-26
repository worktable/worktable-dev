import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import {
  initializeLocalOperatorToken,
  LOCAL_OPERATOR_TOKEN_HEADER,
} from "./operator-export.ts"
import { operatorRouter } from "./routes/operator.ts"
import type { SelfTestResult } from "./self-test.ts"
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
  await rm(root, { recursive: true, force: true })
  await rm(appDir, { recursive: true, force: true })
})

const failed = (result: SelfTestResult) =>
  Object.fromEntries(
    result.checks.filter((c) => !c.ok).map((c) => [c.name, c.detail])
  )

describe("operator self-test", () => {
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
