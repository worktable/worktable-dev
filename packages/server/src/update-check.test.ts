import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  checkForUpdate,
  compareVersions,
  getCachedUpdateCheck,
  getUpdateCheckCachePath,
  isNewerVersion,
  resolveUpdateTarget,
  setUpdateChannel,
} from "./update-check.ts"

// Integration per the trophy: a real temp app dir for the cache and a real
// local HTTP server standing in for the release host (the same
// WORKTABLE_RELEASE_BASE_URL override install.sh honors).

const originalEnv = { ...process.env }
let appDir: string
let server: ReturnType<typeof Bun.serve> | null = null
let requests = 0
let lastPath = ""

interface TestChannel {
  version: string
  held?: boolean
}

/** A channels.json body: stable plus an optional beta entry. */
function channels(stable: string | TestChannel, beta?: TestChannel): string {
  const entry = (value: string | TestChannel) =>
    typeof value === "string"
      ? { version: value, held: false }
      : { version: value.version, held: value.held ?? false }
  return JSON.stringify({
    schema: 1,
    channels: { stable: entry(stable), ...(beta ? { beta: entry(beta) } : {}) },
  })
}

function serveManifest(body: string, status = 200): void {
  server = Bun.serve({
    port: 0,
    fetch(req) {
      requests += 1
      lastPath = new URL(req.url).pathname
      return new Response(body, {
        status,
        headers: { "Content-Type": "application/json" },
      })
    },
  })
  process.env["WORKTABLE_RELEASE_BASE_URL"] = `http://127.0.0.1:${server.port}`
}

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "wt-update-check-"))
  setAppDirOverride(appDir)
  requests = 0
  lastPath = ""
  // An "installed release build": the launcher would stamp this.
  process.env["WORKTABLE_VERSION"] = "0.0.10"
  delete process.env["WORKTABLE_NO_UPDATE_CHECK"]
})

afterEach(() => {
  server?.stop(true)
  server = null
  setAppDirOverride(null)
  rmSync(appDir, { recursive: true, force: true })
  process.env = { ...originalEnv }
})

describe("version comparison", () => {
  it("orders beta builds after the release they follow and before the next", () => {
    expect(isNewerVersion("0.1.24-dev.7+aaaaaaa", "0.1.23")).toBe(true)
    expect(isNewerVersion("0.1.24", "0.1.24-dev.7+aaaaaaa")).toBe(true)
    expect(isNewerVersion("0.1.24-dev.10", "0.1.24-dev.9")).toBe(true)
    // Build metadata names a commit; it never orders versions.
    expect(
      compareVersions("0.1.24-dev.7+aaaaaaa", "0.1.24-dev.7+bbbbbbb")
    ).toBe(0)
  })

  it("compares segments numerically, not lexically", () => {
    expect(isNewerVersion("0.0.10", "0.0.9")).toBe(true)
    expect(isNewerVersion("0.0.9", "0.0.10")).toBe(false)
    expect(isNewerVersion("0.1.0", "0.0.99")).toBe(true)
    expect(isNewerVersion("v0.0.11", "0.0.10")).toBe(true)
    expect(compareVersions("0.0.10", "v0.0.10")).toBe(0)
    // Invalid input never reports newer.
    expect(isNewerVersion("latest", "0.0.10")).toBe(false)
  })
})

describe("checkForUpdate", () => {
  it("fetches channels.json, reports the newer version, and caches it", async () => {
    serveManifest(channels("0.0.11"))
    const result = await checkForUpdate()
    expect(lastPath).toBe("/channels.json")
    expect(result.channel).toBe("stable")
    expect(result.current).toBe("0.0.10")
    expect(result.latest).toBe("0.0.11")
    expect(result.updateAvailable).toBe(true)
    expect(result.checkedAt).toBeTruthy()
    expect(result.lastAttemptAt).toBeTruthy()
    expect(result.checkTtlRemainingMs).toBeGreaterThan(0)
    expect(result.checkTtlRemainingMs).toBeLessThanOrEqual(6 * 60 * 60_000)
    expect(result.checkStatus).toBe("fresh")
    expect(existsSync(getUpdateCheckCachePath())).toBe(true)
    expect(requests).toBe(1)
  })

  it("serves from the cache within the TTL and refetches on force", async () => {
    serveManifest(channels("0.0.11"))
    await checkForUpdate()
    const second = await checkForUpdate()
    expect(second.latest).toBe("0.0.11")
    expect(requests).toBe(1)
    await checkForUpdate({ force: true })
    expect(requests).toBe(2)
  })

  it("falls back to the stale cache when the release server fails", async () => {
    serveManifest(channels("0.0.11"))
    await checkForUpdate()
    server!.stop(true)
    serveManifest("oops", 500)
    const result = await checkForUpdate({ force: true })
    expect(result.latest).toBe("0.0.11")
    expect(result.updateAvailable).toBe(true)
    expect(result.checkStatus).toBe("failed")
    expect(result.lastAttemptAt).toBeTruthy()
  })

  it("makes no network call for a source build (no WORKTABLE_VERSION)", async () => {
    serveManifest(channels("9.9.9"))
    delete process.env["WORKTABLE_VERSION"]
    const result = await checkForUpdate()
    expect(result.latest).toBeNull()
    expect(requests).toBe(0)
  })

  it("makes no network call when WORKTABLE_NO_UPDATE_CHECK is set", async () => {
    serveManifest(channels("9.9.9"))
    process.env["WORKTABLE_NO_UPDATE_CHECK"] = "1"
    const result = await checkForUpdate()
    expect(result.latest).toBeNull()
    expect(requests).toBe(0)
  })
})

describe("release channels", () => {
  it("offers nothing new from a held channel and says so", async () => {
    serveManifest(channels({ version: "0.0.11", held: true }))
    const result = await checkForUpdate()
    expect(result.latest).toBeNull()
    expect(result.updateAvailable).toBe(false)
    expect(result.held).toBe(true)
    expect(result.checkStatus).toBe("fresh")
  })

  it("rejects a manifest that doesn't say whether stable is held", async () => {
    serveManifest(
      JSON.stringify({ schema: 1, channels: { stable: { version: "0.0.11" } } })
    )
    const result = await checkForUpdate()
    expect(result.latest).toBeNull()
    expect(result.checkStatus).toBe("failed")
  })

  it("follows the newer of beta and stable on the beta channel", async () => {
    setUpdateChannel("beta")
    serveManifest(channels("0.0.10", { version: "0.0.11-dev.4+abc1234" }))
    expect((await checkForUpdate()).latest).toBe("0.0.11-dev.4+abc1234")
    server!.stop(true)
    serveManifest(channels("0.0.11", { version: "0.0.11-dev.4+abc1234" }))
    expect((await checkForUpdate({ force: true })).latest).toBe("0.0.11")
    server!.stop(true)
    // A held beta leaves beta installs on stable.
    serveManifest(
      channels("0.0.10", { version: "0.0.11-dev.5+abc1234", held: true })
    )
    const held = await checkForUpdate({ force: true })
    expect(held.latest).toBe("0.0.10")
    expect(held.held).toBe(true)
  })

  it("does not reuse another channel's cached answer", async () => {
    serveManifest(channels("0.0.10", { version: "0.0.11-dev.1+abc1234" }))
    expect((await checkForUpdate()).latest).toBe("0.0.10")
    setUpdateChannel("beta")
    expect(getCachedUpdateCheck().checkStatus).toBe("unchecked")
    expect((await checkForUpdate()).latest).toBe("0.0.11-dev.1+abc1234")
    expect(requests).toBe(2)
  })
})

describe("resolveUpdateTarget", () => {
  it("fetches fresh every time and fails closed when the manifest is unreachable", async () => {
    serveManifest(channels("0.0.11"))
    expect(await resolveUpdateTarget()).toEqual({
      kind: "available",
      version: "0.0.11",
      channel: "stable",
    })
    expect((await resolveUpdateTarget()).kind).toBe("available")
    expect(requests).toBe(2) // no TTL — every call is a real fetch
    server!.stop(true)
    serveManifest("oops", 500)
    expect((await resolveUpdateTarget()).kind).toBe("unreachable")
    // The failed resolve did not erase the last known answer.
    expect(getCachedUpdateCheck().latest).toBe("0.0.11")
  })

  it("installs nothing from a held channel or when already current", async () => {
    serveManifest(channels({ version: "0.0.11", held: true }))
    expect((await resolveUpdateTarget()).kind).toBe("held")
    server!.stop(true)
    serveManifest(channels("0.0.10"))
    expect((await resolveUpdateTarget()).kind).toBe("current")
  })
})
