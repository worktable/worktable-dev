import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import type { McpClientId, WorktableConfig } from "./config.ts"

// What setup turned off in each agent, kept once for everyone using this
// machine account rather than in each Worktable's own config. Two Worktables
// installed side by side can connect the same agent; only the first finds the
// account's Worktable on and turns it off, and whichever is removed last has
// to turn it back on.

type TurnedOff = Partial<Record<McpClientId, string[]>>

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
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
  return Object.fromEntries(
    Object.entries(parsed).flatMap(([id, names]) =>
      Array.isArray(names) ? [[id, names.filter((name): name is string => typeof name === "string")]] : []
    )
  )
}

function write(record: TurnedOff): void {
  const path = turnedOffPath()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
}

function update(change: (record: TurnedOff) => void): void {
  const record = read()
  change(record)
  write(record)
}

/** What any Worktable on this machine turned off in this agent. */
export function turnedOffIn(clientId: McpClientId): string[] {
  return read()[clientId] ?? []
}

/** Remember what setup turned off in an agent, besides what was turned off before. */
export function noteTurnedOff(clientId: McpClientId, names: readonly string[] = []): void {
  if (names.length === 0) return
  update((record) => {
    record[clientId] = [...new Set([...(record[clientId] ?? []), ...names])]
  })
}

/** Forget what was turned off in an agent, once it is back on. */
export function forgetTurnedOff(clientId: McpClientId): void {
  if (!existsSync(turnedOffPath())) return
  update((record) => {
    delete record[clientId]
  })
}

/**
 * Move what this Worktable's config remembers turning off, where an earlier
 * version kept it, into the machine's record. A config whose records can't
 * be moved keeps them.
 */
export function adoptTurnedOff(config: WorktableConfig): void {
  const moving = Object.entries(config.mcp.clients).filter(([, client]) => client?.turnedOff?.length)
  if (moving.length === 0) return
  try {
    for (const [id, client] of moving) noteTurnedOff(id as McpClientId, client!.turnedOff)
  } catch {
    return
  }
  for (const [, client] of moving) delete client!.turnedOff
}
