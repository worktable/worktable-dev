import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LinkedHeartbeat, LinkedHostReply } from "@worktable/hosted-contract"
import { permissionGroupsForLevel } from "@worktable/types"
import { setAppDirOverride } from "./app-storage.ts"
import {
  createAgentCredential,
  forgetLinkedApps,
  listAgentConnections,
  listedAgentConnections,
  noteLinkedApp,
} from "./agent-connection-store.ts"
import { withAutoReply } from "./auto-reply.ts"
import { cloudAgentListHeartbeat } from "./cloud-agent-list.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"
import { onWorkspaceChange } from "./workspace-events.ts"

let appDir: string
let workspaceDir: string

beforeEach(async () => {
  appDir = await mkdtemp(join(tmpdir(), "worktable-cloud-agent-list-app-"))
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-cloud-agent-list-ws-"))
  setAppDirOverride(appDir)
  setWorkspaceRootOverride(workspaceDir)
})

afterEach(async () => {
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  await Promise.all([
    rm(appDir, { recursive: true, force: true }),
    rm(workspaceDir, { recursive: true, force: true }),
  ])
})

const CLOUD = "https://cloud.example/gateway/agents/agent?key="
const reply = (fields: object) =>
  LinkedHostReply.parse({
    state: "linked",
    publicOrigin: "https://cloud.example",
    ...fields,
  })
const heartbeat = (fields: object) =>
  LinkedHeartbeat.parse({
    workspaceEpoch: "e",
    bootSequence: 1,
    bootNonce: "n",
    port: 4000,
    connected: true,
    ...fields,
  })

test("once Cloud keeps the agent list, the heartbeat reports direct agents and Settings lists Cloud's members", async () => {
  const codex = await createAgentCredential({
    label: "codex",
    groups: permissionGroupsForLevel("edit"),
  })
  // Claude has called through Link; Cursor has called too, and Cloud has
  // since removed it.
  const claude = "oauth:claude:owner"
  for (const [id, name] of [
    [`${claude}:d:${"a".repeat(32)}`, "Claude"],
    ["oauth:cursor:owner:w:wl_one", "Cursor"],
  ])
    await noteLinkedApp({
      user: "owner",
      workspace: workspaceDir,
      scopes: ["*"],
      agent: null,
      principal: { id, type: "agent", displayName: name },
    })
  const agentList = cloudAgentListHeartbeat()

  // Before Cloud says it keeps the list, nothing new is sent or shown.
  expect(await agentList.fields()).toEqual({})
  await agentList.replied(reply({}))
  expect(await agentList.fields()).toEqual({})
  const before = await listAgentConnections()
  expect(before.map((c) => c.displayName).sort()).toEqual([
    "Claude",
    "Codex CLI",
    "Cursor",
  ])
  expect(before.some((c) => c.reach)).toBe(false)

  // Cloud keeps it: the next heartbeat reports Codex, and Cloud's members
  // stand in for the apps seen here.
  await agentList.replied(reply({ directAgents: true }))
  const sent = await agentList.fields()
  expect(heartbeat(sent).directAgents).toEqual([
    expect.objectContaining({
      id: codex.connection.id,
      name: "Codex CLI",
      platform: "codex",
      access: "edit",
    }),
  ])
  // An open Agents list hears of the new members.
  let told = 0
  const stop = onWorkspaceChange((event) => {
    if (event.type === "participants") told += 1
  })
  await agentList.replied(
    reply({
      directAgents: true,
      directAgentsSaved: true,
      membersRevision: "r1",
      members: [
        {
          key: claude,
          name: "Claude",
          platform: "claude",
          machine: null,
          worktables: ["Here", "Acme", "Northwind"],
          lastUsedAt: "2026-12-12T10:00:00.000Z",
          url: `${CLOUD}claude`,
        },
        {
          key: "oauth:chatgpt:owner",
          name: "ChatGPT",
          platform: "chatgpt",
          machine: null,
          worktables: ["Here", "Acme"],
          lastUsedAt: null,
          url: `${CLOUD}chatgpt`,
        },
        {
          key: "oauth:claude:work",
          name: "Claude (Work)",
          platform: "claude",
          machine: null,
          worktables: ["Here"],
          lastUsedAt: null,
          url: `${CLOUD}claude-work`,
        },
      ],
    })
  )
  stop()
  expect(told).toBe(1)
  // Unchanged since Cloud saved them: only the revision goes.
  expect(await agentList.fields()).toEqual({ membersRevision: "r1" })

  const after = await listAgentConnections()
  const byName = new Map(after.map((c) => [c.displayName, c]))
  expect([...byName.keys()].sort()).toEqual(["ChatGPT", "Claude", "Claude (Work)", "Codex CLI"])
  expect(byName.get("Codex CLI")?.reach?.worktables).toHaveLength(1)
  expect(byName.get("Codex CLI")?.reach?.cloudUrl).toBeUndefined()
  // Claude is still the app seen here (at its destination address), so it
  // keeps its Spaces.
  expect(byName.get("Claude")).toMatchObject({
    reach: { worktables: ["Here", "Acme", "Northwind"], cloudUrl: `${CLOUD}claude` },
    link: { manageUrl: `${CLOUD}claude` },
    spaceIds: null,
  })
  // ChatGPT hasn't called here yet; nothing about it can change here.
  expect(byName.get("ChatGPT")).toMatchObject({
    access: null,
    reach: { worktables: ["Here", "Acme"] },
  })
  expect(byName.get("ChatGPT")?.spaceIds).toBeUndefined()
  // A Claude that hasn't called here yet gets its Auto-reply on Cloud.
  const replies = new Map((await withAutoReply(after)).map((c) => [c.displayName, c.autoReply]))
  expect(replies.get("Claude (Work)")).toEqual({
    kind: "task",
    state: "off",
    cloud: { url: `${CLOUD}claude-work`, on: false },
  })

  // Codex signs in through Cloud to take over the direct Codex CLI: before
  // its first request lands the move, it's listed once, as Cloud's member.
  await agentList.replied(
    reply({
      directAgents: true,
      membersRevision: "r1b",
      members: [
        {
          key: "oauth:codex:owner:i:abcdefghijklmnopqrstuvwx",
          name: "Codex CLI",
          platform: "codex",
          machine: "Laptop",
          worktables: ["Here", "Acme"],
          lastUsedAt: null,
          url: `${CLOUD}codex`,
          replaces: codex.connection.id,
        },
      ],
    })
  )
  expect((await listedAgentConnections()).filter((c) => c.displayName === "Codex CLI")).toEqual([
    expect.objectContaining({ machine: "Laptop", reach: { worktables: ["Here", "Acme"], cloudUrl: `${CLOUD}codex` } }),
  ])
  // Only the list hides it: setting Codex up here again still works.
  const again = await createAgentCredential({ label: "codex", groups: permissionGroupsForLevel("edit") })
  expect(again.connection.id).toBe(codex.connection.id)

  // A Cloud that stops keeping the list leaves Settings as it was.
  await agentList.replied(reply({}))
  expect(await agentList.fields()).toEqual({})
  expect((await listAgentConnections()).map((c) => c.displayName).sort()).toEqual([
    "Claude",
    "Codex CLI",
    "Cursor",
  ])

  // Unlinking forgets Cloud's list along with the apps.
  await agentList.replied(reply({ directAgents: true, membersRevision: "r2", members: [] }))
  await forgetLinkedApps()
  expect((await listAgentConnections()).map((c) => c.displayName)).toEqual(["Codex CLI"])
})

test("a report Cloud refused waits before it's sent again", async () => {
  await createAgentCredential({ label: "codex", groups: permissionGroupsForLevel("edit") })
  const agentList = cloudAgentListHeartbeat()
  await agentList.replied(reply({ directAgents: true }))
  expect(await agentList.fields(1_000)).toHaveProperty("directAgents")
  agentList.failed(1_000, 60_000)
  expect(await agentList.fields(2_000)).toEqual({})
  expect(await agentList.fields(61_000)).toHaveProperty("directAgents")
})
