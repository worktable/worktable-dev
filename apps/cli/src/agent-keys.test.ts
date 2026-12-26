import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AgentKeysUnavailableError,
  agentKeysPath,
  chooseKeyStore,
  fileKeyStore,
  KEYS_UNREADABLE_MESSAGE,
  openAgentKeyStore,
  type SecretsBackend,
} from "./agent-keys.ts"
import { readRouterState } from "./router-state.ts"

function fakeKeychain(options: { broken?: boolean } = {}): SecretsBackend & {
  entries: Map<string, string>
} {
  const entries = new Map<string, string>()
  const fail = () => {
    if (options.broken) throw new Error("Cannot autolaunch D-Bus without X11 $DISPLAY")
  }
  return {
    entries,
    async get({ service, name }) {
      fail()
      return entries.get(`${service}/${name}`) ?? null
    },
    async set({ service, name, value }) {
      fail()
      if (value === "") entries.delete(`${service}/${name}`)
      else entries.set(`${service}/${name}`, value)
    },
    async delete({ service, name }) {
      fail()
      return entries.delete(`${service}/${name}`)
    },
  }
}

const ACME = "p3x8w2ra"
const NORTHWIND = "k7q2m9xd"
const originalEnv = { ...process.env }
let root = ""

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "worktable-agent-keys-"))
  process.env["WORKTABLE_APP_DIR"] = join(root, "app")
})

afterEach(() => {
  process.env = { ...originalEnv }
  rmSync(root, { recursive: true, force: true })
})

describe("file key store", () => {
  it("refuses a file it can't read instead of writing over the keys in it", async () => {
    const store = fileKeyStore()
    await store.set("codex", ACME, "wt_aaa_codex")
    if (process.platform !== "win32") expect(statSync(agentKeysPath()).mode & 0o777).toBe(0o600)
    writeFileSync(agentKeysPath(), "{ not json")

    await expect(store.get("codex", ACME)).rejects.toThrow(KEYS_UNREADABLE_MESSAGE)
    await expect(store.set("codex", NORTHWIND, "wt_ccc_codex")).rejects.toBeInstanceOf(
      AgentKeysUnavailableError
    )
    expect(readFileSync(agentKeysPath(), "utf8")).toBe("{ not json")
  })
})

describe("choosing and opening the store", () => {
  it("records the file when the keychain can't be used", async () => {
    expect(await chooseKeyStore(fakeKeychain({ broken: true }))).toBe("file")
    expect(readRouterState()?.keys).toBe("file")
    expect(openAgentKeyStore().kind).toBe("file")
  })
})
