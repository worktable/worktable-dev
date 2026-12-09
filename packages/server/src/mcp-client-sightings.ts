import { chmod, readFile, rename, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { CLIENT_INFO_META_KEY } from "@modelcontextprotocol/server"
import { platformForMcpClientName, type AgentPlatformId } from "@worktable/types"
import { ensureAppDir } from "./app-storage.ts"
import { logError } from "./debug-log.ts"
import type { TokenIdentity } from "./token-store.ts"

// Whether two names are surely two programs; the routing bridge asks it too.
export { isStrongClientMismatch } from "@worktable/types"

// ============================================================
// Which programs use each agent credential
// ============================================================
//
// A key Worktable issues to one agent can be copied into another program's
// config, and that program's work then shows under the first agent's name.
// This records, per credential, the MCP client that first used it and every
// distinct client since, from the name each client gives itself: in
// initialize, or in a 2026-07-28 request's _meta. Names are self-reported, so
// this is a hint for showing who did the work, never something to block on.
//
// Kept in app data, not the workspace: it describes credentials, which live
// there too. Recording never delays or fails a request: callers don't await
// it, a client seen within the stamp interval costs one map lookup, and a
// sighting that changes nothing writes nothing.

/** A last-seen time is rewritten at most this often per credential and client. */
const STAMP_INTERVAL_MS = 60 * 60 * 1000
/** Distinct clients kept per credential; later ones are not recorded. */
const MAX_CLIENTS_PER_CREDENTIAL = 8
/** Credentials kept; the one seen longest ago goes first. */
const MAX_CREDENTIALS = 512
const MAX_NAME_LENGTH = 128
const MAX_VERSION_LENGTH = 64

interface StoredSighting {
  name: string
  version: string | null
  firstSeenAt: string
  lastSeenAt: string
}

interface SightingsFile {
  type: "worktable.mcp-clients"
  version: 1
  /** Clients per credential, in the order first seen. */
  credentials: Record<string, StoredSighting[]>
}

export interface McpClientSighting extends StoredSighting {
  /** The platform the name points to; `other` when it is not one Worktable knows. */
  platform: AgentPlatformId
}

export interface CredentialMcpClients {
  /** The client that first used the credential. */
  first: McpClientSighting
  /** Every distinct client seen, the first one included, in the order seen. */
  clients: McpClientSighting[]
}

/** The credential a request's identity uses, or null when it is not one agent's. */
export function mcpClientCredentialKey(
  identity: Pick<TokenIdentity, "principal" | "team">
): string | null {
  // The local owner (loopback bridge, legacy owner token) and people's own
  // sign-ins are not credentials issued to one agent.
  if (identity.principal.type !== "agent") return null
  // On Teams the principal is the team agent; its credential is the key.
  return identity.team?.credentialKey ?? identity.principal.id
}

/** The name and version a client gave, cleaned; null when it gave no name. */
function clientInfo(value: unknown): { name: string; version: string | null } | null {
  if (!value || typeof value !== "object") return null
  const { name, version } = value as { name?: unknown; version?: unknown }
  const cleanName = clean(name, MAX_NAME_LENGTH)
  if (!cleanName) return null
  return { name: cleanName, version: clean(version, MAX_VERSION_LENGTH) }
}

function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max)
  return text || null
}

function clientKey(name: string): string {
  return name.toLowerCase()
}

/** When each credential and client was last stamped, by `credential\0client`. */
const stamped = new Map<string, number>()
/** The file as last read or written, by path. */
let cache: { path: string; file: SightingsFile } | null = null
let queue: Promise<unknown> = Promise.resolve()

function sightingsPath(): string {
  return join(ensureAppDir(), "mcp-clients.json")
}

function emptyFile(): SightingsFile {
  return { type: "worktable.mcp-clients", version: 1, credentials: {} }
}

async function loadFile(path: string): Promise<SightingsFile> {
  if (cache?.path === path) return cache.file
  let text: string | null = null
  try {
    text = await readFile(path, "utf8")
  } catch (error) {
    // A file that can't be read isn't empty: never write over it.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  let file = emptyFile()
  if (text !== null) {
    const parsed = parseFile(text)
    if (parsed) file = parsed
    else console.error("[mcp] MCP client sightings were malformed; starting over")
  }
  cache = { path, file }
  return file
}

function parseFile(text: string): SightingsFile | null {
  let parsed: Partial<SightingsFile> | null
  try {
    parsed = JSON.parse(text) as Partial<SightingsFile> | null
  } catch {
    return null
  }
  if (
    parsed?.type !== "worktable.mcp-clients" ||
    parsed.version !== 1 ||
    !parsed.credentials ||
    typeof parsed.credentials !== "object"
  ) {
    return null
  }
  // Keep only well-formed sightings, so one bad entry can't make every later
  // write for its credential fail.
  const credentials: Record<string, StoredSighting[]> = {}
  for (const [credential, clients] of Object.entries(parsed.credentials)) {
    if (!Array.isArray(clients)) continue
    const valid = clients.filter(isStoredSighting)
    if (valid.length > 0) credentials[credential] = valid
  }
  return { type: "worktable.mcp-clients", version: 1, credentials }
}

function isStoredSighting(value: unknown): value is StoredSighting {
  if (!value || typeof value !== "object") return false
  const { name, version, firstSeenAt, lastSeenAt } = value as Record<string, unknown>
  return (
    typeof name === "string" &&
    name.length > 0 &&
    (version === null || typeof version === "string") &&
    typeof firstSeenAt === "string" &&
    !Number.isNaN(Date.parse(firstSeenAt)) &&
    typeof lastSeenAt === "string" &&
    !Number.isNaN(Date.parse(lastSeenAt))
  )
}

async function saveFile(path: string, file: SightingsFile): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}`
  await writeFile(tmp, `${JSON.stringify(file, null, 2)}\n`, "utf8")
  await chmod(tmp, 0o600)
  await rename(tmp, path)
}

/**
 * Record the clients these MCP messages name for the request's credential:
 * `initialize`'s clientInfo, or a 2026-07-28 request's `_meta` clientInfo.
 * Never throws; resolves once any write has landed.
 */
export function noteMcpClients(
  identity: Pick<TokenIdentity, "principal" | "team">,
  messages: readonly unknown[]
): Promise<void> {
  const credential = mcpClientCredentialKey(identity)
  if (!credential) return Promise.resolve()
  const seen = new Map<string, { name: string; version: string | null }>()
  for (const message of messages) {
    const info = clientInfoOf(message)
    if (info) seen.set(clientKey(info.name), info)
  }
  const now = Date.now()
  const due = [...seen.values()].filter((info) => {
    const last = stamped.get(`${credential}\u0000${clientKey(info.name)}`)
    return !last || now - last >= STAMP_INTERVAL_MS
  })
  if (due.length === 0) return Promise.resolve()
  const run = queue.then(() => record(credential, due, now))
  queue = run
  return run
}

function clientInfoOf(message: unknown) {
  const { method, params } = (message ?? {}) as {
    method?: unknown
    params?: { clientInfo?: unknown; _meta?: Record<string, unknown> }
  }
  if (method === "initialize" && params?.clientInfo) return clientInfo(params.clientInfo)
  return clientInfo(params?._meta?.[CLIENT_INFO_META_KEY])
}

async function record(
  credential: string,
  infos: { name: string; version: string | null }[],
  now: number
): Promise<void> {
  try {
    const path = sightingsPath()
    const file = await loadFile(path)
    const at = new Date(now).toISOString()
    const clients = file.credentials[credential] ?? []
    let changed = false
    for (const info of infos) {
      const key = clientKey(info.name)
      const existing = clients.find((client) => clientKey(client.name) === key)
      if (existing) {
        // A new version is kept with the next stamp, so two installs on
        // different versions can't make every request write. After a
        // restart the file may already hold a recent stamp.
        if (!(now - Date.parse(existing.lastSeenAt) < STAMP_INTERVAL_MS)) {
          existing.version = info.version
          existing.lastSeenAt = at
          changed = true
        }
        remember(credential, key, Date.parse(existing.lastSeenAt))
      } else {
        // Full: the first clients stay, and the rest are not recorded, so a
        // client inventing names cannot make every request write.
        remember(credential, key, now)
        if (clients.length >= MAX_CLIENTS_PER_CREDENTIAL) continue
        clients.push({ name: info.name, version: info.version, firstSeenAt: at, lastSeenAt: at })
        changed = true
      }
    }
    if (!changed) return
    file.credentials[credential] = clients
    forgetOldestCredentials(file)
    await saveFile(path, file)
  } catch (error) {
    // Nothing unsaved counts as recorded: the next read goes back to the
    // file, and the next request from these clients tries again.
    cache = null
    for (const info of infos) stamped.delete(`${credential}\u0000${clientKey(info.name)}`)
    console.error("[mcp] could not record an MCP client:", logError(error))
  }
}

function remember(credential: string, key: string, at: number) {
  // Bounded like the file: a full map starts over, costing a lookup per client.
  if (stamped.size >= MAX_CREDENTIALS * MAX_CLIENTS_PER_CREDENTIAL) stamped.clear()
  stamped.set(`${credential}\u0000${key}`, at)
}

function forgetOldestCredentials(file: SightingsFile) {
  const entries = Object.entries(file.credentials)
  if (entries.length <= MAX_CREDENTIALS) return
  const lastSeen = (clients: StoredSighting[]) =>
    Math.max(...clients.map((client) => Date.parse(client.lastSeenAt)))
  entries.sort(([, a], [, b]) => lastSeen(a) - lastSeen(b))
  for (const [credential] of entries.slice(0, entries.length - MAX_CREDENTIALS)) {
    delete file.credentials[credential]
    // Its stamps go too, so the credential is recorded again when it returns.
    const prefix = `${credential}\u0000`
    for (const key of stamped.keys()) if (key.startsWith(prefix)) stamped.delete(key)
  }
}

/** The clients seen using a credential, or null before any has. */
export async function mcpClientsForCredential(
  credential: string
): Promise<CredentialMcpClients | null> {
  // After any write in flight, so a read follows the requests before it.
  await queue
  let stored: StoredSighting[] | undefined
  try {
    stored = (await loadFile(sightingsPath())).credentials[credential]
  } catch (error) {
    console.error("[mcp] could not read MCP client sightings:", logError(error))
    return null
  }
  if (!stored?.length) return null
  const clients = stored.map((client) => ({
    ...client,
    platform: platformForMcpClientName(client.name),
  }))
  return { first: clients[0]!, clients }
}

/** Forget the in-memory state, for tests that switch app directories. */
export function resetMcpClientSightingsForTests(): void {
  stamped.clear()
  cache = null
}

// ── In a backup ──────────────────────────────────────────────

/** Which app used each credential, for a rebuild to keep. */
export async function mcpClientsForBackup(): Promise<Record<string, unknown>> {
  return (await loadFile(sightingsPath())).credentials
}

/** A rebuild: the backup's record of each credential's app, over this one's. */
export async function restoreMcpClientsFromBackup(
  credentials: Record<string, unknown>
): Promise<void> {
  const path = sightingsPath()
  const run = async () => {
    const file = await loadFile(path)
    const merged: SightingsFile = {
      ...file,
      credentials: { ...file.credentials },
    }
    for (const [key, sightings] of Object.entries(credentials))
      if (Array.isArray(sightings) && sightings.every(isStoredSighting))
        merged.credentials[key] = sightings
    await saveFile(path, merged)
    cache = { path, file: merged }
  }
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  await next
}
