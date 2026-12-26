import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import {
  setWorkspaceRootOverride,
  type WorkspaceManifest,
} from "./workspace.ts"
import { workspaceRouter } from "./routes/workspace.ts"
import { systemRouter } from "./routes/system.ts"
import { trustedLocalIdentity } from "./auth.ts"
import { createToken } from "./token-store.ts"
import { invalidateServerSettingsCache } from "./settings-store.ts"
import { waitForWorkspaceExportJob } from "./workspace-transfer-jobs.ts"

function put(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://localhost/api/workspace", {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  })
}

let appDir: string
let workspaceDir: string
const originalEnv = { ...process.env }

const base: WorkspaceManifest = {
  type: "worktable.workspace",
  version: 1,
  id: "ws_fixed",
  name: "Original",
  createdAt: "2026-01-01T00:00:00.000Z",
  cloud: { status: "unlinked" },
}

function manifestPath(): string {
  return join(workspaceDir, "worktable.workspace.json")
}

function seed(extra: Record<string, unknown> = {}): void {
  writeFileSync(
    manifestPath(),
    `${JSON.stringify({ ...base, ...extra }, null, 2)}\n`
  )
}

function readManifest(): Record<string, unknown> {
  return JSON.parse(readFileSync(manifestPath(), "utf8")) as Record<
    string,
    unknown
  >
}

function app() {
  const a = new Hono()
  a.use("/api/*", trustedLocalIdentity())
  a.route("/api/workspace", workspaceRouter)
  a.route("/api/system", systemRouter)
  return a
}

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "wt-ws-app-"))
  workspaceDir = mkdtempSync(join(tmpdir(), "wt-ws-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
  invalidateServerSettingsCache()
  delete process.env["WORKTABLE_REQUIRE_AUTH"]
  delete process.env["WORKTABLE_PUBLIC_URL"]
  delete process.env["HOST"]
})

afterEach(() => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  invalidateServerSettingsCache()
  rmSync(appDir, { recursive: true, force: true })
  rmSync(workspaceDir, { recursive: true, force: true })
  process.env = { ...originalEnv }
})

describe("GET /api/workspace/export", () => {
  it("exposes the durable export job and streaming download contract", async () => {
    seed()
    const created = await app().fetch(
      new Request("http://localhost/api/workspace/transfers/exports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ history: { mode: "none" } }),
      })
    )
    expect(created.status).toBe(202)
    const initial = (await created.json()) as { id: string; state: string }
    await waitForWorkspaceExportJob(initial.id)

    const current = await app().fetch(
      new Request("http://localhost/api/workspace/transfers/exports/current")
    )
    expect(await current.json()).toMatchObject({
      job: { id: initial.id, state: "complete" },
    })

    const status = await app().fetch(
      new Request(
        `http://localhost/api/workspace/transfers/exports/${initial.id}`
      )
    )
    expect(await status.json()).toMatchObject({
      id: initial.id,
      state: "complete",
      history: { mode: "none" },
      manifest: {
        source: { workspaceId: "ws_fixed" },
        history: { includedFiles: 0 },
      },
    })

    const download = await app().fetch(
      new Request(
        `http://localhost/api/workspace/transfers/exports/${initial.id}/download`
      )
    )
    expect(download.status).toBe(200)
    expect(download.headers.get("Content-Disposition")).toContain(".wtb")
    expect(new Uint8Array(await download.arrayBuffer()).subarray(0, 2)).toEqual(
      new Uint8Array([0x50, 0x4b])
    )
  })

  it("never lets an agent, or a token for less, start owner transfer jobs", async () => {
    seed()
    for (const token of [
      { scopes: ["*"], agent: "operator-shaped-agent" },
      { scopes: ["docs:read"] },
    ]) {
      const response = await app().fetch(
        new Request("http://localhost/api/workspace/transfers/exports", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${(await createToken(token)).token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ history: { mode: "all" } }),
        })
      )
      expect(response.status).toBe(403)
    }
  })

  it("requires same-origin access across the implicit-owner transfer API", async () => {
    seed()
    const requests = [
      new Request("http://localhost/api/workspace/transfers/exports", {
        method: "POST",
        headers: {
          Origin: "https://attacker.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      new Request("http://localhost/api/workspace/transfers/exports/fake", {
        headers: { Origin: "https://attacker.example" },
      }),
      new Request("http://localhost/api/workspace/transfers/exports/current", {
        headers: { Origin: "https://attacker.example" },
      }),
      new Request(
        "http://localhost/api/workspace/transfers/exports/fake/download",
        { headers: { Origin: "https://attacker.example" } }
      ),
      new Request("http://localhost/api/workspace/transfers/imports", {
        method: "POST",
        headers: {
          Origin: "https://attacker.example",
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      new Request(
        "http://localhost/api/workspace/transfers/imports/fake/content",
        {
          method: "PUT",
          headers: { Origin: "https://attacker.example" },
          body: new Uint8Array([1]),
        }
      ),
      new Request("http://localhost/api/workspace/transfers/imports/fake", {
        headers: { Origin: "https://attacker.example" },
      }),
      new Request("http://localhost/api/workspace/transfers/imports/current", {
        headers: { Origin: "https://attacker.example" },
      }),
      new Request(
        "http://localhost/api/workspace/transfers/imports/fake/prepare",
        {
          method: "POST",
          headers: { Origin: "https://attacker.example" },
          body: "{}",
        }
      ),
      new Request(
        "http://localhost/api/workspace/transfers/imports/fake/replace",
        {
          method: "POST",
          headers: { Origin: "https://attacker.example" },
          body: "{}",
        }
      ),
    ]

    for (const request of requests) {
      expect((await app().fetch(request)).status).toBe(401)
    }
  })
})

describe("workspace clear authorization", () => {
  it("rejects cross-origin browsers and agent tokens before creating a clear review", async () => {
    seed()
    const { token } = await createToken({
      scopes: ["docs:read"],
      agent: "claude",
    })
    for (const headers of [
      { Origin: "https://attacker.example" },
      { Authorization: `Bearer ${token}` },
    ] as Record<string, string>[]) {
      const response = await app().fetch(
        new Request("http://localhost/api/workspace/clear", {
          method: "POST",
          headers,
        })
      )
      expect([401, 403]).toContain(response.status)
    }
    expect(existsSync(join(appDir, "workspace-transfers", "jobs"))).toBe(false)
    expect(readManifest()).toMatchObject({ id: base.id, name: base.name })
  })
})

describe("PUT /api/workspace", () => {
  it("preserves every other manifest field byte-identically", async () => {
    seed({
      provenance: {
        mode: "sandbox",
        source: { label: "Alex Daily" },
        disposable: true,
      },
    })
    const res = await app().fetch(put({ name: "New Name" }))
    expect(res.status).toBe(200)
    const m = readManifest()
    expect(m["id"]).toBe("ws_fixed")
    expect(m["createdAt"]).toBe("2026-01-01T00:00:00.000Z")
    expect(m["type"]).toBe("worktable.workspace")
    expect(m["version"]).toBe(1)
    expect(m["cloud"]).toEqual({ status: "unlinked" })
    expect(m["provenance"]).toEqual({
      mode: "sandbox",
      source: { label: "Alex Daily" },
      disposable: true,
    })
    expect(m["name"]).toBe("New Name")
  })

  it("forbids a non-owner (scoped token) with 403 and does not write", async () => {
    seed()
    const { token } = await createToken({ scopes: ["docs:read"] })
    const res = await app().fetch(
      put({ name: "Hacked" }, { Authorization: `Bearer ${token}` })
    )
    expect(res.status).toBe(403)
    expect(readManifest()["name"]).toBe("Original")
  })
})
