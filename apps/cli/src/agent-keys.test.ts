import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  AgentKeysUnavailableError,
  agentKeysPath,
  chooseKeyStore,
  fileKeyStore,
  keychainKeyStore,
  KEY_SERVICE,
  KEYS_UNREADABLE_MESSAGE,
  openAgentKeyStore,
  type SecretsBackend,
} from "./agent-keys.ts"
import { readRouterState, routerStatePath, updateRouterState } from "./router-state.ts"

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

/** An in-memory keychain shaped like Bun.secrets; `broken` makes every call throw. */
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

describe("file key store", () => {
  it("keeps each program's key per Worktable in a file only this user can read", async () => {
    const store = fileKeyStore()
    await store.set("codex", ACME, "wt_aaa_codex")
    await store.set("claude-code", ACME, "wt_bbb_claude")
    await store.set("codex", NORTHWIND, "wt_ccc_codex")

    expect(await store.get("codex", ACME)).toBe("wt_aaa_codex")
    expect(await store.get("claude-code", ACME)).toBe("wt_bbb_claude")
    expect(await store.get("claude-code", NORTHWIND)).toBeNull()
    if (process.platform !== "win32") expect(statSync(agentKeysPath()).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(agentKeysPath(), "utf8"))).toEqual({
      version: 1,
      keys: {
        [`codex@${ACME}`]: "wt_aaa_codex",
        [`claude-code@${ACME}`]: "wt_bbb_claude",
        [`codex@${NORTHWIND}`]: "wt_ccc_codex",
      },
    })

    expect(await store.delete("codex", ACME)).toBe(true)
    expect(await store.delete("codex", ACME)).toBe(false)
    expect(await store.get("codex", ACME)).toBeNull()
    expect(await store.get("codex", NORTHWIND)).toBe("wt_ccc_codex")
  })

  it("refuses a file it can't read instead of writing over the keys in it", async () => {
    const store = fileKeyStore()
    await store.set("codex", ACME, "wt_aaa_codex")
    writeFileSync(agentKeysPath(), "{ not json")

    await expect(store.get("codex", ACME)).rejects.toThrow(KEYS_UNREADABLE_MESSAGE)
    await expect(store.set("codex", NORTHWIND, "wt_ccc_codex")).rejects.toBeInstanceOf(
      AgentKeysUnavailableError
    )
    expect(readFileSync(agentKeysPath(), "utf8")).toBe("{ not json")
  })

  it("rejects an empty key and names that aren't a program and a handle", async () => {
    const store = fileKeyStore()
    await expect(store.set("codex", ACME, "")).rejects.toThrow("can't be empty")
    await expect(store.set("Codex App", ACME, "wt_aaa")).rejects.toThrow("Not a program id")
    await expect(store.get("codex", "acme")).rejects.toThrow("Not a Worktable handle")
  })
})

describe("keychain key store", () => {
  it("stores keys under service Worktable and account program@handle", async () => {
    const secrets = fakeKeychain()
    const store = keychainKeyStore(secrets)
    await store.set("codex", ACME, "wt_aaa_codex")

    expect([...secrets.entries]).toEqual([[`${KEY_SERVICE}/codex@${ACME}`, "wt_aaa_codex"]])
    expect(await store.get("codex", ACME)).toBe("wt_aaa_codex")
    expect(await store.delete("codex", ACME)).toBe(true)
    expect(secrets.entries.size).toBe(0)
  })

  it("reports a keychain that stops working with the repair message", async () => {
    const store = keychainKeyStore(fakeKeychain({ broken: true }))
    await expect(store.get("codex", ACME)).rejects.toThrow(KEYS_UNREADABLE_MESSAGE)
  })
})

describe("choosing and opening the store", () => {
  it("records the keychain when the probe works and leaves nothing behind", async () => {
    const secrets = fakeKeychain()
    updateRouterState((state) => {
      state.default = ACME
      state.worktables.push({ handle: ACME, name: "Acme", kind: "this-computer" })
    })

    expect(await chooseKeyStore(secrets)).toBe("keychain")
    expect(secrets.entries.size).toBe(0)
    expect(readRouterState()).toEqual({
      version: 1,
      default: ACME,
      worktables: [{ handle: ACME, name: "Acme", kind: "this-computer" }],
      keys: "keychain",
    })
    if (process.platform !== "win32") expect(statSync(routerStatePath()).mode & 0o777).toBe(0o600)
    expect(openAgentKeyStore({ secrets }).kind).toBe("keychain")
  })

  it("records the file when the keychain can't be used", async () => {
    expect(await chooseKeyStore(fakeKeychain({ broken: true }))).toBe("file")
    expect(readRouterState()?.keys).toBe("file")
    expect(openAgentKeyStore().kind).toBe("file")
  })

  it("never falls back to the file when the recorded keychain fails at run time", async () => {
    await chooseKeyStore(fakeKeychain())
    const store = openAgentKeyStore({ secrets: fakeKeychain({ broken: true }) })

    expect(store.kind).toBe("keychain")
    await expect(store.get("codex", ACME)).rejects.toBeInstanceOf(AgentKeysUnavailableError)
    await expect(store.set("codex", ACME, "wt_aaa_codex")).rejects.toBeInstanceOf(
      AgentKeysUnavailableError
    )
    expect(() => statSync(agentKeysPath())).toThrow()
  })

  it("refuses to open a store before setup chose one", () => {
    expect(() => openAgentKeyStore()).toThrow(KEYS_UNREADABLE_MESSAGE)
  })
})
