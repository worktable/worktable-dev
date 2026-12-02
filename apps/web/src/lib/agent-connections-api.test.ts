import { afterEach, expect, it } from "bun:test"
import type { AgentConnection } from "@worktable/types"
import {
  disconnectAgentConnection,
  listAgentConnections,
  saveAgentChanges,
} from "./agent-connections-api"
import { resetBrowserTeamContext } from "./team-context"

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
  resetBrowserTeamContext()
})

it("edits and disconnects Cloud workspace agents through their owning endpoint", async () => {
  resetBrowserTeamContext()
  const paired: AgentConnection = {
    id: "acn_paired",
    authKind: "local-token",
    displayName: "Runner",
    platform: "openclaw",
    icon: null,
    access: "edit",
    target: { kind: "mcp-client", clientId: null },
    mode: "always-on",
    participant: null,
    machine: null,
    scopes: ["*"],
    connectedAt: null,
    lastSeenAt: null,
    permissionGroups: null,
  }
  // A Cloud from before access levels lists the checkboxes.
  const signedIn = {
    ...paired,
    id: "oauth:cloud",
    authKind: "oauth",
    access: { threads: true, read: true, edit: false },
  }
  // A Cloud with levels lists the level beside those checkboxes.
  const replying = { ...signedIn, id: "oauth:replying", level: "read-reply" }
  const mutations: string[] = []
  const bodies: unknown[] = []
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), "https://app.worktable.cloud")
    if (init?.method && init.method !== "GET") {
      mutations.push(`${init.method} ${url.pathname}${url.search}`)
      if (init.body) bodies.push(JSON.parse(String(init.body)))
      return Response.json({ ok: true, connection: paired })
    }
    return Response.json({
      connections: url.searchParams.get("scope")
        ? [paired]
        : [signedIn, replying],
    })
  }) as unknown as typeof fetch
  const inventory = await listAgentConnections({ workspaceAgentsOnCloud: true })
  expect(inventory.connections.find((c) => c.id === signedIn.id)?.access).toBe(
    "custom"
  )
  expect(inventory.connections.find((c) => c.id === replying.id)?.access).toBe(
    "read-reply"
  )
  const workspaceAgent = inventory.connections.find((c) => c.id === paired.id)!
  await saveAgentChanges(workspaceAgent, {
    name: "Renamed runner",
    icon: null,
    access: "read-reply",
  })
  // The level, with checkboxes that never grant more for a Cloud before levels.
  expect(bodies[0]).toEqual({
    displayName: "Renamed runner",
    level: "read-reply",
    access: { threads: true, read: true, edit: false },
  })
  await disconnectAgentConnection(workspaceAgent)
  await disconnectAgentConnection(
    inventory.connections.find((c) => c.id === signedIn.id)!
  )
  expect(mutations).toEqual([
    "PATCH /api/agent-connections/acn_paired?scope=workspace",
    "DELETE /api/agent-connections/acn_paired?scope=workspace",
    "DELETE /api/agent-connections/oauth%3Acloud",
  ])
})

it("saves a Worktable Link app's Spaces on its own record, not as a sign-in", async () => {
  resetBrowserTeamContext()
  const link: AgentConnection = {
    id: "acn_link_chat",
    authKind: "oauth",
    displayName: "Chat app",
    platform: "chatgpt",
    icon: null,
    access: null,
    target: { kind: "mcp-client", clientId: "client_chat" },
    mode: "on-demand",
    participant: null,
    machine: null,
    scopes: ["*"],
    connectedAt: null,
    lastSeenAt: null,
    permissionGroups: null,
    spaceIds: null,
    link: { manageUrl: "https://example.test/manage" },
  }
  const mutations: string[] = []
  globalThis.fetch = (async (input, init) => {
    const url = new URL(String(input), "http://127.0.0.1:7480")
    mutations.push(`${init?.method ?? "GET"} ${url.pathname} ${String(init?.body ?? "")}`)
    return Response.json({ ok: true, connection: link })
  }) as unknown as typeof fetch
  await saveAgentChanges(link, {
    name: link.displayName,
    icon: null,
    access: null,
    spaceIds: ["home"],
  })
  expect(mutations).toEqual([`PATCH /api/agent-connections/acn_link_chat {"spaceIds":["home"]}`])
})
