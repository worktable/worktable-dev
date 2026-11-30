import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { claudeCodeSettingsPath, codexPath } from "@worktable/mcp-connect"
import type { McpClientId, WorktableConfig } from "./config.ts"

// What setup turned off in each agent, kept once for everyone using this
// machine account rather than in each Worktable's own config. Two Worktables
// installed side by side can connect the same agent; only the first finds the
// account's Worktable on and turns it off, and whichever is removed last has
// to turn it back on. Each agent's record is kept by the file its switch is
// in, so agents with settings of their own, such as a second CODEX_HOME, keep
// theirs apart.

type TurnedOff = Partial<Record<McpClientId, Record<string, string[]>>>

function home(): string {
  return process.env["HOME"]?.trim() || homedir()
}

/** Outside every Worktable's app folder, so no one install owns it. */
export function turnedOffPath(): string {
  if (process.platform === "darwin") {
    return join(home(), "Library", "Application Support", "Worktable Agents", "turned-off.json")
  }
  const state = process.env["XDG_STATE_HOME"]?.trim()
  return join(state ? resolve(state) : join(home(), ".local", "state"), "worktable", "turned-off.json")
}

/** The file an agent's account switch is in; only Codex and Claude Code have one. */
function switchFile(clientId: McpClientId): string | undefined {
  if (clientId === "codex") return resolve(codexPath())
  if (clientId === "claude-code") return resolve(claudeCodeSettingsPath())
  return undefined
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function read(): TurnedOff {
  const path = turnedOffPath()
  if (!existsSync(path)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"))
  } catch {
    // A record that no longer reads starts again; what it held stays off.
    return {}
  }
  if (!isObject(parsed)) return {}
  const record: TurnedOff = {}
  for (const [id, files] of Object.entries(parsed)) {
    if (!isObject(files)) continue
    record[id as McpClientId] = Object.fromEntries(
      Object.entries(files).flatMap(([file, names]) =>
        Array.isArray(names) ? [[file, names.filter((name): name is string => typeof name === "string")]] : []
      )
    )
  }
  return record
}

/** Hold the record while one process reads and rewrites it. */
function locked<T>(run: () => T): T {
  const lock = `${turnedOffPath()}.lock`
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 })
  const deadline = Date.now() + 5_000
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 })
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
      try {
        // Held for milliseconds; an old one was left by a process that stopped.
        if (Date.now() - statSync(lock).mtimeMs > 10_000) rmSync(lock, { recursive: true, force: true })
      } catch {
        // Released meanwhile.
      }
      if (Date.now() > deadline) throw new Error(`Another Worktable is updating ${turnedOffPath()}.`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  try {
    return run()
  } finally {
    rmSync(lock, { recursive: true, force: true })
  }
}

function update(change: (record: TurnedOff) => void): void {
  locked(() => {
    const record = read()
    change(record)
    const path = turnedOffPath()
    const tmp = `${path}.tmp.${process.pid}`
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
    renameSync(tmp, path)
  })
}

/** What any Worktable on this machine turned off in this agent. */
export function turnedOffIn(clientId: McpClientId): string[] {
  const file = switchFile(clientId)
  return file ? (read()[clientId]?.[file] ?? []) : []
}

function noteTurnedOff(clientId: McpClientId, names: readonly string[]): void {
  const file = switchFile(clientId)
  if (!file || names.length === 0) return
  update((record) => {
    const files = (record[clientId] ??= {})
    files[file] = [...new Set([...(files[file] ?? []), ...names])]
  })
}

/** Forget what was turned off in an agent, once it is back on. */
export function forgetTurnedOff(clientId: McpClientId): void {
  const file = switchFile(clientId)
  if (!file || !existsSync(turnedOffPath())) return
  update((record) => {
    const files = record[clientId]
    if (!files) return
    delete files[file]
    if (Object.keys(files).length === 0) delete record[clientId]
  })
}

/**
 * Remember what setup turned off in an agent this config records. When the
 * machine's record can't be written, this config keeps it instead, as an
 * earlier version did, so removing the agent can still turn it back on.
 */
export function rememberTurnedOff(
  config: WorktableConfig,
  clientId: McpClientId,
  names: readonly string[] = []
): void {
  if (names.length === 0) return
  try {
    noteTurnedOff(clientId, names)
  } catch {
    const client = config.mcp.clients[clientId]
    if (client) client.turnedOff = [...new Set([...(client.turnedOff ?? []), ...names])]
  }
}

/**
 * Move what this Worktable's config remembers turning off, where an earlier
 * version kept it, into the machine's record. A record that can't be moved
 * stays in the config.
 */
export function adoptTurnedOff(config: WorktableConfig): void {
  for (const [id, client] of Object.entries(config.mcp.clients)) {
    if (!client?.turnedOff?.length) continue
    try {
      noteTurnedOff(id as McpClientId, client.turnedOff)
      delete client.turnedOff
    } catch {
      // Kept where it was.
    }
  }
}
