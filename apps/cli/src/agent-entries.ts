import {
  DEFAULT_ENTRY,
  hasStdioEntry,
  readWorktableEntryConfigs,
  type StdioTarget,
  type WorktableEntryConfig,
} from "@worktable/mcp-connect"
import { isAbsolute, resolve } from "node:path"
import { PREVIEW_TOOLS_SETTING } from "./routed-programs.ts"
import { readRouterState, sameAddress, updateRouterState } from "./router-state.ts"
import { isCloudHost, readIdentity, type RoutedProgram } from "./worktables.ts"

// With agent previews on, Codex and Claude Code each get one `worktable`
// entry that runs `worktable mcp --client <program>`. Setup folds the
// entries an earlier setup wrote, one per Worktable, into it: each key moves
// to the key store, so the agent stays the same member everywhere. Only
// Worktable's own entries are read or changed. Cloud entries, which sign in
// through the program itself, stay as they are.

/** What Codex always passes to a server, measured with Codex 0.172. */
const CODEX_PASSED_ENV = ["HOME", "LANG", "LOGNAME", "PATH", "SHELL", "USER"]
/** A Linux desktop keychain is reached over the session bus, which Codex passes only when asked. */
const LINUX_KEYCHAIN_ENV = ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR"]
/** Agent previews turned on for a shell rather than in Settings reach the bridge too. */
const PREVIEW_OVERRIDE_ENV = "WORKTABLE_MCP_PREVIEW"

/**
 * How to run this CLI again. An installed CLI's launcher keeps its path when
 * `worktable update` installs a new version; the binary it runs doesn't, since
 * each version gets its own folder. A source checkout runs its script.
 */
export function selfCommand(): string[] {
  const launcher = process.env["WORKTABLE_LAUNCHER"]?.trim()
  if (launcher) return [launcher]
  const script = process.argv[1]
  if (script && isAbsolute(script) && !script.startsWith("/$bunfs/")) return [process.execPath, script]
  return [process.execPath]
}

/** The entry that starts the routing bridge for this program. */
export function bridgeTarget(program: RoutedProgram): StdioTarget {
  const [command, ...prefix] = selfCommand()
  // A launcher sets the app folder itself; a bare binary is told where it is.
  const appDir = process.env["WORKTABLE_APP_DIR"]?.trim()
  const env = !process.env["WORKTABLE_LAUNCHER"]?.trim() && appDir ? { WORKTABLE_APP_DIR: resolve(appDir) } : undefined
  return {
    command: command!,
    args: [...prefix, "mcp", "--client", program],
    ...(env ? { env } : {}),
    ...(program === "codex"
      ? { envVars: [...(process.platform === "linux" ? LINUX_KEYCHAIN_ENV : []), PREVIEW_OVERRIDE_ENV] }
      : {}),
  }
}

/** Whether a Worktable entry runs the routing bridge for this program. */
export function isBridgeEntry(entry: WorktableEntryConfig, program: RoutedProgram): boolean {
  const args = entry.args ?? []
  return Boolean(entry.command) && args.slice(-3).join(" ") === `mcp --client ${program}`
}

/** The environment the program gives the bridge. Codex passes only a few variables; Claude Code passes all of its own. */
export function programEnvironment(program: RoutedProgram, target: StdioTarget): Record<string, string> {
  const own = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string")
  )
  if (program === "claude-code") return { ...own, ...target.env }
  const passed = new Set([...CODEX_PASSED_ENV, ...(target.envVars ?? [])])
  return { ...Object.fromEntries(Object.entries(own).filter(([key]) => passed.has(key))), ...target.env }
}

/** `worktable mcp keys-probe`: whether the keychain works in this process's environment. */
const KEYS_PROBE_ARGS = ["mcp", "keys-probe"]

/**
 * Settle where keys are kept, once per computer: the keychain only when it
 * works in the environment every program here gives the bridge. The probe
 * runs as its own process with that environment, since a keychain's
 * connection is set up from the environment a process starts with.
 */
export async function settleKeyStore(programs: RoutedProgram[]): Promise<void> {
  if (readRouterState()?.keys) return
  let works = true
  for (const program of programs) {
    works = await keychainWorksFor(program)
    if (!works) break
  }
  updateRouterState((state) => {
    state.keys = works ? "keychain" : "file"
  })
}

/** Whether the keychain works for the bridge this program starts, probed in a process with its environment. */
export async function keychainWorksFor(program: RoutedProgram): Promise<boolean> {
  try {
    const child = Bun.spawn([...selfCommand(), ...KEYS_PROBE_ARGS], {
      env: programEnvironment(program, bridgeTarget(program)),
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    })
    const timer = setTimeout(() => child.kill(), 15_000)
    const code = await child.exited
    clearTimeout(timer)
    return code === 0
  } catch {
    return false
  }
}

/** One Worktable an entry reached, now reached through the bridge. */
export interface FoldedWorktable {
  /** The entry it had. */
  entry: string
  handle: string
  name: string
  kind: "this-computer" | "self-hosted"
  address?: string
  key?: string
}

export interface FoldPlan {
  program: RoutedProgram
  /** The bridge entry's name. */
  entry: string
  target: StdioTarget
  folded: FoldedWorktable[]
  /** Entries left as they are, and why, when the person would want to know. */
  left: Array<{ entry: string; reason: string }>
  /** Every Worktable entry the program has, and the bridge entry among them. */
  names: string[]
  bridge?: string
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ""
  }
}

const IDENTITY_TIMEOUT_MS = 5_000

/**
 * What folding this program's entries does. Reads only: each key that isn't
 * this computer's is asked once which Worktable it reaches.
 */
export async function planFold(
  program: RoutedProgram,
  here: { endpoint: string; handle: string; name: string }
): Promise<FoldPlan> {
  const entries = readWorktableEntryConfigs(program)
  const target = bridgeTarget(program)
  const left: FoldPlan["left"] = []
  const looked = await Promise.all(
    entries.map(async (entry): Promise<FoldedWorktable | null> => {
      if (!entry.url) return null
      if (sameAddress(entry.url, here.endpoint)) {
        return { entry: entry.name, handle: here.handle, name: here.name, kind: "this-computer", ...(entry.token ? { key: entry.token } : {}) }
      }
      // A Cloud entry signs in through the program itself; a keyless one can't be routed.
      if (isCloudHost(hostOf(entry.url)) || !entry.token) return null
      try {
        const identity = await readIdentity(entry.url, entry.token, AbortSignal.timeout(IDENTITY_TIMEOUT_MS))
        if (!identity.handle) {
          left.push({
            entry: entry.name,
            reason: `turn on ${PREVIEW_TOOLS_SETTING} in ${identity.name || hostOf(entry.url)} first`,
          })
          return null
        }
        // This computer's Worktable is reached here, never at an address that claims to be it.
        if (identity.handle === here.handle) {
          left.push({ entry: entry.name, reason: `${hostOf(entry.url)} answers as this computer's Worktable` })
          return null
        }
        return {
          entry: entry.name,
          handle: identity.handle,
          name: identity.name || hostOf(entry.url),
          kind: "self-hosted",
          address: entry.url,
          key: entry.token,
        }
      } catch (error) {
        left.push({ entry: entry.name, reason: `${hostOf(entry.url)} couldn't be reached (${(error as Error).message})` })
        return null
      }
    })
  )
  const folded = looked.filter((worktable): worktable is FoldedWorktable => worktable !== null)
  const bridge = entries.find((entry) => isBridgeEntry(entry, program))?.name
  const plan: FoldPlan = { program, entry: DEFAULT_ENTRY, target, folded, left, names: entries.map((entry) => entry.name), ...(bridge ? { bridge } : {}) }
  settleBridgeEntry(plan)
  return plan
}

/**
 * Name the bridge entry from what folds: `worktable` unless an entry that
 * stays has it, then the name this computer's entry had. Run it again when
 * fewer entries fold, so an entry left as it is keeps its name.
 */
export function settleBridgeEntry(plan: FoldPlan): void {
  const freed = new Set([...plan.folded.map((worktable) => worktable.entry), ...(plan.bridge ? [plan.bridge] : [])])
  const taken = new Set(plan.names.filter((name) => !freed.has(name)))
  const own = plan.folded.find((worktable) => worktable.kind === "this-computer")?.entry
  let entry = plan.bridge ?? [DEFAULT_ENTRY, own].find((name): name is string => !!name && !taken.has(name))
  for (let n = 2; !entry; n++) if (!taken.has(`${DEFAULT_ENTRY}-${n}`)) entry = `${DEFAULT_ENTRY}-${n}`
  plan.entry = entry
}

/**
 * Whether folding would change this program: an entry to fold, or a bridge
 * entry that runs something else. A program with no Worktable entry left is
 * the person's choice, so nothing is added back.
 */
export function foldWanted(program: RoutedProgram, endpoint: string): boolean {
  const entries = readWorktableEntryConfigs(program)
  const bridge = entries.find((entry) => isBridgeEntry(entry, program))
  if (bridge && !hasStdioEntry(program, bridge.name, bridgeTarget(program))) return true
  return entries.some(
    (entry) =>
      entry.url !== undefined &&
      (sameAddress(entry.url, endpoint) || (entry.token !== undefined && !isCloudHost(hostOf(entry.url))))
  )
}

/** Whether this program has a bridge entry, which setup with previews off replaces. */
export function hasBridgeEntry(program: RoutedProgram, entry?: string): boolean {
  return readWorktableEntryConfigs(program).some(
    (listed) => (entry === undefined || listed.name === entry) && isBridgeEntry(listed, program)
  )
}
