import { afterEach, beforeEach, expect, it, spyOn } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentKeysPath, fileKeyStore, KEY_SERVICE, type SecretsBackend } from "./agent-keys.ts"
import { repairKeyStore } from "./key-repair.ts"
import { readRouterState, routerStatePath, updateRouterState } from "./router-state.ts"

// The bridge tells an agent to run `worktable mcp repair` when it can't read
// its keys. These are the ways a key store stops working on a computer.

const ANA = "k7q2m9xd"
const ACME = "p3x8w2ra"
const originalEnv = { ...process.env }
let root = ""
let printed: string[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "worktable-key-repair-"))
  process.env["WORKTABLE_APP_DIR"] = join(root, "app")
  printed = []
  spyOn(console, "log").mockImplementation((line?: unknown) => {
    printed.push(String(line))
  })
})

afterEach(() => {
  process.env = { ...originalEnv }
  ;(console.log as unknown as { mockRestore(): void }).mockRestore()
  rmSync(root, { recursive: true, force: true })
})

/** An in-memory keychain shaped like Bun.secrets; set `broken` and every call throws. */
function fakeKeychain(entries: Record<string, string> = {}) {
  const store = new Map(Object.entries(entries).map(([name, value]) => [`${KEY_SERVICE}/${name}`, value]))
  const keychain = {
    broken: false as boolean,
    store,
    async get({ service, name }) {
      if (keychain.broken) throw new Error("Cannot autolaunch D-Bus without X11 $DISPLAY")
      return store.get(`${service}/${name}`) ?? null
    },
    async set({ service, name, value }) {
      if (keychain.broken) throw new Error("Cannot autolaunch D-Bus without X11 $DISPLAY")
      store.set(`${service}/${name}`, value)
    },
    async delete({ service, name }) {
      if (keychain.broken) throw new Error("Cannot autolaunch D-Bus without X11 $DISPLAY")
      return store.delete(`${service}/${name}`)
    },
  } satisfies SecretsBackend & { broken: boolean; store: Map<string, string> }
  return keychain
}

/** Ana is this computer's Worktable; Acme is on another computer and the Default. */
function listWorktables(keys: "keychain" | "file") {
  updateRouterState((state) => {
    state.keys = keys
    state.default = ACME
    state.worktables = [
      { handle: ANA, name: "Ana", kind: "this-computer" },
      { handle: ACME, name: "Acme", kind: "self-hosted", address: "https://acme.example.com/mcp" },
    ]
  })
}

const programs = ["codex", "claude-code"] as const

it("moves the keys it can still read to a private file when the keychain stops working for the programs", async () => {
  listWorktables("keychain")
  const keychain = fakeKeychain({
    [`codex@${ANA}`]: "wt_ana_codex",
    [`codex@${ACME}`]: "wt_acme_codex",
    [`claude-code@${ACME}`]: "wt_acme_claude",
  })

  // Readable from this terminal, but not in the environment Codex gives the bridge.
  await repairKeyStore({ programs: [...programs], secrets: keychain, keychainWorksFor: async (program) => program !== "codex" })

  expect(readRouterState()).toMatchObject({ keys: "file", default: ACME })
  expect(readRouterState()!.worktables.map((worktable) => worktable.name)).toEqual(["Ana", "Acme"])
  const file = fileKeyStore(agentKeysPath())
  expect(await file.get("codex", ACME)).toBe("wt_acme_codex")
  expect(await file.get("claude-code", ACME)).toBe("wt_acme_claude")
  expect(await file.get("codex", ANA)).toBe("wt_ana_codex")
  expect(keychain.store.size).toBe(0)
  expect(printed).toEqual([
    "Keys are now kept in a private file, since the keychain stopped working here. Moved 3 keys.",
  ])
})

it("moves each program's Worktable Cloud sign-in with the keys", async () => {
  listWorktables("keychain")
  updateRouterState((state) => {
    state.cloud = { origin: "https://cloud.example.test", installs: { codex: "abcdefghijklmnopqrstuvwx" } }
  })
  const keychain = fakeKeychain({ [`codex@${ACME}`]: "wt_acme_codex", "codex@cloud": '{"tokens":{"access_token":"a"}}' })
  await repairKeyStore({ programs: [...programs], secrets: keychain, keychainWorksFor: async () => false })
  expect(await fileKeyStore(agentKeysPath()).get("codex", "cloud")).toBe('{"tokens":{"access_token":"a"}}')
  expect(keychain.store.size).toBe(0)
})

it("names the Worktable to add again when the keychain can't give back its keys at all", async () => {
  listWorktables("keychain")
  const keychain = fakeKeychain({ [`codex@${ACME}`]: "wt_acme_codex" })
  keychain.broken = true

  await repairKeyStore({ programs: [...programs], secrets: keychain, keychainWorksFor: async () => false })

  // Nothing half-written: the file is the store, and Acme, with no key, is no longer listed.
  expect(readRouterState()).toEqual({ version: 1, worktables: [{ handle: ANA, name: "Ana", kind: "this-computer" }], keys: "file" })
  expect(printed).toEqual([
    "Keys are now kept in a private file, since the keychain stopped working here.",
    "Acme's keys couldn't be read. Run `worktable add https://acme.example.com` to connect it again.",
  ])
})

it("keeps a file store whose file was deleted, and names the Worktable to add again", async () => {
  listWorktables("file")
  const file = fileKeyStore(agentKeysPath())
  await file.set("codex", ACME, "wt_acme_codex")
  rmSync(agentKeysPath())

  await repairKeyStore({ programs: [...programs], keychainWorksFor: async () => true })

  expect(readRouterState()).toMatchObject({ keys: "file", worktables: [{ handle: ANA }] })
  expect(readRouterState()!.default).toBeUndefined()
  expect(printed).toEqual(["Acme's keys couldn't be read. Run `worktable add https://acme.example.com` to connect it again."])
})

it("changes nothing when no store works", async () => {
  listWorktables("keychain")
  const keychain = fakeKeychain({ [`codex@${ACME}`]: "wt_acme_codex" })
  keychain.broken = true
  // Where the file store would be is a folder, so it can't be used either.
  mkdirSync(agentKeysPath(), { recursive: true })
  const before = readFileSync(routerStatePath())

  await expect(
    repairKeyStore({ programs: [...programs], secrets: keychain, keychainWorksFor: async () => false })
  ).rejects.toThrow("Worktable can't keep keys on this computer: neither the keychain nor a private file works for Codex and Claude Code. Nothing was changed.")

  expect(readFileSync(routerStatePath())).toEqual(before)
  expect(keychain.store.get(`${KEY_SERVICE}/codex@${ACME}`)).toBe("wt_acme_codex")
  expect(printed).toEqual([])
})

it("changes nothing when the recorded store works and every key is there", async () => {
  listWorktables("keychain")
  const keychain = fakeKeychain({ [`codex@${ACME}`]: "wt_acme_codex", [`claude-code@${ACME}`]: "wt_acme_claude" })
  const before = readFileSync(routerStatePath())

  await repairKeyStore({ programs: [...programs], secrets: keychain, keychainWorksFor: async () => true })

  expect(readFileSync(routerStatePath())).toEqual(before)
  expect(keychain.store.size).toBe(2)
  expect(existsSync(agentKeysPath())).toBe(false)
  expect(printed).toEqual([])
})

it("loses nothing when two repairs run at once", async () => {
  listWorktables("keychain")
  const keychain = fakeKeychain({ [`codex@${ACME}`]: "wt_acme_codex" })
  const options = { programs: [...programs], secrets: keychain }
  // The second reads router.json, then probes until the first has moved the keys.
  let firstDone = () => {}
  const done = new Promise<void>((resolve) => (firstDone = resolve))
  const first = repairKeyStore({ ...options, keychainWorksFor: async () => false }).then(firstDone)
  const second = repairKeyStore({
    ...options,
    keychainWorksFor: async () => {
      await done
      return false
    },
  })

  await Promise.all([first, second])

  expect(readRouterState()).toMatchObject({ keys: "file", default: ACME })
  expect(readRouterState()!.worktables.map((worktable) => worktable.name)).toEqual(["Ana", "Acme"])
  expect(await fileKeyStore(agentKeysPath()).get("codex", ACME)).toBe("wt_acme_codex")
  expect(printed.filter((line) => line.includes("couldn't be read"))).toEqual([])
})

it("keeps a key file only its owner can read, since writes replace the file", async () => {
  listWorktables("file")
  await fileKeyStore(agentKeysPath()).set("codex", ACME, "wt_acme_codex")
  chmodSync(agentKeysPath(), 0o400)

  await repairKeyStore({ programs: ["codex"], keychainWorksFor: async () => true })

  expect(readRouterState()).toMatchObject({ keys: "file", default: ACME })
  expect(printed).toEqual([])
})
