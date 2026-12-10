import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { setAppDirOverride } from "./app-storage.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { resolveParticipant } from "./participant-store.ts"
import { claimNextThreadDelivery, postThreadMessage } from "./thread-service.ts"
import { routeLocateRouter } from "./routes/route-locate.ts"
import { writeSpace } from "./store.ts"
import { createToken, type RequestPrincipal, type TokenIdentity } from "./token-store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"
import { worktableLabel } from "./worktable-handle.ts"

const finn: RequestPrincipal = {
  id: "token:finn",
  type: "agent",
  displayName: "Finn",
  authorizedBy: "local:owner",
}
const atlas: RequestPrincipal = {
  id: "token:atlas",
  type: "agent",
  displayName: "Atlas",
  authorizedBy: "local:owner",
}

let workspaceDir = ""
let appDir = ""
let client: Client | null = null
const app = new Hono()
app.route("/api/route", routeLocateRouter)

async function locate(ids: unknown, token?: string) {
  const response = await app.fetch(
    new Request("http://worktable.test/api/route/locate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ ids }),
    })
  )
  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-locate-ws-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-locate-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "general",
    name: "General",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
  await resolveParticipant({ agent: "openclaw@personal", principal: atlas }, { name: "Atlas", defaultSpaceId: "general" })
  process.env["WORKTABLE_MCP_PREVIEW"] = "1"
})

afterEach(async () => {
  delete process.env["WORKTABLE_MCP_PREVIEW"]
  await client?.close()
  client = null
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

describe("locating ids for a router", () => {
  it("says which ids live in this Worktable, by looking each up", async () => {
    // A thread an agent starts, with handle ids on.
    const server = createWorktableMcpServer({
      version: "test",
      scopes: ["threads:read", "threads:write"],
      identity: { agent: "claude-code@work", principal: finn },
      principal: finn,
      surface: "preview",
    })
    client = new Client({ name: "finn", version: "1" })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)])
    const posted = await client.callTool({
      name: "worktable_threads_post",
      arguments: { to: "Atlas", body: "Please look.", idempotencyKey: "locate-1", waitSeconds: 0 },
    })
    const { threadId, messageId } = posted.structuredContent as { threadId: string; messageId: string }
    const { handle } = worktableLabel()!
    expect(threadId.startsWith(`thr_${handle}_`)).toBe(true)
    expect(messageId.startsWith(`msg_${handle}_`)).toBe(true)

    const { token } = await createToken({ scopes: ["threads:read"], agent: "router-test" })
    const elsewhere = "thr_0123456789abcdef"
    const answer = await locate([threadId, elsewhere, messageId, "doc_x"], token)
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual({
      worktable: worktableLabel(),
      here: [threadId],
      notHere: [elsewhere, "doc_x"],
      // Messages and comments are routed by their thread or Space.
      unchecked: [messageId],
    })
  })

  it("finds a lease only for the agent holding it", async () => {
    const as = (agent: string, principal: RequestPrincipal): TokenIdentity => ({
      user: "owner",
      workspace: "test",
      scopes: ["threads:*"],
      agent,
      principal,
    })
    await postThreadMessage(
      as("claude-code@work", finn),
      { to: "Atlas", body: "Please look.", idempotencyKey: "locate-lease" }
    )
    const claim = await claimNextThreadDelivery(as("openclaw@personal", atlas), 0, 2)
    expect(claim?.leaseId).toBeDefined()
    const { token: atlasToken } = await createToken({ scopes: ["threads:read"], agent: "openclaw@personal" })
    const { token: otherToken } = await createToken({ scopes: ["threads:read"], agent: "router-test" })
    expect((await locate([claim!.leaseId], atlasToken)).body["here"]).toEqual([claim!.leaseId])
    // Another agent learns nothing about it, as for an id it never saw.
    expect((await locate([claim!.leaseId], otherToken)).body["notHere"]).toEqual([claim!.leaseId])
  })

  it("takes an agent's credential with Threads access, and only on the preview surface", async () => {
    expect((await locate(["thr_0123456789abcdef"])).status).toBe(401)
    const { token: noThreads } = await createToken({ scopes: ["documents:read"], agent: "router-test" })
    expect((await locate(["thr_0123456789abcdef"], noThreads)).status).toBe(403)
    const { token } = await createToken({ scopes: ["threads:read"], agent: "router-test" })
    expect((await locate([], token)).status).toBe(400)
    delete process.env["WORKTABLE_MCP_PREVIEW"]
    process.env["WORKTABLE_MCP_PREVIEW"] = "0"
    expect((await locate(["thr_0123456789abcdef"], token)).status).toBe(404)
  })

  it("on Cloud with routing on, answers only the gateway", async () => {
    process.env["WORKTABLE_MCP_PREVIEW"] = "0"
    process.env["WORKTABLE_HOSTED"] = "1"
    process.env["WORKTABLE_GATEWAY_SECRET"] = "gateway-secret-for-tests-0123456789abcdef"
    const ask = (headers: Record<string, string>) =>
      app.fetch(
        new Request("http://worktable.test/api/route/locate", {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify({ ids: ["thr_0123456789abcdef"] }),
        })
      )
    const gateway = { "x-worktable-gateway": "gateway-secret-for-tests-0123456789abcdef" }
    try {
      process.env["WORKTABLE_CLOUD_ROUTED"] = "0"
      expect((await ask(gateway)).status).toBe(404)
      process.env["WORKTABLE_CLOUD_ROUTED"] = "1"
      expect((await ask({ "x-worktable-gateway": "not-the-secret" })).status).toBe(404)
      // Past the gate, the agent's own credential decides, as at /api/mcp.
      expect((await ask(gateway)).status).toBe(401)
    } finally {
      for (const key of ["WORKTABLE_HOSTED", "WORKTABLE_GATEWAY_SECRET", "WORKTABLE_CLOUD_ROUTED"]) delete process.env[key]
    }
  })
})
