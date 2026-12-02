import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { parse as parseToml } from "smol-toml"
import { isWorktableEntry } from "./accounts.js"
import { worktableMcpEndpoint } from "./worktable-client.js"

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

/** A connection the plugin paired, as the agent's tools should use it. */
export interface OwnConnection {
  /** The Worktable address the channel account uses. */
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

/**
 * A Codex config the plugin can't read, or can't change in place without
 * also changing something else. Nothing is written; the message says what
 * to change by hand.
 */
export class CodexConfigError extends Error {}

type Table = Record<string, unknown>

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
  /** First line after the key's value, which may span several lines. */
  end: number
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

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date)
}

function parsesAlone(text: string): boolean {
  try {
    parseToml(text)
    return true
  } catch {
    return false
  }
}

/**
 * The first line after the value assigned on `start`. A multi-line string,
 * array or inline table carries on until the assignment parses on its own.
 */
function valueEnd(lines: string[], start: number): number {
  for (let end = start + 1; end <= lines.length; end += 1) {
    if (parsesAlone(lines.slice(start, end).join("\n"))) return end
  }
  return start + 1
}

function readStructure(lines: string[]): { blocks: Block[]; keys: KeyLine[] } {
  const blocks: Block[] = [
    { header: [], arrayOfTables: false, start: -1, end: lines.length },
  ]
  const keys: KeyLine[] = []
  for (let index = 0; index < lines.length; ) {
    const line = lines[index]!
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
      index += 1
      continue
    }
    const assignment = /^\s*([^=#]+?)\s*=/.exec(line)
    if (!assignment) {
      index += 1
      continue
    }
    const end = valueEnd(lines, index)
    const key = parseKey(assignment[1]!)
    if (key) keys.push({ line: index, end, key, path: [...blocks.at(-1)!.header, ...key] })
    index = end
  }
  return { blocks, keys }
}

function sameOrigin(url: string, server: string): boolean {
  try {
    return new URL(url).origin === new URL(server).origin
  } catch {
    return false
  }
}

function readConfig(text: string): Table {
  try {
    return parseToml(text) as Table
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0]! : String(error)
    throw new CodexConfigError(`it isn't valid TOML (${reason.replace(/^Invalid TOML document: /, "")})`)
  }
}

function sameEndpoint(url: string, server: string): boolean {
  const normal = (value: string) => new URL(value).href.replace(/\/+$/, "")
  try {
    return normal(url) === normal(worktableMcpEndpoint(server).href)
  } catch {
    return false
  }
}

/**
 * Whether a server is one of the connections exactly as the plugin gives it:
 * that Worktable's address with that account's own token and no other
 * credential Codex would send instead.
 */
function isOwnServer(entry: Table, connections: readonly OwnConnection[]): boolean {
  const headers = isTable(entry.http_headers) ? entry.http_headers : {}
  return (
    typeof entry.url === "string" &&
    entry.bearer_token === undefined &&
    entry.bearer_token_env_var === undefined &&
    entry.env_http_headers === undefined &&
    connections.some(
      (connection) =>
        sameEndpoint(entry.url as string, connection.server) &&
        headers.Authorization === `Bearer ${connection.token}`
    )
  )
}

/**
 * Servers in the config that could give the agent Worktable tools other than
 * its own: any pointing at one of its Worktables with a credential that isn't
 * that Worktable's own connection, and any with a name Worktable's entries
 * use (`worktable`, `worktable-…`), which Codex merges with OpenClaw's own
 * entry of that name.
 */
function worktableServers(config: Table, connections: readonly OwnConnection[]): string[] {
  const servers = config.mcp_servers
  if (!isTable(servers)) return []
  return Object.entries(servers)
    .filter(
      ([name, entry]) =>
        isWorktableEntry(name) ||
        (isTable(entry) &&
          typeof entry.url === "string" &&
          connections.some((connection) => sameOrigin(entry.url as string, connection.server)) &&
          !isOwnServer(entry, connections))
    )
    .map(([name]) => name)
}

function appSettings(config: Table, appId: string): unknown {
  return isTable(config.apps) ? config.apps[appId] : undefined
}

function appIsOff(config: Table, appId: string): boolean {
  const app = appSettings(config, appId)
  return isTable(app) && app.enabled === false
}

/** The parsed config as text that ignores key order. */
function canonical(config: unknown): string {
  return JSON.stringify(config, (_key, value: unknown) => {
    if (!isTable(value)) return value
    const settled = Object.entries(value)
      // An `[mcp_servers]` left with no servers is the same as none.
      .filter(([key, entry]) => !(key === "mcp_servers" && isTable(entry) && Object.keys(entry).length === 0))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return Object.fromEntries(settled)
  })
}

function dropServers(lines: string[], names: readonly string[]): string[] {
  const { blocks, keys } = readStructure(lines)
  const owned = (path: readonly string[]) =>
    path.length >= 2 && path[0] === "mcp_servers" && names.includes(path[1]!)
  const drop = new Set<number>()
  for (const block of blocks) {
    if (!owned(block.header)) continue
    for (let line = block.start; line < block.end; line += 1) drop.add(line)
  }
  for (const key of keys) {
    if (!owned(key.path)) continue
    for (let line = key.line; line < key.end; line += 1) drop.add(line)
  }
  return lines.filter((_, index) => !drop.has(index))
}

function replaceLines(lines: string[], start: number, end: number, text: string): string[] {
  return [...lines.slice(0, start), ...text.split("\n"), ...lines.slice(end)]
}

/** Set `enabled = false` on the app itself, keeping the rest as written. */
function turnOffApp(lines: string[], appId: string, wanted: unknown): string[] {
  const { blocks, keys } = readStructure(lines)
  const app = ["apps", appId]
  const setting = keys.find(
    (key) => key.path.length === 3 && startsWith(key.path, app) && key.path[2] === "enabled"
  )
  if (setting) {
    const line = lines[setting.line]!
    return replaceLines(lines, setting.line, setting.end, `${line.slice(0, line.indexOf("="))}= false`)
  }
  const inline = keys.find((key) => key.path.length === 2 && startsWith(key.path, app))
  if (inline) {
    const written = lines.slice(inline.line, inline.end).join("\n")
    const assign = written.indexOf("=") + 1
    const [name, value] = [written.slice(0, assign), written.slice(assign)]
    // The app's own `enabled`, not one under its tools: the edit whose
    // result parses to the app turned off.
    const candidates = [...value.matchAll(/\benabled(\s*)=(\s*)true\b/g)].map(
      (match) =>
        `${value.slice(0, match.index)}enabled${match[1]}=${match[2]}false${value.slice(match.index + match[0].length)}`
    )
    candidates.push(
      /^\s*\{\s*\}/.test(value)
        ? value.replace(/\{\s*\}/, "{ enabled = false }")
        : value.replace(/\{\s*/, "{ enabled = false, ")
    )
    for (const candidate of candidates) {
      const next = replaceLines(lines, inline.line, inline.end, `${name}${candidate}`)
      try {
        const parsed = parseToml(next.join("\n")) as Table
        if (canonical(appSettings(parsed, appId)) === canonical(wanted)) return next
      } catch {
        // Not this one.
      }
    }
    return lines
  }
  const table = blocks.find(
    (block) => !block.arrayOfTables && block.header.length === 2 && startsWith(block.header, app)
  )
  if (table) return replaceLines(lines, table.start + 1, table.start + 1, "enabled = false")
  // A key under the app written in its parent's table: add beside it, as
  // a header of its own would define the app's table twice.
  const sibling = keys.find(
    (key) =>
      key.path.length > 2 && startsWith(key.path, app) && key.path.length - key.key.length < 2
  )
  if (sibling) {
    const prefix = sibling.key.slice(0, sibling.key.length - (sibling.path.length - 2))
    return replaceLines(lines, sibling.end, sibling.end, `${formatKey([...prefix, "enabled"])} = false`)
  }
  const next = [...lines]
  while (next.length > 0 && next.at(-1) === "") next.pop()
  next.push(...(next.length > 0 ? [""] : []), `[${formatKey(app)}]`, "enabled = false", "")
  return next
}

/**
 * Keep Codex's own config from giving the agent Worktable tools other than
 * the plugin's. OpenClaw passes each Worktable's server to Codex on each
 * thread, so the config file needs none: an entry here named like one of
 * them is merged with OpenClaw's one field at a time and keeps any field
 * OpenClaw's lacks, such as `bearer_token_env_var`, which then sends another
 * credential to that Worktable; an entry under another name runs beside it.
 * So every server here that reaches one of the agent's Worktables as someone
 * else goes. And Worktable's app from the account Codex signs in with is
 * turned off.
 *
 * The edit keeps the file's comments and layout. Its result must parse to
 * the same config with only those changes, or it throws
 * {@link CodexConfigError} and nothing should be written.
 */
export function keepCodexConfig(
  text: string,
  connections: readonly OwnConnection[]
): CodexConfigChange {
  const config = readConfig(text)
  const removedServers = worktableServers(config, connections)
  const appsOn = WORKTABLE_CODEX_APP_IDS.filter((appId) => !appIsOff(config, appId))
  if (removedServers.length === 0 && appsOn.length === 0) {
    return { text, removedServers, turnedOffApp: false }
  }

  // What the file should parse to afterwards.
  const wanted = readConfig(text)
  const servers = wanted.mcp_servers as Table | undefined
  for (const name of removedServers) delete servers![name]
  if (wanted.apps === undefined) wanted.apps = {}
  for (const appId of appsOn) {
    const apps = wanted.apps
    const app = isTable(apps) ? (apps[appId] ?? (apps[appId] = {})) : undefined
    if (isTable(app)) app.enabled = false
  }

  let lines = text.split("\n")
  if (removedServers.length > 0) lines = dropServers(lines, removedServers)
  for (const appId of appsOn) lines = turnOffApp(lines, appId, appSettings(wanted, appId))
  const next = lines.join("\n")

  let result: Table | null = null
  try {
    result = parseToml(next) as Table
  } catch {
    result = null
  }
  if (!result || canonical(result) !== canonical(wanted)) {
    const changes = [
      ...removedServers.map((name) => `remove [${formatKey(["mcp_servers", name])}]`),
      ...appsOn.map((appId) => `set enabled = false under [${formatKey(["apps", appId])}]`),
    ]
    const list = changes.length > 1 ? `${changes.slice(0, -1).join(", ")} and ${changes.at(-1)}` : changes[0]
    throw new CodexConfigError(`by hand, ${list}`)
  }
  return { text: next, removedServers, turnedOffApp: appsOn.length > 0 }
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
  connections: readonly OwnConnection[],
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
  let change: CodexConfigChange
  try {
    change = keepCodexConfig(text, connections)
  } catch (error) {
    if (!(error instanceof CodexConfigError)) throw error
    throw new CodexConfigError(
      `couldn't update agent "${home.agentId}"'s Codex config ${file}: ${error.message}`
    )
  }
  if (change.text === text) return null
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temporary = `${file}.worktable-${process.pid}-${Math.random().toString(36).slice(2)}`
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
