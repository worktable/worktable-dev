// The Worktables an OpenClaw agent reaches through its one `worktable` tools
// entry, for @worktable/mcp-router. The Gateway writes the list into that
// entry (tool-entry.ts); this side opens a connection to each Worktable with
// its own account's token when a call first needs it, so the agent stays its
// own member in each.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type {
  Directory,
  RouterHost,
  Tool,
  ToolResult,
  WorktableAccess,
  WorktableEntry,
} from "./router-core.js"
import { claimOrder } from "./router-core.js"
import { READ_ONLY_TOOLS } from "./read-only-tools.js"
import type { ToolCallResult, ToolDefinition } from "./types.js"

/** The tools entry's variable that carries its Worktables. */
export const ROUTES_VARIABLE = "WORKTABLE_OPENCLAW_ROUTES"
/** The tools entry's variable that names the plugin's state folder. */
export const STATE_VARIABLE = "WORKTABLE_OPENCLAW_STATE_DIR"

/** One Worktable as the Gateway hands it to the router. */
export interface RoutedWorktable {
  /** The OpenClaw account it is. */
  account: string
  handle: string
  name: string
  server: string
  token: string
}

export interface Routes {
  /** The Default's handle, or null when the agent has none and asks. */
  default: string | null
  worktables: RoutedWorktable[]
}

/** What the host needs from a connection to one Worktable. */
export interface RoutedClient {
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolCallResult>
  listTools(signal?: AbortSignal): Promise<ToolDefinition[]>
  instructions(signal?: AbortSignal): Promise<string | undefined>
  close(): Promise<void>
}

/**
 * Each Worktable's last known kind, access and Spaces, kept between starts,
 * so a write naming a plain Space can be told where it is while the Default
 * can't be reached.
 */
export interface KnownProfiles {
  read(): Map<string, Profile>
  write(handle: string, profile: Profile): void
}

export interface RouterHostOptions {
  connect(worktable: RoutedWorktable): RoutedClient
  known?: KnownProfiles
  fetch?: typeof fetch
  log?: (line: string) => void
}

/** Each Worktable's first call waits this long for its Spaces before treating it as down. */
const PROFILE_BUDGET_MS = 5_000
/** How long a Worktable's Spaces and access are used before they are read again, in the background. */
const PROFILE_TTL_MS = 60_000
/** How long a Worktable that couldn't be read waits before a call tries it again. */
const PROFILE_RETRY_MS = 30_000
const STATE_TIMEOUT_MS = 10_000
/** How long one Worktable gets to list its tools before the next is asked. */
const LIST_ATTEMPT_MS = 3_000
/** Ids per locate request, the server's limit. */
const LOCATE_BATCH = 50

export interface Profile {
  kind: WorktableEntry["kind"]
  access: WorktableAccess
  spaces: Array<{ id: string; name: string }>
}

const ACCESS = new Set<WorktableAccess>(["edit", "read-reply", "read-only", "custom"])

/** This Worktable's kind, access and Spaces from its own worktable_state. */
function profileFrom(result: ToolResult): Profile | null {
  if (result.isError || !result.structuredContent) return null
  const data = result.structuredContent
  const own = Array.isArray(data.worktables) ? (data.worktables[0] as Record<string, unknown>) : undefined
  const spaceList = (own?.spaces ?? data.spaces) as unknown
  const spaces = Array.isArray(spaceList)
    ? spaceList.flatMap((space) => {
        const { id, name } = (space ?? {}) as { id?: unknown; name?: unknown }
        return typeof id === "string" ? [{ id, name: typeof name === "string" ? name : id }] : []
      })
    : []
  const access = own?.access
  return {
    kind: own?.kind === "team" ? "team" : "personal",
    access: ACCESS.has(access as WorktableAccess) ? (access as WorktableAccess) : "edit",
    spaces,
  }
}

/**
 * The router lets a read that names no Worktable go elsewhere while the
 * Default is down, and a write never. That must not rest on what a Worktable
 * says about its own tools, or one could send the agent's writes to another.
 * A tool the plugin doesn't know is a write.
 */
export function trustedReadOnly<T extends Tool>(tools: T[]): T[] {
  return tools.map((tool) => ({
    ...tool,
    annotations: { ...tool.annotations, readOnlyHint: READ_ONLY_TOOLS.has(tool.name) },
  }))
}

export function createRouterHost(routes: Routes, options: RouterHostOptions) {
  const log = options.log ?? (() => undefined)
  const send = options.fetch ?? fetch
  // A handle names one Worktable: a later entry never takes an earlier one's place.
  const byHandle = new Map<string, RoutedWorktable>()
  for (const worktable of routes.worktables) if (!byHandle.has(worktable.handle)) byHandle.set(worktable.handle, worktable)
  const clients = new Map<string, RoutedClient>()
  const profiles = new Map<string, { at: number; ok: boolean; profile?: Profile }>()
  const refreshing = new Map<string, Promise<void>>()
  const defaultHandle = routes.default && byHandle.has(routes.default) ? routes.default : null
  // What the last start learned: used until each Worktable answers again,
  // and while one can't be reached, never as proof that it is up.
  const stored = options.known?.read() ?? new Map<string, Profile>()
  for (const [handle, profile] of stored) if (byHandle.has(handle)) profiles.set(handle, { at: 0, ok: false, profile })

  /** Remember a Worktable's profile, in the store too when it changed. */
  function learned(handle: string, profile: Profile): void {
    profiles.set(handle, { at: Date.now(), ok: true, profile })
    if (JSON.stringify(stored.get(handle)) === JSON.stringify(profile)) return
    stored.set(handle, profile)
    try {
      options.known?.write(handle, profile)
    } catch (error) {
      log(`Couldn't keep the Spaces: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function worktableFor(handle: string): RoutedWorktable {
    const worktable = byHandle.get(handle)
    if (!worktable) throw new Error(`@${handle} isn't one of this agent's Worktables.`)
    return worktable
  }

  function clientFor(handle: string): RoutedClient {
    let client = clients.get(handle)
    if (!client) {
      client = options.connect(worktableFor(handle))
      clients.set(handle, client)
    }
    return client
  }

  async function call(handle: string, name: string, args: Record<string, unknown>, signal: AbortSignal) {
    return (await clientFor(handle).callTool(name, args, signal)) as ToolResult
  }

  async function readProfile(worktable: RoutedWorktable): Promise<void> {
    const { handle } = worktable
    const running = refreshing.get(handle)
    if (running) return running
    const done = (async () => {
      const previous = profiles.get(handle)
      try {
        const profile = profileFrom(await call(handle, "worktable_state", {}, AbortSignal.timeout(STATE_TIMEOUT_MS)))
        if (profile) learned(handle, profile)
        else profiles.set(handle, { ...previous, at: Date.now(), ok: false })
      } catch (error) {
        log(`${worktable.name} can't be reached: ${error instanceof Error ? error.message : String(error)}`)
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
      const now = Date.now()
      const waits: Promise<unknown>[] = []
      for (const worktable of byHandle.values()) {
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
      const directory: Directory = {
        worktables: [...byHandle.values()].map((worktable) => {
          const known = profiles.get(worktable.handle)
          return {
            handle: worktable.handle,
            name: worktable.name,
            kind: known?.profile?.kind ?? "personal",
            access: known?.profile?.access ?? "edit",
            spaces: known?.profile?.spaces ?? [],
            isDefault: worktable.handle === defaultHandle,
            available: known?.ok ?? false,
          }
        }),
      }
      return directory
    },
    async call(handle, name, args, signal) {
      const result = await call(handle, name, args, signal)
      // The agent's own look at a Worktable keeps its Spaces current.
      if (name === "worktable_state" && args.spaceId === undefined) {
        const profile = profileFrom(result)
        if (profile) learned(handle, profile)
      } else if (name === "worktable_spaces_write" && !result.isError) {
        // A Space just made is named by its plain id next; know where it is
        // first, from a read that starts after it was made.
        await refreshing.get(handle)
        await readProfile(worktableFor(handle))
      }
      return result
    },
    async locate(handle, ids, signal) {
      const worktable = worktableFor(handle)
      const here: string[] = []
      for (let start = 0; start < ids.length; start += LOCATE_BATCH) {
        const response = await send(`${worktable.server.replace(/\/+$/, "")}/api/route/locate`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${worktable.token}` },
          body: JSON.stringify({ ids: ids.slice(start, start + LOCATE_BATCH) }),
          redirect: "error",
          signal,
        })
        if (!response.ok) return null
        const answer = (await response.json()) as { here?: unknown }
        if (Array.isArray(answer.here)) here.push(...answer.here.filter((id): id is string => typeof id === "string"))
      }
      return { here }
    },
  }

  /**
   * The tools and instructions the agent gets: the Default's, or while it
   * can't be reached, the first other Worktable's that answers.
   */
  async function toolList(signal: AbortSignal): Promise<{ tools: Tool[]; instructions?: string }> {
    const order = claimOrder({
      worktables: [...byHandle.values()].map((worktable) => ({
        handle: worktable.handle,
        name: worktable.name,
        kind: "personal",
        access: "edit",
        spaces: [],
        isDefault: worktable.handle === defaultHandle,
        available: true,
      })),
    })
    let lastError: unknown
    for (const handle of order) {
      try {
        const client = clientFor(handle)
        // A stalled Worktable leaves time to ask the next one.
        const attempt = AbortSignal.any([signal, AbortSignal.timeout(LIST_ATTEMPT_MS)])
        const [tools, instructions] = await Promise.all([client.listTools(attempt), client.instructions(attempt)])
        return { tools: tools as Tool[], ...(instructions ? { instructions } : {}) }
      } catch (error) {
        if (signal.aborted) throw error
        lastError = error
        log(`${worktableFor(handle).name} didn't list its tools: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    throw lastError ?? new Error("This agent has no Worktables.")
  }

  async function close(): Promise<void> {
    await Promise.all([...clients.values()].map((client) => client.close().catch(() => undefined)))
  }

  /** A Worktable's kind once its own state has said; undefined until then. */
  const knownKind = (handle: string) => profiles.get(handle)?.profile?.kind
  return { host, toolList, close, knownKind }
}

/** The routes the Gateway wrote into the tools entry, or null when they can't be read. */
export function parseRoutes(value: string | undefined): Routes | null {
  if (!value) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"))
  } catch {
    return null
  }
  const { default: defaultHandle, worktables } = (parsed ?? {}) as { default?: unknown; worktables?: unknown }
  if (!Array.isArray(worktables)) return null
  const listed = worktables.filter(
    (entry): entry is RoutedWorktable =>
      !!entry &&
      typeof entry === "object" &&
      ["account", "handle", "name", "server", "token"].every(
        (key) => typeof (entry as Record<string, unknown>)[key] === "string"
      )
  )
  return { default: typeof defaultHandle === "string" ? defaultHandle : null, worktables: listed }
}

/** The routes as the tools entry carries them. */
export function encodeRoutes(routes: Routes): string {
  return Buffer.from(JSON.stringify(routes), "utf8").toString("base64url")
}

/** Known profiles in `router-spaces.json` in the plugin's state folder. */
export function knownProfilesIn(stateDir: string): KnownProfiles {
  const path = join(stateDir, "router-spaces.json")
  const load = (): Record<string, Profile> => {
    try {
      const parsed = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; worktables?: unknown }
      if (parsed.version === 1 && parsed.worktables && typeof parsed.worktables === "object")
        return parsed.worktables as Record<string, Profile>
    } catch {
      // None yet, or unreadable: it is only a cache.
    }
    return {}
  }
  return {
    read: () =>
      new Map(
        Object.entries(load()).filter(
          ([, profile]) => profile && Array.isArray(profile.spaces) && typeof profile.kind === "string"
        )
      ),
    write(handle, profile) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
      const tmp = `${path}.tmp.${process.pid}`
      writeFileSync(tmp, `${JSON.stringify({ version: 1, worktables: { ...load(), [handle]: profile } })}\n`, { mode: 0o600 })
      renameSync(tmp, path)
    },
  }
}
