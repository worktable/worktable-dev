import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Hono } from "hono"
import type { SpaceFile } from "@worktable/types"

import { setAppDirOverride } from "./app-storage.ts"
import { docUrlToSendInChat } from "./mcp/chat-links.ts"
import { mcpRouter } from "./routes/mcp.ts"
import { invalidateServerSettingsCache } from "./settings-store.ts"
import { writeSpace } from "./store.ts"
import { createToken } from "./token-store.ts"
import { setWorkspaceRootOverride } from "./workspace.ts"

const ENV_KEYS = [
  "HOST",
  "PORT",
  "WORKTABLE_PUBLIC_URL",
  "WORKTABLE_RESOURCE_URL",
  "WORKTABLE_REQUIRE_AUTH",
  "WORKTABLE_MCP_TOKEN",
  "WORKTABLE_HOSTED",
] as const

let tempDir: string
let savedEnv: Record<string, string | undefined>
let app: Hono

function makeSpace(id: string): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id,
    name: id,
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<Record<string, unknown>> {
  const response = await app.fetch(
    // This suite exercises the compatibility path of a local Worktable. Keep
    // the synthetic request on a literal loopback URL so it matches the
    // production trust boundary: bare MCP is never accepted for a non-loopback
    // request host, even when the in-memory Hono app has no real socket.
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    })
  )
  const envelope = (await response.json()) as {
    error?: { message?: string }
    result?: {
      isError?: boolean
      content?: Array<{ type: string; text?: string }>
      structuredContent?: Record<string, unknown>
    }
  }
  expect(response.status).toBe(200)
  expect(envelope.error).toBeUndefined()
  expect(envelope.result?.isError).not.toBe(true)
  const text = envelope.result?.content?.find(
    (item) => item.type === "text"
  )?.text
  if (!text) throw new Error(`Missing text result for ${name}`)
  const parsed = JSON.parse(text) as Record<string, unknown>
  expect(envelope.result?.structuredContent).toEqual(parsed)
  return parsed
}

beforeEach(async () => {
  savedEnv = {}
  for (const key of ENV_KEYS) {
    savedEnv[key] = process.env[key]
    delete process.env[key]
  }
  tempDir = mkdtempSync(join(tmpdir(), "worktable-mcp-chat-links-"))
  setAppDirOverride(join(tempDir, "app"))
  setWorkspaceRootOverride(join(tempDir, "workspace"))
  invalidateServerSettingsCache()
  await writeSpace(makeSpace("shared-space"))
  app = new Hono()
  app.route("/mcp", mcpRouter)
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
  setAppDirOverride(null)
  setWorkspaceRootOverride(null)
  invalidateServerSettingsCache()
  rmSync(tempDir, { recursive: true, force: true })
})

describe("MCP URLs to send in chat", () => {
  it("links to the hosted address, not the internal one", async () => {
    process.env["WORKTABLE_RESOURCE_URL"] =
      "https://tenant.example.test/api/mcp"
    const written = await callTool("worktable_docs_write", {
      request: {
        action: "write",
        lifetime: "durable",
        spaceId: "shared-space",
        docPath: "hosted/result",
        content: "# Hosted",
      },
    })
    expect(written["urlToSendInChat"]).toBe(
      "https://tenant.example.test/spaces/shared-space/documents/hosted/result"
    )
  })

  it("links to the address the agent reached, whatever the Doc is called", async () => {
    // A proxied request is never trusted as the local owner, so it carries a token.
    const { token } = await createToken({ scopes: ["*"] })
    const proxyHeaders = {
      Authorization: `Bearer ${token}`,
      "X-Forwarded-Proto": "https",
      "X-Forwarded-Host": "worktable.example.test",
    }
    const docPath = "Research & plans/α #1"

    const written = await callTool(
      "worktable_docs_write",
      {
        request: {
          action: "write",
          lifetime: "durable",
          spaceId: "shared-space",
          docPath,
          content: "# Research",
        },
      },
      proxyHeaders
    )
    expect(written["docPath"]).toBe(docPath)
    expect(written["urlToSendInChat"]).toBe(
      "https://worktable.example.test/spaces/shared-space/documents/Research%20%26%20plans/%CE%B1%20%231"
    )

    const read = await callTool(
      "worktable_docs_read",
      {
        request: { action: "read", spaceId: "shared-space", docPath },
      },
      proxyHeaders
    )
    expect(read["urlToSendInChat"]).toBe(written["urlToSendInChat"])
  })

  it("opens Cloud links in their own Worktable", () => {
    process.env["WORKTABLE_HOSTED"] = "1"
    process.env["WORKTABLE_RESOURCE_URL"] =
      "https://cloud.example.test/api/mcp/w/ws_team_1"
    expect(
      docUrlToSendInChat("https://cloud.example.test", "plans", "launch")
    ).toBe("https://cloud.example.test/t/ws_team_1/spaces/plans/documents/launch")
  })
})
