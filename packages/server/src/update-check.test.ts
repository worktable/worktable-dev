import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  checkForUpdate,
  resolveUpdateTarget,
  setUpdateChannel,
} from "./update-check.ts"

// Integration per the trophy: a real temp app dir for the cache and a real
// local HTTP server standing in for the release host (the same
// WORKTABLE_RELEASE_BASE_URL override install.sh honors).

const originalEnv = { ...process.env }
let appDir: string
let server: ReturnType<typeof Bun.serve> | null = null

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
    fetch() {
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

describe("release channels", () => {
  it("follows the newer of beta and stable on the beta channel", async () => {
    setUpdateChannel("beta")
    serveManifest(channels("0.0.10", { version: "0.0.11-dev.4+abc1234" }))
    expect((await checkForUpdate()).latest).toBe("0.0.11-dev.4+abc1234")
    server!.stop(true)
    serveManifest(channels("0.0.11", { version: "0.0.11-dev.4+abc1234" }))
    expect((await checkForUpdate({ force: true })).latest).toBe("0.0.11")
    server!.stop(true)
    // Compared by number, or 0.0.99 would win over 0.0.100.
    serveManifest(channels("0.0.100", { version: "0.0.99-dev.4+abc1234" }))
    expect((await checkForUpdate({ force: true })).latest).toBe("0.0.100")
    server!.stop(true)
    // A held beta leaves beta installs on stable.
    serveManifest(
      channels("0.0.10", { version: "0.0.11-dev.5+abc1234", held: true })
    )
    const held = await checkForUpdate({ force: true })
    expect(held.latest).toBe("0.0.10")
    expect(held.held).toBe(true)
  })
})

describe("resolveUpdateTarget", () => {
  it("installs nothing from a held channel or when already current", async () => {
    serveManifest(channels({ version: "0.0.11", held: true }))
    expect((await resolveUpdateTarget()).kind).toBe("held")
    server!.stop(true)
    serveManifest(channels("0.0.10"))
    expect((await resolveUpdateTarget()).kind).toBe("current")
  })
})
