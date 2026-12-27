import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  setSystemTime,
} from "bun:test"
import {
  existsSync,
  mkdtempSync,
  rmSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setAppDirOverride } from "./app-storage.ts"
import {
  createPairingSession,
  getPairingSession,
  recordPairingProgress,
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

describe("progress and lifecycle", () => {
  it("keeps progress nonterminal until authenticated completion", async () => {
    const { code, session } = await createPairingSession(OPTS)

    expect(await recordPairingProgress(code, "config_written")).toEqual({
      ok: false,
      reason: "not_redeemed",
    })

    await redeemPairingSession(code, { hostname: "devbox", client: null })
    const progressed = await recordPairingProgress(
      code,
      "config_written",
      "~/.codex/config.toml"
    )
    expect(progressed.ok).toBe(true)

    const view = await getPairingSession(session.id)
    expect(view?.status).toBe("redeemed")
    expect(view?.outcome).toBeNull()
    expect(view?.events.map((e) => e.event)).toEqual([
      "redeemed",
      "config_written",
    ])

    await recordPairingProgress(code, "failed", "verification failed")
    expect((await getPairingSession(session.id))?.status).toBe("failed")
  })
})
