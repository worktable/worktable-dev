// ============================================================
// A Cloud Worktable that Cloud's agent router can route to
// ============================================================
//
// Worktable Cloud's gateway routes one agent connection across every
// Worktable the agent is in (Model C step 8). For that, a Worktable on Cloud:
// - puts its handle in new thread, message, comment and lease ids, and in
//   fetch ids, so a later call can be routed back to it;
// - answers /api/route/locate for requests the gateway admitted;
// - accepts a coding agent's sign-in at the shared install address,
//   `<shared resource>/i/<install>`, as the agent the gateway names;
// - tells Cloud its handle, name and Spaces when it starts and when they
//   change (a Space event or a manifest write), so the gateway knows where a plain Space id lives without asking
//   every Worktable on every call.
//
// All of it is behind WORKTABLE_CLOUD_ROUTED=1, which Cloud sets on its
// Worktables. Nothing changes until the gateway routes a person's agents.

import { readdir } from "node:fs/promises"
import { join } from "node:path"
import type { WorktableProfileReport } from "@worktable/hosted-contract"
import { cameThroughGateway, cloudRouted } from "./hosted.ts"
import { getSpacesBaseDir } from "./store.ts"
import { onWorkspaceChange } from "./workspace-events.ts"
import { onWorkspaceManifestWrite } from "./workspace.ts"
import { currentWorktable } from "./worktable-handle.ts"

export { cloudRouted }

/** A Worktable's profile, as Cloud's router reads it. */
export type WorktableProfile = WorktableProfileReport

/** More than any Worktable has; keeps the report small whatever is on disk. */
const MAX_SPACES = 1000
const MAX_NAME = 200

/**
 * Every published Space's id and name, whoever may read it. The list only
 * routes: what an agent sees still comes from this Worktable's own answer
 * to that agent.
 */
async function spaceList(): Promise<WorktableProfile["spaces"]> {
  const base = getSpacesBaseDir()
  const spaces: WorktableProfile["spaces"] = []
  let entries
  try {
    entries = await readdir(base, { withFileTypes: true })
  } catch (error) {
    // No Spaces folder yet is no Spaces; any other failure is no answer.
    if ((error as { code?: unknown }).code === "ENOENT") return spaces
    throw error
  }
  for (const entry of entries) {
    // Cloud takes Space ids up to 200 characters; a longer one can't route.
    if (!entry.isDirectory() || entry.name.length > MAX_NAME) continue
    try {
      const raw = (await Bun.file(join(base, entry.name, "space.json")).json()) as {
        id?: unknown
        name?: unknown
      }
      // An unpublished Space's directory doesn't match its manifest yet.
      if (raw.id !== entry.name) continue
      const name = typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : entry.name
      spaces.push({ id: entry.name, name: name.slice(0, MAX_NAME) })
    } catch {
      // Unreadable or incomplete Spaces take no part.
    }
  }
  return spaces.sort((a, b) => a.id.localeCompare(b.id)).slice(0, MAX_SPACES)
}

/** The Spaces read for the last profile, until a Space changes. */
let spacesRead: Promise<WorktableProfile["spaces"]> | null = null
let watchingSpaces = false

export async function worktableProfile(): Promise<WorktableProfile | null> {
  const worktable = currentWorktable()
  if (!worktable) return null
  if (!watchingSpaces) {
    watchingSpaces = true
    onWorkspaceChange((event) => {
      if (event.type === "space" || event.type === "workspaceReset") spacesRead = null
    })
  }
  const read = (spacesRead ??= spaceList())
  let spaces: WorktableProfile["spaces"]
  try {
    spaces = await read
  } catch {
    // Unread Spaces are never reported as none: read again next time.
    if (spacesRead === read) spacesRead = null
    return null
  }
  return {
    handle: worktable.handle,
    name: worktable.name.slice(0, MAX_NAME),
    kind: worktable.team ? "team" : "personal",
    version: (process.env["WORKTABLE_VERSION"]?.trim() || "unknown").slice(0, 64),
    spaces,
  }
}

/** The profile with Spaces left out from the end until it fits `maxBytes`. */
export function profileWithin(profile: WorktableProfile, maxBytes: number): WorktableProfile {
  const encoder = new TextEncoder()
  let spaces = profile.spaces
  while (spaces.length > 0 && encoder.encode(JSON.stringify({ ...profile, spaces })).length > maxBytes)
    spaces = spaces.slice(0, Math.floor(spaces.length * 0.9))
  return spaces === profile.spaces ? profile : { ...profile, spaces }
}

/** Forget the Spaces read so far, for a test that changes them without events. */
export function forgetProfileForTests(): void {
  spacesRead = null
}

/** Waits after a change so a burst of Space events sends one report. */
const SETTLE_MS = 2_000
/** Retries after a refused or failed report, doubling up to the last. */
const RETRY_MS = [5_000, 30_000, 120_000, 600_000]

/**
 * Report this Worktable's profile to Cloud at start and whenever its Spaces
 * change. A report identical to the last accepted one isn't sent again. A
 * failed one is retried with backoff, and the next change replaces it.
 */
export function startWorktableProfileReporter(
  options: {
    post?: (profile: WorktableProfile, signal: AbortSignal) => Promise<void>
    settleMs?: number
    retryMs?: readonly number[]
  } = {}
): () => Promise<void> {
  if (!cloudRouted() || !profileEndpoint()) return async () => {}
  const { post = postProfile, settleMs = SETTLE_MS, retryMs = RETRY_MS } = options
  let accepted = ""
  let timer: ReturnType<typeof setTimeout> | undefined
  let attempt = 0
  let stopped = false
  let running: Promise<void> = Promise.resolve()
  const controller = new AbortController()

  const schedule = (delay: number) => {
    if (stopped) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      running = running.then(report)
    }, delay)
    timer.unref?.()
  }
  const report = async () => {
    if (stopped) return
    const profile = await worktableProfile()
    if (!profile) return schedule(retryMs[0]!)
    const body = JSON.stringify(profile)
    if (body === accepted) return
    try {
      await post(profile, controller.signal)
      accepted = body
      attempt = 0
    } catch {
      if (stopped) return
      schedule(retryMs[Math.min(attempt, retryMs.length - 1)]!)
      attempt += 1
    }
  }

  const stopSpaces = onWorkspaceChange((event) => {
    if (event.type === "space" || event.type === "workspaceReset") {
      attempt = 0
      schedule(settleMs)
    }
  })
  // A rename writes the manifest and nothing else.
  const stopManifest = onWorkspaceManifestWrite(() => {
    attempt = 0
    schedule(settleMs)
  })
  const stop = () => {
    stopSpaces()
    stopManifest()
  }
  running = running.then(report)
  return async () => {
    stopped = true
    stop()
    clearTimeout(timer)
    controller.abort()
    await running.catch(() => undefined)
  }
}

function profileEndpoint(): { url: URL; runtimeId: string; secret: string } | null {
  const raw = process.env["WORKTABLE_PROFILE_REPORT_URL"]?.trim()
  const runtimeId = process.env["WORKTABLE_PROFILE_RUNTIME_ID"]?.trim()
  const secret = process.env["WORKTABLE_GATEWAY_SECRET"]?.trim()
  if (!raw || !runtimeId || !secret) return null
  try {
    const url = new URL(raw)
    return url.protocol === "https:" && !url.username && !url.password ? { url, runtimeId, secret } : null
  } catch {
    return null
  }
}

async function postProfile(profile: WorktableProfile, signal: AbortSignal): Promise<void> {
  const endpoint = profileEndpoint()
  if (!endpoint) return
  const response = await fetch(endpoint.url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${endpoint.secret}`,
      "X-Worktable-Runtime": endpoint.runtimeId,
    },
    body: JSON.stringify(profile),
  })
  if (!response.ok) throw new Error(`profile report refused: ${response.status}`)
}

/**
 * The agent the gateway names for a sign-in at the shared install address:
 * the program's own agent at that install, kept across sign-ins. Only the
 * gateway sets it, so it counts only on a request that carries this
 * Worktable's gateway secret.
 */
export const AGENT_KEY_HEADER = "x-worktable-agent-key"

/**
 * The agent key from the gateway, when it belongs to this sign-in: the same
 * account and the same install the token's own audience names. Anything
 * else is no key.
 */
export function gatewayAgentKey(
  request: Request | undefined,
  subject: string,
  install: string
): string | null {
  if (!request || !cameThroughGateway(request)) return null
  const key = request.headers.get(AGENT_KEY_HEADER)?.trim()
  if (!key || key.length > 512) return null
  const suffix = `:${subject}:i:${install}`
  if (!key.startsWith("oauth:") || !key.endsWith(suffix)) return null
  const client = key.slice("oauth:".length, -suffix.length)
  return client && !/[\s\0]/.test(client) ? key : null
}
