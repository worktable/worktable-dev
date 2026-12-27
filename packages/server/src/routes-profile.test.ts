import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import { trustedLocalIdentity } from "./auth.ts"
import { profileRouter } from "./routes/profile.ts"
import { createToken } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

let appDir: string
let workspaceDir: string

function app(): Hono {
  const next = new Hono()
  next.use("/api/*", trustedLocalIdentity())
  next.route("/api/profile", profileRouter)
  return next
}

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-profile-app-"))
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-profile-work-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
})

afterEach(async () => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

describe("profile routes", () => {
  it("keeps agents from reading or renaming the owner", async () => {
    const credential = await createToken({
      scopes: ["threads:*"],
      agent: "codex@test",
    })
    const forbidden = await app().fetch(
      new Request("http://localhost/api/profile", {
        headers: { Authorization: `Bearer ${credential.token}` },
      })
    )
    expect(forbidden.status).toBe(403)
    const renamed = await app().fetch(
      new Request("http://localhost/api/profile", {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${credential.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Mallory" }),
      })
    )
    expect(renamed.status).toBe(403)
  })
})
