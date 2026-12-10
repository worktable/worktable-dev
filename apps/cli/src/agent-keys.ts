import { getAppDir } from "@worktable/server/app-storage"
import { isWorktableHandle } from "@worktable/mcp-router"
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { withFileLock } from "./file-lock.ts"
import { readRouterState, updateRouterState, type KeyStoreKind } from "./router-state.ts"

// Each program's key for each Worktable it reaches, kept outside every config
// file. The OS keychain when it works on this computer (macOS Keychain, Secret
// Service on a Linux desktop, Windows Credential Manager); otherwise a file
// only this user can read. Setup decides once and records the choice in
// router.json. A store that later fails is reported, never silently swapped
// for the other one: only `worktable mcp repair` moves keys, and it says so
// (key-repair.ts).

export const KEY_SERVICE = "Worktable"

export const KEYS_UNREADABLE_MESSAGE =
  "Worktable can't read its keys on this computer. Run `worktable mcp repair`."

/** The part of `Bun.secrets` the key store uses. */
export interface SecretsBackend {
  get(options: { service: string; name: string }): Promise<string | null>
  set(options: { service: string; name: string; value: string }): Promise<void>
  delete(options: { service: string; name: string }): Promise<boolean>
}

export interface AgentKeyStore {
  readonly kind: KeyStoreKind
  get(program: string, handle: string): Promise<string | null>
  set(program: string, handle: string, key: string): Promise<void>
  /** True when a key was there. */
  delete(program: string, handle: string): Promise<boolean>
}

/** The recorded store can't be used. Callers show the message and stop. */
export class AgentKeysUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(KEYS_UNREADABLE_MESSAGE, options)
    this.name = "AgentKeysUnavailableError"
  }
}

const PROGRAM = /^[a-z0-9][a-z0-9-]{0,63}$/

/**
 * `<program>@<handle>`, for example `codex@p3x8w2ra`, or `<program>@cloud`
 * for the program's Worktable Cloud sign-in (cloud-login.ts).
 */
export function agentKeyAccount(program: string, handle: string): string {
  if (!PROGRAM.test(program)) throw new Error(`Not a program id: ${program}`)
  if (handle !== "cloud" && !isWorktableHandle(handle)) throw new Error(`Not a Worktable handle: ${handle}`)
  return `${program}@${handle}`
}

function checkedKey(key: string): string {
  // An empty value would delete the keychain entry instead of storing it.
  if (!key) throw new Error("An agent key can't be empty.")
  return key
}

function systemSecrets(): SecretsBackend {
  return Bun.secrets
}

export function keychainKeyStore(secrets: SecretsBackend = systemSecrets()): AgentKeyStore {
  async function guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (cause) {
      throw new AgentKeysUnavailableError({ cause })
    }
  }
  return {
    kind: "keychain",
    get: async (program, handle) => {
      const name = agentKeyAccount(program, handle)
      return guarded(() => secrets.get({ service: KEY_SERVICE, name }))
    },
    set: async (program, handle, key) => {
      const name = agentKeyAccount(program, handle)
      const value = checkedKey(key)
      await guarded(() => secrets.set({ service: KEY_SERVICE, name, value }))
    },
    delete: async (program, handle) => {
      const name = agentKeyAccount(program, handle)
      return guarded(() => secrets.delete({ service: KEY_SERVICE, name }))
    },
  }
}

export function agentKeysPath(): string {
  return join(getAppDir(), "agent-keys.json")
}

interface KeyFile {
  version: 1
  keys: Record<string, string>
}

function readKeyFile(path: string): KeyFile {
  if (!existsSync(path)) return { version: 1, keys: {} }
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"))
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const { version, keys } = parsed as Record<string, unknown>
      if (version === 1 && keys && typeof keys === "object" && !Array.isArray(keys)) {
        const entries = Object.entries(keys).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
        return { version: 1, keys: Object.fromEntries(entries) }
      }
    }
  } catch (cause) {
    throw new AgentKeysUnavailableError({ cause })
  }
  // Never rewrite a file this version can't read: the keys in it would be lost.
  throw new AgentKeysUnavailableError()
}

function writeKeyFile(path: string, file: KeyFile): void {
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

/** `<app dir>/agent-keys.json`, mode 0600, for computers with no usable keychain. */
export function fileKeyStore(path: string = agentKeysPath()): AgentKeyStore {
  function change<T>(edit: (keys: Record<string, string>) => T): T {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    try {
      return withFileLock(path, () => {
        const file = readKeyFile(path)
        const result = edit(file.keys)
        writeKeyFile(path, file)
        return result
      })
    } catch (cause) {
      if (cause instanceof AgentKeysUnavailableError) throw cause
      throw new AgentKeysUnavailableError({ cause })
    }
  }
  return {
    kind: "file",
    get: async (program, handle) => {
      const name = agentKeyAccount(program, handle)
      return readKeyFile(path).keys[name] ?? null
    },
    set: async (program, handle, key) => {
      const name = agentKeyAccount(program, handle)
      const value = checkedKey(key)
      change((keys) => {
        keys[name] = value
      })
    },
    delete: async (program, handle) => {
      const name = agentKeyAccount(program, handle)
      if (!existsSync(path)) return false
      return change((keys) => {
        const had = name in keys
        delete keys[name]
        return had
      })
    },
  }
}

const PROBE_ACCOUNT = "probe"

/**
 * Whether the keychain stores, returns and deletes a value right now, in this
 * process's environment. Run it under the environment the program gives the
 * bridge: a Linux keychain needs the session bus, which a program may not pass.
 */
export async function probeKeychain(secrets: SecretsBackend = systemSecrets()): Promise<boolean> {
  const value = `probe-${crypto.randomUUID()}`
  const entry = { service: KEY_SERVICE, name: PROBE_ACCOUNT }
  try {
    await secrets.set({ ...entry, value })
    const read = await secrets.get(entry)
    const deleted = await secrets.delete(entry)
    return read === value && deleted && (await secrets.get(entry)) === null
  } catch {
    try {
      await secrets.delete(entry)
    } catch {
      // Nothing was stored, or the keychain is gone; either way nothing is left to clean.
    }
    return false
  }
}

/** Probe the keychain and record in router.json which store this computer uses. */
export async function chooseKeyStore(secrets: SecretsBackend = systemSecrets()): Promise<KeyStoreKind> {
  const kind: KeyStoreKind = (await probeKeychain(secrets)) ? "keychain" : "file"
  updateRouterState((state) => {
    state.keys = kind
  })
  return kind
}

/**
 * The store router.json records. Throws AgentKeysUnavailableError when none
 * was recorded; the recorded store's own failures surface on each call.
 */
export function openAgentKeyStore(options: { secrets?: SecretsBackend; path?: string } = {}): AgentKeyStore {
  let kind: KeyStoreKind | undefined
  try {
    kind = readRouterState()?.keys
  } catch (cause) {
    throw new AgentKeysUnavailableError({ cause })
  }
  if (kind === "keychain") return keychainKeyStore(options.secrets ?? systemSecrets())
  if (kind === "file") return fileKeyStore(options.path)
  throw new AgentKeysUnavailableError()
}
