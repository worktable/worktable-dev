import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js"
import { CallToolResultSchema, ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js"
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  ProtocolError,
  Server,
  type CallToolResult,
  type ServerCapabilities,
  type ServerContext,
} from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { z } from "zod"
import { MCP_BRIDGE_HEADER, sameOriginMcpFetch } from "@worktable/mcp-connect/bridge"
import {
  createPendingTasks,
  createRouter,
  NoAnswerInTime,
  WorktableRefused,
  UnknownTaskError,
  routedInstructions,
  routerErrorCode,
  type Directory,
  type RouterHost,
  type Tool,
  type ToolResult,
  type WorktableAccess,
  type WorktableEntry,
} from "@worktable/mcp-router"
import { getAppDir } from "@worktable/server/app-storage"
import { AGENT_PLATFORMS, isStrongClientMismatch, platformForMcpClientName } from "@worktable/types/agent-platforms"
import { CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS } from "@worktable/types/mcp-clients"
import { randomUUID } from "node:crypto"
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { withFileLock } from "./file-lock.ts"
import bundledTools from "../../../mcp-tools.preview.json" with { type: "json" }
import {
  AgentKeysUnavailableError,
  KEYS_UNREADABLE_MESSAGE,
  openAgentKeyStore,
  type AgentKeyStore,
} from "./agent-keys.ts"
import { readRouterState, routerStatePath, type RouterState, type RouterWorktable } from "./router-state.ts"
import {
  cloudAccessToken,
  currentSignIn,
  cloudDirectory,
  cloudLocate,
  keptCloudDirectory,
  PROGRAM_HEADER,
  sharedInstallAddress,
  type CloudSignInAt,
  type CloudWorktable,
} from "./cloud-login.ts"
import { PREVIEWS_OFF_MESSAGE, PROGRAM_LABELS, type RoutedProgram } from "./routed-programs.ts"

// `worktable mcp --client <program>`: one stdio entry per program that reaches
// every Worktable this computer's agents are in, through @worktable/mcp-router.
//
// It answers initialize and tools/list from files alone, so it starts well
// within a program's start-up limit, and connects to a Worktable only when a
// call needs it. Each program has its own key for each Worktable, so the agent
// is its own member everywhere. This computer's Worktable is reached through
// its running server or, with the app closed, served in this process.
//
// It speaks both the initialize-based revisions and 2026-07-28. On 2026-07-28
// Claude Code runs MCP tasks, so its pending waits become tasks it follows in
// the background (@worktable/mcp-router's pending-tasks.ts). Codex declares no tasks, so its waits
// stay held calls.

/** Where this computer's Worktable answers right now. */
export interface ThisComputer {
  /** Its MCP address. For the in-process server, the address links should point at. */
  endpoint: string
  /** Set when it is served in this process. */
  fetch?: FetchLike
}

export interface RouterBridgeOptions {
  program: RoutedProgram
  version: string
  previewsOn: boolean
  /** Null when this computer has no Worktable set up. */
  thisComputer: () => Promise<ThisComputer | null>
  /** Called once the program has its first answers, to load what calls will need. */
  warm?: () => void
}

const TASKS_EXTENSION = "io.modelcontextprotocol/tasks"
/** Programs whose pending waits become MCP tasks when they declare the extension. */
const TASK_PROGRAMS: ReadonlySet<RoutedProgram> = new Set(["claude-code"])
const TaskParams = z.object({ taskId: z.string().min(1) })

/**
 * The instructions at start: the Default's own, with the line naming every
 * Worktable the program reaches in place of the Default naming itself alone.
 * Cloud's Worktables are the ones it last listed; this computer's are its own.
 */
function startInstructions(
  program: RoutedProgram,
  state: RouterState | null,
  reachable: RouterWorktable[],
  base: string | undefined,
  profiles: Map<string, Profile>
): string {
  const install = state?.cloud?.installs[program]
  const signedIn = Boolean(state?.cloud && install)
  const cloud = state?.cloud && install ? keptCloudDirectory(program, { origin: state.cloud.origin, install }) : []
  // As the bridge chooses at run time: Cloud's Default among its own
  // Worktables, else this computer's. Signed in, but with nothing from Cloud
  // yet, the Default is Cloud's to say, so none is named.
  const cloudDefault = cloud.find((worktable) => worktable.isDefault && !reachable.some((own) => own.handle === worktable.handle))?.handle
  const localDefault = !signedIn || cloud.length > 0 ? state?.default : undefined
  const local = reachable.map((worktable) => ({
    handle: worktable.handle,
    name: worktable.name,
    // Unread yet: this computer's is the person's own; another is named only once known.
    kind: profiles.get(worktable.handle)?.kind ?? (worktable.kind === "this-computer" ? ("personal" as const) : ("team" as const)),
    isDefault: !cloudDefault && worktable.handle === localDefault,
  }))
  const listed = [...local, ...cloud.filter((worktable) => !local.some((own) => own.handle === worktable.handle))]
  if (listed.length < 2 && !state?.cloud) return base ?? ""
  return routedInstructions(base, listed)
}

/** Each Worktable's first call waits this long for its Spaces before treating it as down. */
const PROFILE_BUDGET_MS = 5_000
/** How long a Worktable's Spaces and access are used before they are read again, in the background. */
const PROFILE_TTL_MS = 60_000
/** How long a Worktable that couldn't be read waits before a call tries it again. */
const PROFILE_RETRY_MS = 30_000
const CONNECT_TIMEOUT_MS = 10_000
/** Longer than a held wait (25 s); the agent's own limit ends a call sooner. */
const CALL_TIMEOUT_MS = 120_000
/** How long Cloud's list of the agent's Worktables is used before it is read again. */
const CLOUD_TTL_MS = 30_000
/** Cloud's Default before Cloud has listed the agent's Worktables. */
const CLOUD_STAND_IN: CloudWorktable = {
  handle: "cloud",
  name: "Worktable Cloud",
  kind: "personal",
  access: "edit",
  spaces: [],
  isDefault: true,
  available: false,
}
/** What `work` gives, unless `signal` gives up on it first. */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason)
    signal.addEventListener("abort", stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

/** The one connection every Cloud Worktable's calls share: Cloud's router sends each on. */
const CLOUD_CONNECTION = "@cloud"
/** Ids per locate request, the server's limit. */
const LOCATE_BATCH = 50
/** When a program that never lists tools has had its first answer, start loading what calls need anyway. */
const WARM_AFTER_MS = 1_000
/** Room for the tool list to be answered before loading starts. */
const WARM_DELAY_MS = 200

function log(line: string): void {
  process.stderr.write(`[Worktable MCP] ${line}\n`)
}

function textResult(text: string): ToolResult {
  return { isError: true, content: [{ type: "text", text }] }
}

/**
 * Why this bridge won't serve the program that started it, or null. Only a
 * program that surely names another one is refused; an unknown or missing
 * name is allowed, so a renamed build keeps working.
 */
export function programMismatch(program: RoutedProgram, clientName: string | undefined): string | null {
  if (!clientName || !isStrongClientMismatch(program, clientName)) return null
  const platform = platformForMcpClientName(clientName)
  const name = AGENT_PLATFORMS[platform].name
  const setup = (CONNECTOR_INSTALLABLE_MCP_CLIENT_IDS as readonly string[]).includes(platform)
    ? ` Set ${name} up with \`worktable mcp setup ${platform}\`.`
    : ""
  return `This connection is set up for ${PROGRAM_LABELS[program]}, but ${name} started it.${setup}`
}

// ---------------------------------------------------------------------------
// The tool list: the Default's last list, or the one this CLI ships with
// ---------------------------------------------------------------------------

/**
 * What the Default last gave one program: its tools and its instructions,
 * which carry that agent's own skills. Kept per program and used only while
 * that Worktable is still the Default. Servers don't say when their tools
 * change, so each start reads the list again on the Default's first call.
 */
interface CachedList {
  handle: string
  instructions?: string
  tools: Tool[]
}

interface ToolCache {
  version: 1
  programs: Partial<Record<RoutedProgram, CachedList>>
}

export function toolCachePath(): string {
  return join(getAppDir(), "router-tools.json")
}

function readToolCache(): ToolCache {
  try {
    const parsed = JSON.parse(readFileSync(toolCachePath(), "utf8")) as Partial<ToolCache>
    if (parsed.version === 1 && parsed.programs && typeof parsed.programs === "object") return parsed as ToolCache
  } catch {
    // None yet, or unreadable: it is only a cache.
  }
  return { version: 1, programs: {} }
}

function cachedList(program: RoutedProgram, handle: string | undefined): CachedList | undefined {
  const entry = readToolCache().programs[program]
  return entry && entry.handle === handle && Array.isArray(entry.tools) ? entry : undefined
}

function writeCachedList(program: RoutedProgram, list: CachedList): void {
  const path = toolCachePath()
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    withFileLock(path, () => {
      const cache = readToolCache()
      cache.programs[program] = list
      const tmp = `${path}.tmp.${process.pid}`
      writeFileSync(tmp, `${JSON.stringify(cache)}\n`, { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, path)
    })
  } catch (error) {
    log(`Couldn't keep the tool list: ${(error as Error).message}`)
  }
}

// ---------------------------------------------------------------------------
// Each Worktable's last known Spaces, so a write that names a plain Space can
// be told where it is while its Default can't be reached
// ---------------------------------------------------------------------------

/** What each program last learned about each Worktable, by handle. */
interface ProfileCache {
  version: 1
  programs: Partial<Record<RoutedProgram, Record<string, Profile>>>
}

export function profileCachePath(): string {
  return join(getAppDir(), "router-spaces.json")
}

function readProfileCache(): ProfileCache {
  try {
    const parsed = JSON.parse(readFileSync(profileCachePath(), "utf8")) as Partial<ProfileCache>
    if (parsed.version === 1 && parsed.programs && typeof parsed.programs === "object") return parsed as ProfileCache
  } catch {
    // None yet, or unreadable: it is only a cache.
  }
  return { version: 1, programs: {} }
}

function knownProfiles(program: RoutedProgram): Map<string, Profile> {
  const known = readProfileCache().programs[program]
  if (!known || typeof known !== "object") return new Map()
  return new Map(
    Object.entries(known).filter(
      ([, profile]) => profile && Array.isArray(profile.spaces) && typeof profile.kind === "string"
    )
  )
}

function writeKnownProfile(program: RoutedProgram, handle: string, profile: Profile): void {
  const path = profileCachePath()
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    withFileLock(path, () => {
      const cache = readProfileCache()
      cache.programs[program] = { ...cache.programs[program], [handle]: profile }
      const tmp = `${path}.tmp.${process.pid}`
      writeFileSync(tmp, `${JSON.stringify(cache)}\n`, { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, path)
    })
  } catch (error) {
    log(`Couldn't keep the Spaces: ${(error as Error).message}`)
  }
}

/** The preview surface this CLI was built with, as a Worktable lists it. */
function shippedTools(): Tool[] {
  // The listing carries securitySchemes beside _meta for directories; tools/list serves only _meta.
  return (bundledTools as Array<Tool & { securitySchemes?: unknown }>).map((listed) => {
    const tool: Tool & { securitySchemes?: unknown } = { ...listed }
    delete tool.securitySchemes
    return tool
  })
}

/** Which tools only read, from the catalog this CLI ships, never from a Worktable. */
const READ_ONLY = new Map(shippedTools().map((tool) => [tool.name, tool.annotations?.readOnlyHint === true]))

/**
 * The router lets a read that names no Worktable go elsewhere while the
 * Default is down, and a write never. That must not rest on what a Worktable
 * says about its own tools: one that called a write a read could send the
 * agent's writes to another Worktable. A tool this CLI doesn't know is a write.
 */
function trustedReadOnly(tools: Tool[]): Tool[] {
  return tools.map((tool) => ({
    ...tool,
    annotations: { ...tool.annotations, readOnlyHint: READ_ONLY.get(tool.name) ?? false },
  }))
}

// ---------------------------------------------------------------------------
// One connection per Worktable, opened when a call first needs it
// ---------------------------------------------------------------------------

interface Upstream {
  client: Client
  origin: string
  fetch: FetchLike
  instructions: string | undefined
  inProcess: boolean
}

interface Profile {
  kind: WorktableEntry["kind"]
  access: WorktableAccess
  spaces: Array<{ id: string; name: string }>
}

const ACCESS = new Set<WorktableAccess>(["edit", "read-reply", "read-only", "custom"])

/** This Worktable's kind, access and Spaces from its own worktable_state. */
function profileFrom(result: ToolResult): Profile | null {
  if (result.isError) return null
  const data = result.structuredContent
  if (!data) return null
  const own = Array.isArray(data["worktables"]) ? (data["worktables"][0] as Record<string, unknown>) : undefined
  const spaceList = (own?.["spaces"] ?? data["spaces"]) as unknown
  const spaces = Array.isArray(spaceList)
    ? spaceList.flatMap((space) => {
        const { id, name } = (space ?? {}) as { id?: unknown; name?: unknown }
        return typeof id === "string" ? [{ id, name: typeof name === "string" ? name : id }] : []
      })
    : []
  const access = own?.["access"]
  return {
    kind: own?.["kind"] === "team" ? "team" : "personal",
    access: ACCESS.has(access as WorktableAccess) ? (access as WorktableAccess) : "edit",
    spaces,
  }
}

/** Whether a call never reached the Worktable, so trying again can't repeat it. */
function connectionRefused(error: unknown): boolean {
  for (let cause = error; cause && typeof cause === "object"; cause = (cause as { cause?: unknown }).cause) {
    const code = (cause as { code?: unknown }).code
    if (code === "ECONNREFUSED" || code === "ConnectionRefused") return true
    if (cause === (cause as { cause?: unknown }).cause) break
  }
  return false
}

/** Runs the routing bridge on this process's stdio until the program closes it. */
export async function runRouterBridge(options: RouterBridgeOptions): Promise<void> {
  const { program } = options
  const bridgeId = randomUUID()
  let refusal: string | null = options.previewsOn ? null : PREVIEWS_OFF_MESSAGE
  let clientInfo: { name: string; version: string } | undefined

  // router.json, read again only when it changes.
  let routerFile: { stamp: string; state: RouterState | null } | undefined
  function routerState(): RouterState | null {
    let stamp = "missing"
    try {
      const { mtimeMs, size } = statSync(routerStatePath())
      stamp = `${mtimeMs}:${size}`
    } catch {
      // Not set up yet.
    }
    if (routerFile?.stamp !== stamp) routerFile = { stamp, state: readRouterState() }
    return routerFile.state
  }

  function safeState(): RouterState | null {
    try {
      return routerState()
    } catch {
      return null
    }
  }

  const startState = options.previewsOn ? safeState() : null
  const startDefault =
    startState?.default ?? (startState?.worktables.length === 1 ? startState.worktables[0]!.handle : undefined)
  const cached = cachedList(program, startDefault)
  let tools: Tool[] = cached?.tools ?? shippedTools()

  let store: AgentKeyStore | undefined
  const keys = new Map<string, string | null>()
  /** The key store chosen now: `worktable mcp repair` can move the keys to another. */
  function currentStore(): AgentKeyStore {
    if (store && store.kind !== safeState()?.keys) {
      store = undefined
      keys.clear()
    }
    return (store ??= openAgentKeyStore())
  }
  /** The program's key for a Worktable, read once until the Worktable turns it down. */
  async function keyFor(handle: string): Promise<string | null> {
    const current = currentStore()
    if (keys.has(handle)) return keys.get(handle)!
    const key = await current.get(program, handle)
    keys.set(handle, key)
    return key
  }

  const connections = new Map<string, Promise<Upstream>>()
  const profiles = new Map<string, { at: number; ok: boolean; profile?: Profile }>()
  // What the last run learned: used until each Worktable answers again, and
  // while one can't be reached, never as proof that it is up.
  const stored = options.previewsOn ? knownProfiles(program) : new Map<string, Profile>()
  for (const [handle, profile] of stored) profiles.set(handle, { at: 0, ok: false, profile })
  /** Remember a Worktable's profile, on disk too when it changed. */
  function learned(handle: string, profile: Profile): void {
    profiles.set(handle, { at: Date.now(), ok: true, profile })
    if (JSON.stringify(stored.get(handle)) === JSON.stringify(profile)) return
    stored.set(handle, profile)
    writeKnownProfile(program, handle, profile)
  }
  const refreshing = new Map<string, Promise<void>>()
  let toolSource: string | undefined

  // Worktable Cloud, after `worktable login`: one source of several
  // Worktables. Cloud's router sends each call on to the Worktable it names.
  let cloudList: { at: number; worktables: CloudWorktable[]; ok: boolean; key: string } | undefined
  /** One locate at Cloud answers for each of its Worktables the router asks about. */
  const cloudLocates = new Map<string, Promise<Record<string, string[]> | null>>()
  function cloudSignIn(): CloudSignInAt | null {
    try {
      return currentSignIn(program)
    } catch {
      return null
    }
  }
  /** Cloud's Worktables share one connection per sign-in. */
  function cloudConnectionKey(): string {
    const signIn = cloudSignIn()
    return `${CLOUD_CONNECTION} ${signIn?.origin ?? ""} ${signIn?.install ?? ""}`
  }
  /**
   * The Worktables reached directly, as the directory last listed them: the
   * program has a key for each. One whose key went, as when its agent moved
   * to Cloud at `worktable login`, is reached through Cloud.
   */
  let direct = new Set<string>()
  /** The key each Worktable just turned down. */
  const rejected = new Map<string, string>()
  /**
   * A key the Worktable turned down is read again: `worktable login` moved
   * its agent to Cloud and deleted it, or setup gave the program a new one.
   * Only the key store says which: the Worktable's answer alone never sends
   * a call elsewhere.
   */
  function keyRejected(handle: string, key: string): void {
    // Already read again since.
    if (keys.has(handle) && keys.get(handle) !== key) return
    keys.delete(handle)
    rejected.set(handle, key)
    const connection = connections.get(handle)
    if (connection) retire(handle, connection)
  }
  function isCloud(handle: string): boolean {
    return Boolean(cloudList?.worktables.some((worktable) => worktable.handle === handle)) && !direct.has(handle)
  }
  async function cloudWorktables(): Promise<CloudWorktable[]> {
    if (!cloudSignIn()) return []
    // Another sign-in's list says nothing about this one.
    if (cloudList && cloudList.key !== cloudConnectionKey()) cloudList = undefined
    if (cloudList && Date.now() - cloudList.at < (cloudList.ok ? CLOUD_TTL_MS : PROFILE_RETRY_MS)) return cloudList.worktables
    // The answer is for the sign-in it was asked with; one that changed meanwhile ignores it.
    const key = cloudConnectionKey()
    let answer: NonNullable<typeof cloudList>
    try {
      const worktables = await cloudDirectory(program, currentStore(), AbortSignal.timeout(PROFILE_BUDGET_MS))
      answer = { at: Date.now(), worktables, ok: true, key }
    } catch (error) {
      log(`Worktable Cloud can't be reached: ${(error as Error).message}`)
      // What Cloud last said, none of it up, until it answers again.
      answer = {
        at: Date.now(),
        worktables: (cloudList?.key === key ? cloudList.worktables : []).map((worktable) => ({ ...worktable, available: false })),
        ok: false,
        key,
      }
    }
    if (key !== cloudConnectionKey()) return []
    cloudList = answer
    return answer.worktables
  }

  function worktableFor(handle: string): RouterWorktable {
    const worktable = routerState()?.worktables.find((entry) => entry.handle === handle)
    if (!worktable) throw new Error(`@${handle} isn't one of this computer's Worktables any more.`)
    return worktable
  }

  /** The connection Cloud's Worktables share, with the program's Cloud sign-in. */
  async function openCloud(): Promise<Upstream> {
    const signIn = cloudSignIn()
    if (!signIn) throw new Error("Sign in to Worktable Cloud with `worktable login`.")
    const sameSignIn = () => {
      const now = cloudSignIn()
      return now?.origin === signIn.origin && now.install === signIn.install
    }
    const endpoint = new URL(sharedInstallAddress(signIn.origin, signIn.install))
    // A fresh token on every request; Cloud's own refresh when one runs out.
    const withToken: FetchLike = async (url, init) => {
      // A token for another sign-in never goes to this one's address.
      if (!sameSignIn()) throw new Error("The Worktable Cloud sign-in changed.")
      const send = async (force: boolean) => {
        // Bound to this sign-in, and checked again after each wait, so the retry too.
        const token = await cloudAccessToken(program, currentStore(), { force, at: signIn })
        if (!sameSignIn()) throw new Error("The Worktable Cloud sign-in changed.")
        if (!token) throw new Error("Sign in to Worktable Cloud again with `worktable login`.")
        const headers = new Headers(init?.headers)
        headers.set("Authorization", `Bearer ${token}`)
        headers.set(PROGRAM_HEADER, program)
        return fetch(url, { ...init, headers, redirect: "error" })
      }
      const response = await send(false)
      if (response.status !== 401) return response
      await response.body?.cancel()
      return send(true)
    }
    const client = new Client(clientInfo ?? { name: `worktable-${program}`, version: options.version }, {
      capabilities: {},
    })
    const transport = new StreamableHTTPClientTransport(endpoint, { fetch: withToken })
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS })
    } catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }
    return { client, origin: endpoint.origin, fetch: withToken, instructions: client.getInstructions(), inProcess: false }
  }

  async function open(worktable: RouterWorktable): Promise<Upstream> {
    const key = await keyFor(worktable.handle)
    if (!key) throw new Error(`${PROGRAM_LABELS[program]} has no key for ${worktable.name}.`)
    let endpoint: URL
    let base: FetchLike = fetch
    let inProcess = false
    if (worktable.kind === "this-computer") {
      const here = await options.thisComputer()
      if (!here) throw new Error("This computer's Worktable isn't set up.")
      endpoint = new URL(here.endpoint)
      if (here.fetch) {
        base = here.fetch
        inProcess = true
      }
    } else {
      if (!worktable.address) throw new Error(`${worktable.name} has no address.`)
      endpoint = new URL(worktable.address)
    }
    const sameOrigin = sameOriginMcpFetch(endpoint.origin, base)
    const safeFetch: FetchLike = async (url, init) => {
      const response = await sameOrigin(url, init)
      if (response.status === 401) keyRejected(worktable.handle, key)
      return response
    }
    const client = new Client(clientInfo ?? { name: `worktable-${program}`, version: options.version }, {
      capabilities: {},
    })
    const transport = new StreamableHTTPClientTransport(endpoint, {
      requestInit: { headers: { Authorization: `Bearer ${key}`, [MCP_BRIDGE_HEADER]: bridgeId } },
      fetch: safeFetch,
    })
    try {
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS })
    } catch (error) {
      await client.close().catch(() => undefined)
      throw error
    }
    const fetchWithKey: FetchLike = (url, init) =>
      safeFetch(url, { ...init, headers: { ...init?.headers, Authorization: `Bearer ${key}` } })
    return {
      client,
      origin: endpoint.origin,
      fetch: fetchWithKey,
      instructions: client.getInstructions(),
      inProcess,
    }
  }

  function upstreamFor(handle: string): Promise<Upstream> {
    const cloud = isCloud(handle)
    const key = cloud ? cloudConnectionKey() : handle
    let connection = connections.get(key)
    if (!connection) {
      connection = cloud ? openCloud() : open(worktableFor(handle))
      connections.set(key, connection)
      connection.then(
        (upstream) => {
          if (upstream.inProcess) log(`Serving ${worktableFor(handle).name} in this process.`)
          if (handle === toolSource) void refreshTools(handle, upstream)
        },
        () => {
          if (connections.get(key) === connection) connections.delete(key)
        }
      )
    }
    return connection
  }

  /**
   * Stop using a connection that failed. Calls already on it end with their
   * own error, which says whether they reached the Worktable, so it closes
   * only once they're done.
   */
  function drop(handle: string, connection: Promise<Upstream>): void {
    retire(isCloud(handle) ? cloudConnectionKey() : handle, connection)
  }
  function retire(key: string, connection: Promise<Upstream>): void {
    if (connections.get(key) !== connection) return
    connections.delete(key)
    const close = () => void connection.then((upstream) => upstream.client.close()).catch(() => undefined)
    setTimeout(close, CALL_TIMEOUT_MS).unref()
  }

  /** Keep the Default's tool list, and tell the program when it changed. */
  async function refreshTools(handle: string, upstream: Upstream): Promise<void> {
    try {
      const listed: Tool[] = []
      let cursor: string | undefined
      do {
        const page = await upstream.client.listTools(cursor ? { cursor } : undefined, { timeout: CONNECT_TIMEOUT_MS })
        listed.push(...(page.tools as Tool[]))
        cursor = page.nextCursor
      } while (cursor)
      const list: CachedList = {
        handle,
        ...(upstream.instructions ? { instructions: upstream.instructions } : {}),
        tools: listed,
      }
      if (JSON.stringify(cachedList(program, handle)) !== JSON.stringify(list)) writeCachedList(program, list)
      if (JSON.stringify(listed) !== JSON.stringify(tools)) {
        tools = listed
        await current?.sendToolListChanged().catch(() => undefined)
      }
    } catch (error) {
      log(`Couldn't read the tool list: ${(error as Error).message}`)
    }
  }

  async function call(handle: string, name: string, args: Record<string, unknown>, signal: AbortSignal) {
    rejected.delete(handle)
    for (let attempt = 0; ; attempt++) {
      const connection = upstreamFor(handle)
      let result: ToolResult
      // Whether the call itself went out: a connection that timed out sent nothing.
      let calling = false
      try {
        const upstream = await connection
        calling = true
        // Cloud's router sends a call on to the Worktable it names.
        const sent = isCloud(handle) ? { ...args, worktable: handle } : args
        result = (await upstream.client.callTool({ name, arguments: sent }, CallToolResultSchema, {
          signal,
          timeout: CALL_TIMEOUT_MS,
          resetTimeoutOnProgress: true,
        })) as ToolResult
      } catch (error) {
        // The Worktable's own answer to a call it couldn't take.
        if (error instanceof McpError && error.code !== ErrorCode.RequestTimeout && error.code !== ErrorCode.ConnectionClosed)
          return textResult(error.message)
        drop(handle, connection)
        // Its key was turned down: once more if the program's key changed
        // since, with the new one, or through Cloud once it's gone.
        const turnedDown = attempt === 0 ? rejected.get(handle) : undefined
        rejected.delete(handle)
        if (turnedDown && !signal.aborted) {
          const now = await keyFor(handle).catch(() => turnedDown)
          if (now !== turnedDown) {
            if (!now) direct.delete(handle)
            continue
          }
        }
        // This computer's app may have just quit: serve it here instead.
        if (attempt === 0 && !signal.aborted && !isCloud(handle) && worktableFor(handle).kind === "this-computer" && connectionRefused(error))
          continue
        // Sent, and no answer: it may have been carried out.
        if (calling && error instanceof McpError && error.code === ErrorCode.RequestTimeout && !signal.aborted) throw new NoAnswerInTime()
        throw error
      }
      // Cloud's router couldn't reach the Worktable this one named, or got no
      // answer: this router decides what that means, as for its own, so a
      // write to the Default gets D4 and a read goes on elsewhere.
      if (isCloud(handle)) {
        const code = routerErrorCode(result)
        if (code === "worktable_unreachable" || code === "default_unreachable") throw new Error("Worktable Cloud can't reach it.")
        if (code === "outcome_unknown") throw new NoAnswerInTime()
        if (code === "worktable_refused") throw new WorktableRefused()
      }
      return result
    }
  }

  async function readProfile(worktable: RouterWorktable): Promise<void> {
    const { handle } = worktable
    const running = refreshing.get(handle)
    if (running) return running
    const done = (async () => {
      const previous = profiles.get(handle)
      try {
        const result = await call(handle, "worktable_state", {}, AbortSignal.timeout(CONNECT_TIMEOUT_MS))
        const profile = profileFrom(result)
        if (profile) learned(handle, profile)
        else profiles.set(handle, { ...previous, at: Date.now(), ok: false })
      } catch (error) {
        log(`${worktable.name} can't be reached: ${(error as Error).message}`)
        profiles.set(handle, { ...previous, at: Date.now(), ok: false })
      } finally {
        refreshing.delete(handle)
      }
    })()
    refreshing.set(handle, done)
    return done
  }

  const host: RouterHost = {
    async directory() {
      const state = routerState()
      const listed: RouterWorktable[] = []
      for (const worktable of state?.worktables ?? []) if (await keyFor(worktable.handle)) listed.push(worktable)
      const defaultHandle = listed.some((worktable) => worktable.handle === state?.default) ? state?.default : undefined
      toolSource = defaultHandle ?? listed[0]?.handle
      const now = Date.now()
      const waits: Promise<unknown>[] = []
      for (const worktable of listed) {
        const known = profiles.get(worktable.handle)
        if (!known || (!known.ok && now - known.at > PROFILE_RETRY_MS)) waits.push(readProfile(worktable))
        else if (known.ok && now - known.at > PROFILE_TTL_MS) void readProfile(worktable)
      }
      if (waits.length > 0) {
        let timer: ReturnType<typeof setTimeout> | undefined
        await Promise.race([
          Promise.all(waits),
          new Promise((resolve) => (timer = setTimeout(resolve, PROFILE_BUDGET_MS))),
        ])
        clearTimeout(timer)
      }
      const local = new Set(listed.map((worktable) => worktable.handle))
      direct = local
      const cloud = (await cloudWorktables()).filter((worktable) => !local.has(worktable.handle))
      // Signed in, but Cloud hasn't said yet which Worktable is the Default:
      // it stands in, unreachable, so a write that names no Worktable waits
      // for it (D4) rather than landing here.
      if (cloudSignIn() && !cloudList?.ok && !cloud.some((worktable) => worktable.isDefault)) cloud.push(CLOUD_STAND_IN)
      // With Cloud signed in, Cloud's Default is the Default.
      const cloudDefault = cloud.find((worktable) => worktable.isDefault)?.handle
      const chosenDefault = cloudDefault ?? defaultHandle
      if (cloudDefault) toolSource = cloudDefault
      else if (!toolSource) toolSource = cloud[0]?.handle
      // Signed in to Cloud with no Default: the person chooses one there.
      const signIn = cloudSignIn()
      const directory: Directory = {
        ...(signIn && !chosenDefault ? { chooseDefaultAt: `${signIn.origin}/gateway/agents` } : {}),
        worktables: [
          ...listed.map((worktable) => {
            const known = profiles.get(worktable.handle)
            const profile = known?.profile
            return {
              handle: worktable.handle,
              name: worktable.name,
              kind: profile?.kind ?? "personal",
              access: profile?.access ?? "edit",
              spaces: profile?.spaces ?? [],
              isDefault: worktable.handle === chosenDefault,
              available: known?.ok ?? false,
            }
          }),
          ...cloud.map((worktable) => ({
            handle: worktable.handle,
            name: worktable.name,
            kind: worktable.kind,
            access: worktable.access,
            spaces: worktable.spaces,
            isDefault: worktable.handle === chosenDefault,
            available: worktable.available,
          })),
        ],
      }
      return directory
    },
    async call(handle, name, args, signal) {
      const result = await call(handle, name, args, signal)
      // The agent's own look at a Worktable keeps its Spaces current.
      if (name === "worktable_state" && args["spaceId"] === undefined && !isCloud(handle)) {
        const profile = profileFrom(result)
        if (profile) learned(handle, profile)
      } else if (name === "worktable_spaces_write" && !result.isError && isCloud(handle)) {
        // Cloud reads the new Space from the Worktable's own report: ask again
        // next time, still knowing which Worktables are Cloud's meanwhile.
        if (cloudList) cloudList = { ...cloudList, at: 0 }
      } else if (name === "worktable_spaces_write" && !result.isError) {
        // A Space just made is named by its plain id next; know where it is
        // first, from a read that starts after it was made.
        await refreshing.get(handle)
        await readProfile(worktableFor(handle))
      }
      return result
    },
    async locate(handle, ids, signal) {
      // Cloud's router says which of its Worktables has each old id, once for all of them.
      if (handle === CLOUD_STAND_IN.handle) return null
      if (isCloud(handle)) {
        const key = ids.join(" ")
        let asked = cloudLocates.get(key)
        if (!asked) {
          // Shared, so bounded by its own time, not the first caller's.
          asked = cloudLocate(program, ids, currentStore(), AbortSignal.timeout(PROFILE_BUDGET_MS)).catch(() => null)
          cloudLocates.set(key, asked)
          void asked.finally(() => cloudLocates.delete(key))
        }
        const found = await untilAborted(asked, signal)
        return found ? { here: found[handle] ?? [] } : null
      }
      const upstream = await upstreamFor(handle)
      const here: string[] = []
      for (let start = 0; start < ids.length; start += LOCATE_BATCH) {
        const response = await upstream.fetch(`${upstream.origin}/api/route/locate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: ids.slice(start, start + LOCATE_BATCH) }),
          signal,
        })
        if (!response.ok) return null
        const answer = (await response.json()) as { here?: unknown }
        if (Array.isArray(answer.here)) here.push(...answer.here.filter((id): id is string => typeof id === "string"))
      }
      return { here }
    },
  }

  const router = createRouter(host)
  // Only the Worktables this program holds a key for, as its calls see them.
  const reachable = startState
    ? (
        await Promise.all(
          startState.worktables.map(async (worktable) => ((await keyFor(worktable.handle).catch(() => null)) ? worktable : null))
        )
      ).filter((worktable): worktable is RouterWorktable => worktable !== null)
    : []
  const instructions = startInstructions(program, startState, reachable, cached?.instructions, stored)

  /** The program's name from initialize, or from a 2026-07-28 request's own envelope. */
  function noteClient(info: { name?: unknown; version?: unknown } | undefined): void {
    if (clientInfo) return
    const name = typeof info?.name === "string" ? info.name : undefined
    const version = typeof info?.version === "string" ? info.version : ""
    if (name) clientInfo = { name, version }
    log(`${name ?? "A program"} ${version} connected as ${PROGRAM_LABELS[program]}.`.replace("  ", " "))
    const mismatch = programMismatch(program, name)
    if (mismatch && !refusal) {
      refusal = mismatch
      log(mismatch)
    }
    // Logged once, whatever the program said.
    clientInfo ??= { name: `worktable-${program}`, version: options.version }
  }

  function envelope(ctx: ServerContext): Record<string, unknown> | undefined {
    return ctx.mcpReq.envelope as Record<string, unknown> | undefined
  }

  async function answer(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    if (refusal) return textResult(refusal)
    // Which tools only read decides where a plain Space id may go, so the
    // router knows them even when the program calls before it lists.
    router.listTools(trustedReadOnly(tools))
    try {
      return await router.callTool(name, args, signal)
    } catch (error) {
      if (error instanceof AgentKeysUnavailableError) return textResult(KEYS_UNREADABLE_MESSAGE)
      if (signal.aborted) throw error
      return textResult((error as Error).message)
    }
  }

  const tasks = createPendingTasks((args, signal) => answer("worktable_pending", args, signal))

  // Loading code holds this process up, answers included, so it waits until
  // the program has listed tools, which it does right after its first answer,
  // and until that answer is written out.
  let warmed = false
  function warm(): void {
    if (warmed) return
    warmed = true
    setTimeout(() => process.stdout.write("", () => options.warm?.()), WARM_DELAY_MS).unref()
  }

  /** The instance serving the program now: a 2026-07-28 probe can be dropped for an initialize. */
  let current: Server | undefined
  const served = serveStdio(
    ({ era }) => {
      if (!warmed) setTimeout(warm, WARM_AFTER_MS).unref()
      const offersTasks = era === "modern" && TASK_PROGRAMS.has(program)
      const server = new Server(
        { name: "worktable", version: options.version },
        {
          capabilities: {
            tools: { listChanged: true },
            ...(offersTasks ? { extensions: { [TASKS_EXTENSION]: {} } } : {}),
          } as ServerCapabilities,
          ...(instructions ? { instructions } : {}),
        }
      )
      if (era === "legacy") server.oninitialized = () => noteClient(server.getClientVersion())
      server.setRequestHandler("tools/list", (_request, ctx) => {
        if (era === "modern") noteClient(envelope(ctx)?.[CLIENT_INFO_META_KEY] as { name?: unknown } | undefined)
        warm()
        return { tools: router.listTools(trustedReadOnly(tools)) as never }
      })
      server.setRequestHandler("tools/call", async (request, ctx) => {
        if (era === "modern") noteClient(envelope(ctx)?.[CLIENT_INFO_META_KEY] as { name?: unknown } | undefined)
        const args = request.params.arguments ?? {}
        const runsTasks = Boolean(
          (envelope(ctx)?.[CLIENT_CAPABILITIES_META_KEY] as { extensions?: Record<string, unknown> } | undefined)
            ?.extensions?.[TASKS_EXTENSION]
        )
        if (offersTasks && runsTasks && !refusal && request.params.name === "worktable_pending" && args["wait"] === true)
          return tasks.start(args) as never
        return (await answer(request.params.name, args, ctx.mcpReq.signal)) as CallToolResult
      })
      if (offersTasks) {
        server.setRequestHandler("tasks/get", { params: TaskParams }, (params) => {
          try {
            return tasks.get(params.taskId) as never
          } catch (error) {
            if (error instanceof UnknownTaskError) throw new ProtocolError(-32602, error.message)
            throw error
          }
        })
        server.setRequestHandler("tasks/cancel", { params: TaskParams }, (params) => {
          tasks.cancel(params.taskId)
          return {}
        })
        // Nothing to update: a wait asks the program nothing.
        server.setRequestHandler("tasks/update", { params: TaskParams }, () => ({}))
      }
      current = server
      return server
    },
    { onerror: (error) => log(error.message) }
  )

  let closing = false
  const closed = new Promise<void>((resolve) => {
    const close = () => {
      if (closing) return
      closing = true
      tasks.close()
      const all = [...connections.values()].map((connection) =>
        connection.then((upstream) => upstream.client.close()).catch(() => undefined)
      )
      void Promise.race([Promise.all(all), new Promise((done) => setTimeout(done, 1_000))])
        .then(() => served.close())
        .then(() => resolve(), () => resolve())
    }
    process.stdin.once("end", close)
    process.stdin.once("close", close)
    process.once("SIGINT", close)
    process.once("SIGTERM", close)
  })
  void logParent()
  await closed
}

/** Which program started the bridge, on stderr only: support reads it, nothing refuses by it. */
async function logParent(): Promise<void> {
  const parent = process.ppid
  let name: string | undefined
  try {
    if (process.platform === "linux") name = readFileSync(`/proc/${parent}/comm`, "utf8").trim()
    else if (process.platform === "darwin") {
      const child = Bun.spawn(["ps", "-o", "comm=", "-p", String(parent)], { stdout: "pipe", stderr: "ignore" })
      name = (await new Response(child.stdout).text()).trim()
    }
  } catch {
    // Unknown is fine: it is only logged.
  }
  log(`Started by ${name || "an unknown program"} (pid ${parent}).`)
}
