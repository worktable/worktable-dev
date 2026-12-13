import { createHash } from "node:crypto"
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import {
  LINKED_DIRECT_AGENTS_MAX,
  LinkedMember,
  LinkedMembersRevision,
  type LinkedDirectAgent,
} from "@worktable/hosted-contract"
import type { AgentConnection } from "@worktable/types"
import { listAgentConnections } from "./agent-connection-store.ts"
import { ensureAppDir } from "./app-storage.ts"
import { teamsEnabled } from "./team-database.ts"
import { workspaceCacheKey } from "./workspace.ts"
import { notifyWorkspaceChange } from "./workspace-events.ts"

// ============================================================
// The one agent list, kept by Cloud (agent-router preview)
// ============================================================
//
// Once Cloud keeps a linked Worktable owner's agent list, the Worktable
// reports the agents connected straight to it in its heartbeat, and Cloud
// answers with the agents that reach it through Cloud: its members. Both
// ride the heartbeat Link already sends, each only when it changes, so the
// two lists stay in step without polling. Settings here lists the members in
// place of the apps it has seen call it. A Cloud that doesn't keep the list
// never says so, and nothing here changes.

interface MembersFile {
  type: "worktable.cloud-agent-list"
  version: 1
  revision: string
  members: LinkedMember[]
}

/** The members Cloud sent for each workspace; null when it keeps no list. */
const cache = new Map<string, MembersFile | null>()

function path(): string {
  return join(ensureAppDir(), "cloud-agent-list", `${workspaceCacheKey()}.json`)
}

async function load(): Promise<MembersFile | null> {
  const key = workspaceCacheKey()
  if (cache.has(key)) return cache.get(key)!
  let file: MembersFile | null = null
  try {
    const parsed = JSON.parse(await readFile(path(), "utf8")) as Partial<MembersFile>
    const revision = LinkedMembersRevision.safeParse(parsed.revision)
    const members = LinkedMember.array().safeParse(parsed.members)
    if (parsed.type === "worktable.cloud-agent-list" && revision.success && members.success)
      file = { type: parsed.type, version: 1, revision: revision.data, members: members.data }
  } catch {
    // None kept, or unreadable: the next heartbeat's reply fills it again.
  }
  cache.set(key, file)
  return file
}

/** The agents that reach this Worktable through Cloud, once Cloud keeps the list. */
export async function cloudMembers(): Promise<LinkedMember[] | null> {
  return (await load())?.members ?? null
}

/** A day, as the report gives it, from an ISO time. */
const dayOf = (at: string | null) => (at ? at.slice(0, 10) : null)

/** An adapter's install, hashed, so Cloud can tell one install from another. */
function installOf(connection: AgentConnection): string | undefined {
  const target = connection.target
  return target.kind === "agent-adapter"
    ? createHash("sha256").update(`${target.adapter}\0${target.installationId}`).digest("hex").slice(0, 32)
    : undefined
}

/**
 * The owner's agents connected straight to this Worktable, most recently
 * used first. A Team's agents belong to its members, so a Team reports none.
 */
export async function directAgentsReport(): Promise<LinkedDirectAgent[]> {
  if (teamsEnabled()) return []
  const connections = (await listAgentConnections()).filter((connection) => !connection.link)
  const used = (connection: AgentConnection) => connection.lastSeenAt ?? connection.connectedAt ?? ""
  return connections
    .sort((a, b) => used(b).localeCompare(used(a)))
    .slice(0, LINKED_DIRECT_AGENTS_MAX)
    .map((connection) => {
      const install = installOf(connection)
      return {
        id: connection.id.slice(0, 128),
        name: connection.displayName.trim().slice(0, 100) || connection.platform,
        platform: connection.platform,
        machine: connection.machine?.slice(0, 100) ?? null,
        access: connection.access,
        addedOn: dayOf(connection.connectedAt),
        lastUsedOn: dayOf(connection.lastSeenAt),
        ...(install ? { install } : {}),
      }
    })
}

/**
 * What one Link heartbeat carries for the agent list, and what it does with
 * Cloud's reply. A Link run keeps one; it starts knowing nothing, so the
 * first heartbeat sends nothing new and learns whether Cloud keeps the list.
 */
export function cloudAgentListHeartbeat() {
  let takes = false
  let sentKey: string | null = null
  let savedKey: string | null = null
  let retryAt = 0
  return {
    /** The fields this heartbeat adds: none until Cloud keeps the list. */
    async fields(now = Date.now()): Promise<{ directAgents?: LinkedDirectAgent[]; membersRevision?: string }> {
      sentKey = null
      if (!takes) return {}
      const revision = (await load())?.revision
      const fields: { directAgents?: LinkedDirectAgent[]; membersRevision?: string } = revision
        ? { membersRevision: revision }
        : {}
      if (now < retryAt) return fields
      const report = await directAgentsReport()
      const key = JSON.stringify(report)
      if (key === savedKey) return fields
      sentKey = key
      return { ...fields, directAgents: report }
    },
    /** Cloud refused the heartbeat: a report it carried waits a while. */
    failed(now = Date.now(), retryMs = 60_000) {
      if (sentKey) retryAt = now + retryMs
    },
    /** Cloud's reply: whether it keeps the list, and its members when they changed. */
    async replied(reply: {
      state: string
      directAgents?: boolean
      directAgentsSaved?: boolean
      membersRevision?: string
      members?: LinkedMember[]
    }): Promise<void> {
      // A device waiting for approval has no owner to keep a list for.
      takes = reply.directAgents === true && reply.state !== "pending"
      if (sentKey && reply.directAgentsSaved) savedKey = sentKey
      if (!takes) {
        savedKey = null
        await forgetCloudMembers()
        return
      }
      if (reply.membersRevision && reply.members) await saveMembers(reply.membersRevision, reply.members)
    },
  }
}

async function saveMembers(revision: string, members: LinkedMember[]): Promise<void> {
  if ((await load())?.revision === revision) return
  const file: MembersFile = { type: "worktable.cloud-agent-list", version: 1, revision, members }
  const target = path()
  await mkdir(dirname(target), { recursive: true, mode: 0o700 })
  const temporary = `${target}.${process.pid}.tmp`
  await writeFile(temporary, JSON.stringify(file), { mode: 0o600 })
  await chmod(temporary, 0o600)
  await rename(temporary, target)
  cache.set(workspaceCacheKey(), file)
  // An open Agents list refreshes on it.
  notifyWorkspaceChange({ type: "participants" })
}

/** Cloud keeps no list for this Worktable now, or it was unlinked: Settings lists what it saw. */
export async function forgetCloudMembers(): Promise<void> {
  if ((await load()) === null) return
  await rm(path(), { force: true })
  cache.set(workspaceCacheKey(), null)
  notifyWorkspaceChange({ type: "participants" })
}
