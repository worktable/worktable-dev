import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  createPairingSession,
  normalizePairingCode,
  redeemPairingSession,
} from "./pairing-store.ts"

let appDir: string

beforeEach(() => {
  appDir = mkdtempSync(join(tmpdir(), "worktable-pairing-app-"))
  setAppDirOverride(appDir)
})

afterEach(() => {
  setSystemTime()
  setAppDirOverride(null)
  if (existsSync(appDir)) rmSync(appDir, { recursive: true, force: true })
})

const OPTS = {
  client: "codex",
  scopes: ["docs:*", "search:read"],
  mcpUrl: "https://wt.example.com/mcp",
}

describe("pairing codes", () => {
  it("issues a formatted Crockford code and stores only its hash", async () => {
    const { code, session } = await createPairingSession(OPTS)
    // 5-5 grouping; alphabet excludes I, L, O, U.
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/)
    expect(session.id).toMatch(/^[0-9a-f]{12}$/)
    expect(session.status).toBe("pending")

    const raw = await readFile(join(appDir, "pairing.json"), "utf8")
    expect(raw).not.toContain(normalizePairingCode(code))
  })
})

describe("redemption", () => {
  it("resolves exactly one winner for concurrent redeems of one code", async () => {
    const { code } = await createPairingSession(OPTS)
    const results = await Promise.all([
      redeemPairingSession(code, { hostname: "a", client: null }),
      redeemPairingSession(code, { hostname: "b", client: null }),
      redeemPairingSession(code, { hostname: "c", client: null }),
    ])
    expect(results.filter((r) => r.ok)).toHaveLength(1)
  })
})
