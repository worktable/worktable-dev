import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

/**
 * Worktable's app in OpenAI's catalog, in production and in staging. Codex
 * signed in to a ChatGPT account lists the apps that account connected as
 * `codex_apps` tools, so an agent on Codex could otherwise reach Worktable
 * through the account and post as "ChatGPT".
 */
export const WORKTABLE_CODEX_APP_IDS = [
  "asdk_app_6ac4b8759d30819186ae134d52d04610",
  "asdk_app_6adc980e36f881919f2c957e7780cdfd",
] as const

/** The connection the plugin paired, as the agent's tools should use it. */
export interface OwnConnection {
  /** The Worktable address the channel uses. */
  server: string
  token: string
}

export interface CodexConfigChange {
  text: string
  /** Worktable servers taken out of the Codex config. */
  removedServers: string[]
  /** Whether Worktable's app was turned on, or not yet turned off. */
  turnedOffApp: boolean
}

interface Block {
  /** The table's key path; the file's top level has none. */
  header: string[]
  arrayOfTables: boolean
  /** Line of the header, or -1 for the top level. */
  start: number
  /** First line after the block. */
  end: number
}

interface KeyLine {
  line: number
  /** Full key path, with the enclosing table's. */
  path: string[]
  /** The key as written on the line. */
  key: string[]
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/

/** A dotted TOML key, or null when it isn't one this edit can read. */
function parseKey(source: string): string[] | null {
  const parts: string[] = []
  let rest = source.trim()
  while (rest) {
    let part: string
    if (rest.startsWith('"') || rest.startsWith("'")) {
      const quote = rest[0]!
      const close = rest.indexOf(quote, 1)
      if (close < 0) return null
      part = rest.slice(1, close)
      if (quote === '"' && part.includes("\\")) return null
      rest = rest.slice(close + 1).trim()
    } else {
      const match = /^[A-Za-z0-9_-]+/.exec(rest)
      if (!match) return null
      part = match[0]
      rest = rest.slice(part.length).trim()
    }
    parts.push(part)
    if (!rest) break
    if (!rest.startsWith(".")) return null
    rest = rest.slice(1).trim()
  }
  return parts.length > 0 ? parts : null
}

function formatKey(path: readonly string[]): string {
  return path.map((part) => (BARE_KEY.test(part) ? part : JSON.stringify(part))).join(".")
}

function startsWith(path: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((part, index) => path[index] === part)
}

/** Lines that open a multi-line string carry on past the line itself. */
function multilineState(line: string, open: string | null): string | null {
  let state = open
  for (let index = 0; index < line.length; index += 1) {
    if (state) {
      if (line.startsWith(state, index)) {
        index += 2
        state = null
      }
      continue
    }
    const char = line[index]
    if (char === "#") break
    if (line.startsWith('"""', index) || line.startsWith("'''", index)) {
      state = line.slice(index, index + 3)
      index += 2
    } else if (char === '"' || char === "'") {
      const close = line.indexOf(char, index + 1)
      if (close < 0) break
      index = close
    }
  }
  return state
}

function readStructure(lines: string[]): { blocks: Block[]; keys: KeyLine[] } {
  const blocks: Block[] = [
    { header: [], arrayOfTables: false, start: -1, end: lines.length },
  ]
  const keys: KeyLine[] = []
  let open: string | null = null
  lines.forEach((line, index) => {
    if (open) {
      open = multilineState(line, open)
      return
    }
    const header = /^\s*(\[\[?)\s*([^\]]+?)\s*\]\]?\s*(#.*)?$/.exec(line)
    const path = header ? parseKey(header[2]!) : null
    if (header && path) {
      blocks.at(-1)!.end = index
      blocks.push({
        header: path,
        arrayOfTables: header[1] === "[[",
        start: index,
        end: lines.length,
      })
      return
    }
    const assignment = /^\s*([^=#]+?)\s*=/.exec(line)
    const key = assignment ? parseKey(assignment[1]!) : null
    if (key) {
      const block = blocks.at(-1)!
      keys.push({ line: index, key, path: [...block.header, ...key] })
    }
    open = multilineState(line, null)
  })
  return { blocks, keys }
}

function sameOrigin(url: string, server: string): boolean {
  try {
    return new URL(url).origin === new URL(server).origin
  } catch {
    return false
  }
}

/**
 * Keep Codex's own config from giving the agent Worktable tools other than
 * the plugin's. OpenClaw passes its `worktable` server to Codex on each
 * thread, and Codex lays it over the config file's one field by field: an
 * entry here named `worktable` keeps any field OpenClaw's lacks, such as
 * `bearer_token_env_var`, which then sends another credential to this
 * Worktable. An entry under another name runs beside it. So a Worktable
 * server here goes, unless it carries this connection's own token. And
 * Worktable's app from the account Codex signs in with is turned off.
 */
export function keepCodexConfig(
  text: string,
  connection: OwnConnection
): CodexConfigChange {
  const lines = text.split("\n")
  let { blocks, keys } = readStructure(lines)

  // Which servers are Worktable's: by name, or by address.
  const servers = new Map<string, { url?: string; lines: Set<number> }>()
  const server = (name: string) => {
    let entry = servers.get(name)
    if (!entry) servers.set(name, (entry = { lines: new Set() }))
    return entry
  }
  for (const block of blocks) {
    if (block.header[0] !== "mcp_servers" || block.header.length < 2) continue
    const entry = server(block.header[1]!)
    for (let line = block.start; line < block.end; line += 1) entry.lines.add(line)
  }
  for (const key of keys) {
    if (key.path[0] !== "mcp_servers" || key.path.length < 2) continue
    const entry = server(key.path[1]!)
    entry.lines.add(key.line)
    const inline = key.path.length === 2 ? /\burl\s*=\s*"([^"]*)"/.exec(lines[key.line]!) : null
    if (inline) entry.url = inline[1]
    if (key.path.length === 3 && key.path[2] === "url") {
      entry.url = /=\s*"([^"]*)"/.exec(lines[key.line]!)?.[1]
    }
  }
  const removedServers: string[] = []
  const drop = new Set<number>()
  for (const [name, entry] of servers) {
    const worktable = name === "worktable" || (entry.url !== undefined && sameOrigin(entry.url, connection.server))
    const own = [...entry.lines].some((line) => lines[line]!.includes(connection.token))
    if (!worktable || own) continue
    removedServers.push(name)
    for (const line of entry.lines) drop.add(line)
  }
  let next = lines.filter((_, index) => !drop.has(index))
  if (drop.size > 0) ({ blocks, keys } = readStructure(next))

  let turnedOffApp = false
  for (const appId of WORKTABLE_CODEX_APP_IDS) {
    const app = ["apps", appId]
    const setting = keys.find(
      (key) => key.path.length === 3 && startsWith(key.path, app) && key.path[2] === "enabled"
    )
    if (setting) {
      const line = next[setting.line]!
      if (/=\s*false\s*(#.*)?$/.test(line)) continue
      next[setting.line] = line.replace(/=.*$/, "= false")
      turnedOffApp = true
      continue
    }
    const inline = keys.find((key) => key.path.length === 2 && startsWith(key.path, app))
    if (inline) {
      const line = next[inline.line]!
      next[inline.line] = /\benabled\s*=/.test(line)
        ? line.replace(/\benabled\s*=\s*\w+/, "enabled = false")
        : line.replace(/\{\s*/, (open) => (/\{\s*\}/.test(line) ? "{ enabled = false " : `${open}enabled = false, `))
      turnedOffApp = true
      continue
    }
    const table = blocks.find(
      (block) => !block.arrayOfTables && block.header.length === 2 && startsWith(block.header, app)
    )
    // A key under the app written in its parent's table: add beside it, as
    // a header of its own would define the app's table twice.
    const sibling = keys.find(
      (key) =>
        key.path.length > 2 &&
        startsWith(key.path, app) &&
        key.path.length - key.key.length < 2
    )
    if (table) {
      next.splice(table.start + 1, 0, "enabled = false")
    } else if (sibling) {
      const prefix = sibling.key.slice(0, sibling.key.length - (sibling.path.length - 2))
      next.splice(sibling.line + 1, 0, `${formatKey([...prefix, "enabled"])} = false`)
    } else {
      while (next.length > 0 && next.at(-1) === "") next.pop()
      next.push(...(next.length > 0 ? [""] : []), `[${formatKey(app)}]`, "enabled = false", "")
    }
    turnedOffApp = true
    ;({ blocks, keys } = readStructure(next))
  }
  return { text: next.join("\n"), removedServers, turnedOffApp }
}

export interface CodexHome {
  agentId: string
  /** The Codex home OpenClaw keeps for this agent. */
  dir: string
}

export interface CodexHomeChange extends Omit<CodexConfigChange, "text"> {
  agentId: string
}

/**
 * Apply {@link keepCodexConfig} to one agent's Codex home. A home Codex
 * hasn't made yet gets the setting only when `create` is set, so an agent
 * that will run on Codex starts without Worktable's app.
 */
export async function keepCodexHome(
  home: CodexHome,
  connection: OwnConnection,
  { create }: { create: boolean }
): Promise<CodexHomeChange | null> {
  const file = join(home.dir, "config.toml")
  let text = ""
  let mode = 0o600
  try {
    text = await readFile(file, "utf8")
    mode = (await stat(file)).mode & 0o777
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    if (!create && !(await exists(home.dir))) return null
  }
  const change = keepCodexConfig(text, connection)
  if (change.text === text) return null
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.worktable-${process.pid}`
  await writeFile(temporary, change.text, { mode })
  await rename(temporary, file)
  return {
    agentId: home.agentId,
    removedServers: change.removedServers,
    turnedOffApp: change.turnedOffApp,
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}
