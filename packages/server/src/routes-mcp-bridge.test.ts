import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import { setAppDirOverride } from "./app-storage.ts"
import { MCP_MODERN_PROTOCOL_VERSIONS } from "./mcp/surface.ts"
import { resolveParticipant } from "./participant-store.ts"
import { mcpRouter } from "./routes/mcp.ts"
import { drainActivity } from "./activity-log.ts"
import { createAnnotation } from "./annotation-store.ts"
import { pendingList } from "./pending-list.ts"
import { writeDoc, writeSpace } from "./store.ts"
import { createToken, verifyToken } from "./token-store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

let workspaceDir: string
let appDir: string
beforeEach(async () => {
  workspaceDir = await mkdtemp(join(tmpdir(), "worktable-mcp-bridge-ws-"))
  appDir = await mkdtemp(join(tmpdir(), "worktable-mcp-bridge-app-"))
  setWorkspaceRootOverride(workspaceDir)
  setAppDirOverride(appDir)
  ensureWorkspaceManifest()
  const now = new Date().toISOString()
  await writeSpace({
    type: "worktable.space",
    version: 1,
    id: "connected-agents",
    name: "Connected Agents",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  })
})

afterEach(async () => {
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await Promise.all([
    rm(workspaceDir, { recursive: true, force: true }),
    rm(appDir, { recursive: true, force: true }),
  ])
})

// A 2026-07-28 client carries its version and capabilities in every request's
// _meta, mirrored in headers, instead of opening with initialize. The same
// endpoint serves both eras while the modern one is on.

const MODERN_META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "modern", version: "1" },
  "io.modelcontextprotocol/clientCapabilities": {},
}

interface JsonRpcReply {
  result?: Record<string, unknown>
  error?: { code: number; data?: Record<string, unknown> }
}

async function modernPost(
  method: string,
  params: Record<string, unknown> = {},
  {
    version = "2026-07-28",
    mcpName = params.name ?? params.taskId,
    token,
    capabilities = {},
  }: {
    version?: string
    mcpName?: unknown
    token?: string
    capabilities?: Record<string, unknown>
  } = {}
): Promise<{ status: number; reply: JsonRpcReply }> {
  const app = new Hono()
  app.route("/mcp", mcpRouter)
  const response = await app.fetch(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": version,
        "mcp-method": method,
        ...(typeof mcpName === "string" ? { "mcp-name": mcpName } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            ...MODERN_META,
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": capabilities,
          },
        },
      }),
    })
  )
  return {
    status: response.status,
    reply: (await response.json()) as JsonRpcReply,
  }
}

describe("MCP 2026-07-28 beside the legacy revisions", () => {
  it("answers a wait with what the agent hasn't seen, then with what arrives", async () => {
    const { token } = await createToken({ scopes: ["*"], agent: "claude-code" })
    const { participant } = await resolveParticipant(
      (await verifyToken(token))!
    )
    await writeDoc("connected-agents", "plan", "# Plan\n\nShip it.\n")
    const comment = (body: string, docPath = "plan") =>
      createAnnotation("connected-agents", {
        target: { type: "doc", docPath },
        category: "comment",
        body,
        author: { type: "user", id: "user", name: "Karo" },
        to: [{ id: participant.id, kind: "agent", name: participant.name }],
      })
    await pendingList()
    await comment("Sent before the wait started.")
    const tasks = { extensions: { "io.modelcontextprotocol/tasks": {} } }
    const wait = (request: Record<string, unknown>) =>
      modernPost(
        "tools/call",
        {
          name: "worktable_pending",
          arguments: { wait: true, ...request },
        },
        { token, capabilities: tasks }
      )
    const poll = (taskId: string) =>
      modernPost("tasks/get", { taskId }, { token, capabilities: tasks })

    const discover = await modernPost("server/discover", {}, { token })
    expect(discover.reply.result).toMatchObject({
      supportedVersions: [...MCP_MODERN_PROTOCOL_VERSIONS],
      capabilities: { extensions: { "io.modelcontextprotocol/tasks": {} } },
    })
    type Read = {
      revision: number
      items: Array<{ excerpt: string }>
    }
    const excerpts = (read: Read) => read.items.map((item) => item.excerpt)
    // A wait that starts answers at once with what the agent hasn't seen.
    const first = await wait({ scope: { spaceId: "connected-agents" } })
    expect(excerpts(first.reply.result?.structuredContent as Read)).toEqual([
      "Sent before the wait started.",
    ])
    const started = await wait({ scope: { spaceId: "connected-agents" } })
    expect(started.reply.result).toMatchObject({
      resultType: "task",
      status: "working",
      ttlMs: null,
    })
    const taskId = started.reply.result?.taskId as string
    // An earlier client asking through worktable_discover gets the same task.
    const earlier = await modernPost(
      "tools/call",
      {
        name: "worktable_discover",
        arguments: { request: { action: "pending", wait: true } },
      },
      { token, capabilities: tasks }
    )
    expect(earlier.reply.result).toMatchObject({
      resultType: "task",
      status: "working",
    })
    expect((await poll(taskId)).reply.result).toMatchObject({
      status: "working",
    })

    await comment("Arrived while waiting.")
    const done = (await poll(taskId)).reply.result as {
      status: string
      result: { structuredContent: Read }
    }
    expect(done.status).toBe("completed")
    const read = done.result.structuredContent
    expect(read.items.map((item) => item.excerpt)).toEqual([
      "Arrived while waiting.",
    ])
    // A poll repeated after a lost answer gets the same items again, though
    // the first answer marked them shown.
    expect((await poll(taskId)).reply.result).toMatchObject({
      status: "completed",
      result: { structuredContent: { items: read.items } },
    })

    // Without the tasks extension the same call waits in place, bounded. One
    // that starts without since, after something arrived between waits,
    // still gets it.
    await comment("Sent between waits.")
    const between = (
      await modernPost(
        "tools/call",
        { name: "worktable_pending", arguments: { wait: true } },
        { token }
      )
    ).reply.result?.structuredContent as Read
    expect(excerpts(between)).toEqual(["Sent between waits."])
    const held = modernPost(
      "tools/call",
      {
        name: "worktable_discover",
        arguments: {
          request: { action: "pending", wait: true, since: between.revision },
        },
      },
      { token }
    )
    await comment("Arrived during a held wait.")
    const heldRead = (await held).reply.result?.structuredContent as Read
    expect(heldRead.items.map((item) => item.excerpt)).toEqual([
      "Arrived during a held wait.",
    ])

    // A wait from before lost state names a revision the list never gave:
    // it reads from the start, every open unheld item in scope, never silence.
    await modernPost("tasks/cancel", { taskId }, { token, capabilities: tasks })
    await comment("Arrived after the list forgot.")
    const forgotten = (await wait({ since: 999 })).reply.result?.taskId as string
    const recovered = (await poll(forgotten)).reply.result as {
      status: string
      result: { structuredContent: Read }
    }
    expect(recovered.status).toBe("completed")
    expect(
      recovered.result.structuredContent.items.map((item) => item.excerpt)
    ).toEqual([
      "Sent before the wait started.",
      "Sent between waits.",
      "Arrived during a held wait.",
      "Arrived while waiting.",
      "Arrived after the list forgot.",
    ])
    // That answer marked all five shown; a repeated poll still gets them.
    expect((await poll(forgotten)).reply.result).toMatchObject({
      status: "completed",
      result: {
        structuredContent: { items: recovered.result.structuredContent.items },
      },
    })
    await drainActivity()
  })
})

// Each MCP client names itself when it connects. Worktable keeps, per agent
// credential, the first client and each one since, so work done through a
// copied key can later be shown under the program that did it.
