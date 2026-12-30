import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { ENV } from "@worktable/hosted-contract"
import { ensureAppDir } from "./app-storage.ts"
import { linkedCloudOrigin } from "./cloud-account.ts"
import { cameThroughGateway, cloudRouted, isHosted } from "./hosted.ts"
import { resolveParticipant } from "./participant-store.ts"
import type { TokenIdentity } from "./token-store.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"
import { workspaceCacheKey } from "./workspace.ts"

// ============================================================
// Agents that reach this Worktable through Cloud's agent router
// ============================================================
//
// With the agent-router preview, a person's agent works in all their
// Worktables through one connection, and some of what it has is kept once on
// Cloud for all of them: a claude.ai agent's Auto-reply (mcp-events.ts,
// cloud-task-runtime.ts). Settings here then points to Cloud's Agents page
// instead of setting it up again. The router marks each tool call it sends
// with the agent it is for; this keeps, per participant, the agent and when
// it was last seen so. A mark counts only on a call Cloud sent (through the
// gateway, or over Link) and only for the caller's own agent, so a client
// can at most change its own Settings row. Recording never delays or fails
// a request, and writes at most once a day per agent.

const ROUTED_META = "io.worktable/routed"
/** Routed this recently, the agent counts as routed. */
const ROUTED_FOR_MS = 7 * 24 * 60 * 60_000
/** A last-seen time is rewritten at most this often. */
const STAMP_MS = 24 * 60 * 60_000

interface RoutedFile {
  type: "worktable.cloud-routed-agents"
  version: 1
  participants: Record<string, { agentKey: string; seenAt: number }>
}

/** When each workspace, caller and agent was last stamped, so a call already seen today reads nothing. */
const stamped = new Map<string, number>()

const empty = (): RoutedFile => ({ type: "worktable.cloud-routed-agents", version: 1, participants: {} })
let queue: Promise<unknown> = Promise.resolve()

function path(): string {
  return join(ensureAppDir(), "cloud-routed-agents", `${workspaceCacheKey()}.json`)
}

async function load(): Promise<RoutedFile> {
  let text: string
  try {
    text = await readFile(path(), "utf8")
  } catch (error) {
    // Nothing kept yet. Any other failure isn't empty: never write over it.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty()
    throw error
  }
  try {
    const parsed = JSON.parse(text) as Partial<RoutedFile>
    return parsed.type === "worktable.cloud-routed-agents" && parsed.participants && typeof parsed.participants === "object"
      ? { ...empty(), participants: parsed.participants }
      : empty()
  } catch {
    // Malformed: start over, as the record is only a hint.
    return empty()
  }
}

/** The agent a call's mark names, when the call is Cloud's and the agent is the caller. */
function markedAgent(identity: Pick<TokenIdentity, "principal">, message: unknown): string | null {
  const meta = (message as { params?: { _meta?: Record<string, unknown> } } | null)?.params?._meta
  const agentKey = (meta?.[ROUTED_META] as { agentKey?: unknown } | undefined)?.agentKey
  if (typeof agentKey !== "string" || !agentKey || agentKey.length > 512) return null
  // Linked Worktables know the agent as `<agent>:w:<worktable>`.
  const id = identity.principal.id
  return id === agentKey || id.startsWith(`${agentKey}:w:`) ? agentKey : null
}

/** Note that these messages came through the agent's router. */
export async function noteRoutedCalls(
  identity: TokenIdentity,
  messages: readonly unknown[],
  via: { request: Request; link?: string }
): Promise<void> {
  if (identity.principal.type !== "agent") return
  if (!via.link && !(cloudRouted() && cameThroughGateway(via.request))) return
  const agentKey = messages.map((message) => markedAgent(identity, message)).find(Boolean)
  if (!agentKey) return
  // Seen today already: one map lookup, no file read, on the request path.
  const key = `${workspaceCacheKey()}\u0000${identity.principal.id}\u0000${agentKey}`
  const last = stamped.get(key)
  if (last !== undefined && Date.now() - last < STAMP_MS) return
  stamped.set(key, Date.now())
  try {
    const { participant } = await resolveParticipant(identity)
    const run = queue.then(async () => {
      const file = await load()
      const known = file.participants[participant.id]
      const now = Date.now()
      if (known?.agentKey === agentKey && now - known.seenAt < STAMP_MS) return false
      file.participants[participant.id] = { agentKey, seenAt: now }
      const target = path()
      await mkdir(dirname(target), { recursive: true, mode: 0o700 })
      const temporary = `${target}.tmp-${process.pid}`
      await writeFile(temporary, JSON.stringify(file), { encoding: "utf8", mode: 0o600 })
      await chmod(temporary, 0o600)
      await rename(temporary, target)
      return known?.agentKey !== agentKey
    })
    queue = run.catch(() => undefined)
    // Newly routed: open Settings point to Cloud now, not on the next load.
    if (await run) notifyWorkspaceChange({ type: "participants" })
  } catch {
    // A hint for Settings: never worth failing anything over. Tried again next time.
    stamped.delete(key)
  }
}

/** Agents routed lately, by participant id, with the agent key Cloud knows them by. */
export async function routedAgents(now = Date.now()): Promise<Map<string, string>> {
  const file = await load()
  return new Map(
    Object.entries(file.participants)
      .filter(([, entry]) => now - entry.seenAt < ROUTED_FOR_MS)
      .map(([participantId, entry]) => [participantId, entry.agentKey])
  )
}

/** The Cloud this Worktable runs on, or is linked to. */
function cloudOrigin(): string | null {
  try {
    const resource = process.env[ENV.RESOURCE_URL]?.trim()
    return isHosted() ? new URL(resource ?? "").origin : linkedCloudOrigin()
  } catch {
    return null
  }
}

/** Where on Cloud the person sets up what Cloud keeps for this agent. */
export function cloudAgentPage(agentKey: string): string | null {
  const origin = cloudOrigin()
  return origin && `${origin}/gateway/agents/agent?key=${encodeURIComponent(agentKey)}`
}

/** The page Muse follows to connect and to turn on its Auto-reply. */
export function museSetupPage(): string | null {
  const origin = cloudOrigin()
  return origin && `${origin}/muse.md`
}
