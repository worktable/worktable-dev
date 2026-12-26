import { afterEach, beforeEach, expect, it, spyOn } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { agentKeysPath, fileKeyStore, KEY_SERVICE, type SecretsBackend } from "./agent-keys.ts"
import { repairKeyStore } from "./key-repair.ts"
import { readRouterState, updateRouterState } from "./router-state.ts"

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
