import { accessSync, constants, existsSync, mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { keychainWorksFor } from "./agent-entries.ts"
import {
  agentKeysPath,
  fileKeyStore,
  keychainKeyStore,
  type AgentKeyStore,
  type SecretsBackend,
} from "./agent-keys.ts"
import { ROUTED_PROGRAMS, PROGRAM_LABELS, type RoutedProgram } from "./routed-programs.ts"
import { readRouterState, updateRouterState, type KeyStoreKind, type RouterWorktable } from "./router-state.ts"
import { UsageError } from "./style.ts"

// `worktable mcp repair` for the keys themselves. The bridge tells an agent to
// run it when the store router.json records stops working. Repair probes that
// store again, under the environment each program gives the bridge; when it
// no longer works and the other store does, it moves the keys it can still
// read and records the other store, saying so. A Worktable whose keys can't be
// read at all is taken off the list, with the `worktable add` that brings it
// back. When neither store works, nothing changes.

export interface KeyRepairOptions {
  /** The programs set up on this computer, whose environments the keychain must work in. */
  programs: RoutedProgram[]
  /** Whether the keychain works for the bridge a program starts. */
  keychainWorksFor?: (program: RoutedProgram) => Promise<boolean>
  secrets?: SecretsBackend
  path?: string
}

const STORE_NAMES: Record<KeyStoreKind, string> = {
  keychain: "the keychain",
  file: "a private file",
}

/** A handle no Worktable has, to check the file store reads. */
const PROBE_HANDLE = "00000000"

/** Whether the file store can be read and written here. */
async function fileStoreWorks(path: string): Promise<boolean> {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    await fileKeyStore(path).get(ROUTED_PROGRAMS[0], PROBE_HANDLE)
    // Writes go to a new file renamed over the old one, so the folder must be writable, not the file.
    accessSync(dirname(path), constants.W_OK | constants.X_OK)
    if (existsSync(path)) accessSync(path, constants.R_OK)
    return true
  } catch {
    return false
  }
}

async function storeWorks(kind: KeyStoreKind, options: KeyRepairOptions): Promise<boolean> {
  if (kind === "file") return fileStoreWorks(options.path ?? agentKeysPath())
  const works = options.keychainWorksFor ?? keychainWorksFor
  for (const program of options.programs) if (!(await works(program))) return false
  return true
}

function openStore(kind: KeyStoreKind, options: KeyRepairOptions): AgentKeyStore {
  return kind === "keychain" ? keychainKeyStore(options.secrets) : fileKeyStore(options.path)
}

/** The command that adds a Worktable back. */
function addCommand(worktable: RouterWorktable): string {
  let origin = worktable.address ?? worktable.name
  try {
    origin = new URL(origin).origin
  } catch {
    // Not an address; name it as listed.
  }
  return `worktable add ${origin}`
}

/** Another repair changed router.json while this one was reading keys. */
class Superseded extends Error {}

/**
 * Make the recorded key store work again, or say why it can't. Returns
 * without a word when it works and every key is there.
 */
export async function repairKeyStore(options: KeyRepairOptions): Promise<void> {
  // The probes take seconds, too long to hold router.json's lock. A repair
  // that finds router.json changed under it starts again from what is there.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await repairOnce(options)
    } catch (error) {
      if (!(error instanceof Superseded)) throw error
    }
  }
  throw new UsageError("Another repair is changing Worktable's keys. Run `worktable mcp repair` again when it's done.")
}

async function repairOnce(options: KeyRepairOptions): Promise<void> {
  const state = readRouterState()
  const recorded = state?.keys
  if (!state || !recorded || options.programs.length === 0) return

  let kind = recorded
  const keys = new Map<string, { program: RoutedProgram; handle: string; key: string }>()
  if (!(await storeWorks(recorded, options))) {
    const other: KeyStoreKind = recorded === "keychain" ? "file" : "keychain"
    if (!(await storeWorks(other, options))) {
      throw new UsageError(
        `Worktable can't keep keys on this computer: neither the keychain nor a private file works for ${options.programs.map((program) => PROGRAM_LABELS[program]).join(" and ")}. Nothing was changed.`
      )
    }
    kind = other
  }

  // Every key the recorded store can still give, for every program.
  const from = openStore(recorded, options)
  // Each program's Worktable Cloud sign-in moves with the keys too.
  const handles = [...state.worktables.map((worktable) => worktable.handle), ...(state.cloud ? ["cloud"] : [])]
  for (const handle of handles) {
    const worktable = { handle }
    for (const program of ROUTED_PROGRAMS) {
      try {
        const key = await from.get(program, worktable.handle)
        if (key) keys.set(`${program}@${worktable.handle}`, { program, handle: worktable.handle, key })
      } catch {
        // Unreadable: this program's member of that Worktable can't be recovered from here.
      }
    }
  }

  if (kind !== recorded) {
    // Into the other store first; router.json names it only once all are there.
    const to = openStore(kind, options)
    const written: Array<{ program: RoutedProgram; handle: string }> = []
    try {
      for (const { program, handle, key } of keys.values()) {
        await to.set(program, handle, key)
        written.push({ program, handle })
      }
    } catch (error) {
      for (const { program, handle } of written) await to.delete(program, handle).catch(() => false)
      throw new UsageError(
        `Worktable couldn't move its keys to ${STORE_NAMES[kind]}: ${(error as Error).message}. Nothing was changed.`
      )
    }
  }

  // A Worktable on another computer with no key left is reached by no program here.
  const lost = state.worktables.filter(
    (worktable) =>
      worktable.kind === "self-hosted" &&
      !ROUTED_PROGRAMS.some((program) => keys.has(`${program}@${worktable.handle}`))
  )
  if (kind !== recorded || lost.length > 0) {
    updateRouterState((current) => {
      if (current.keys !== recorded || JSON.stringify(current.worktables) !== JSON.stringify(state.worktables)) {
        throw new Superseded()
      }
      current.keys = kind
      current.worktables = current.worktables.filter(
        (worktable) => !lost.some((gone) => gone.handle === worktable.handle)
      )
      if (current.default && !current.worktables.some((worktable) => worktable.handle === current.default)) {
        delete current.default
      }
    })
  }

  if (kind !== recorded) {
    // What moved no longer belongs in the store that stopped working.
    for (const { program, handle } of keys.values()) await from.delete(program, handle).catch(() => false)
    console.log(
      `Keys are now kept in ${STORE_NAMES[kind]}, since ${STORE_NAMES[recorded]} stopped working here.${keys.size > 0 ? ` Moved ${keys.size} key${keys.size === 1 ? "" : "s"}.` : ""}`
    )
  }
  for (const worktable of lost) {
    console.log(`${worktable.name}'s keys couldn't be read. Run \`${addCommand(worktable)}\` to connect it again.`)
  }
  for (const worktable of state.worktables) {
    if (worktable.kind !== "self-hosted" || lost.includes(worktable)) continue
    const missing = options.programs.filter((program) => !keys.has(`${program}@${worktable.handle}`))
    if (missing.length > 0) {
      console.log(
        `${missing.map((program) => PROGRAM_LABELS[program]).join(" and ")} lost ${worktable.name}'s key. Run \`${addCommand(worktable)}\` to connect it again.`
      )
    }
  }
}
