import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { SpaceFile } from "@worktable/types"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setGrepTimeLimitForTests } from "./doc-markdown-projection.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { writeSpace } from "./store.ts"
import {
  ensureWorkspaceManifest,
  setWorkspaceRootOverride,
} from "./workspace.ts"

const spaceId = "lines"
let root = ""
let client: Client | null = null

function space(): SpaceFile {
  const now = new Date().toISOString()
  return {
    type: "worktable.space",
    version: 1,
    id: spaceId,
    name: "Lines",
    createdAt: now,
    updatedAt: now,
    createdBy: "test",
    settings: {},
  }
}

async function connect(scopes: string[]): Promise<Client> {
  const server = createWorktableMcpServer({ version: "test", scopes })
  client = new Client({ name: "doc-lines-test", version: "1" })
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ])
  return client
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-mcp-doc-lines-"))
  setWorkspaceRootOverride(root)
  ensureWorkspaceManifest()
  invalidateSearchIndex()
  await writeSpace(space())
})

afterEach(async () => {
  await client?.close()
  client = null
  setWorkspaceRootOverride(null)
  invalidateSearchIndex()
  await rm(root, { recursive: true, force: true })
})

describe("line-addressed Doc reads", () => {
  type GrepMatch = {
    spaceId: string
    docPath: string
    revision: string
    line: number
    text: string
    before: string[]
    after: string[]
    lineTruncated?: true
  }

  async function call(
    connected: Client,
    name: string,
    request: Record<string, unknown>
  ) {
    const result = await connected.callTool({ name, arguments: { request } })
    const message = (result.content as Array<{ text?: string }>)
      .map((part) => part.text ?? "")
      .join("\n")
    return {
      isError: result.isError === true,
      message,
      data: (result.structuredContent ?? {}) as Record<string, unknown>,
    }
  }

  it("bounds grep time and response size", async () => {
    const docs = join(root, "spaces", spaceId, "docs")
    await mkdir(docs, { recursive: true })
    await writeFile(join(docs, "runaway.md"), `${"a".repeat(10_000)}\n`)
    await writeFile(join(docs, "wide.md"), `needle ${"w".repeat(50_000)}\n`)
    await writeFile(
      join(docs, "many.md"),
      Array.from({ length: 200 }, () => `pin ${"p".repeat(1_500)}`).join("\n")
    )
    const connected = await connect(["docs:read"])
    const grep = (request: Record<string, unknown>) =>
      call(connected, "worktable_docs_read", { action: "grep", spaceId, ...request })

    // A backtracking regex is stopped at the limit while the server keeps running.
    setGrepTimeLimitForTests(500)
    try {
      let lastTick = performance.now()
      let longestPause = 0
      const ticker = setInterval(() => {
        const now = performance.now()
        longestPause = Math.max(longestPause, now - lastTick)
        lastTick = now
      }, 10)
      const started = performance.now()
      const runaway = await grep({ pattern: "^a*a*a*a*a*a*ab$", regex: true })
      const elapsed = performance.now() - started
      clearInterval(ticker)
      expect(runaway.isError).toBe(true)
      expect(runaway.message).toContain("grep stopped after 0.5 seconds")
      expect(elapsed).toBeLessThan(3_000)
      expect(longestPause).toBeLessThan(250)
    } finally {
      setGrepTimeLimitForTests(null)
    }
    const recovered = await grep({ pattern: "^needle", regex: true })
    expect(recovered.data).toMatchObject({ total: 1 })

    const wide = (recovered.data.matches as GrepMatch[])[0]
    expect(wide.lineTruncated).toBe(true)
    expect(wide.text.length).toBeLessThan(2_100)
    expect(wide.text.startsWith("needle www")).toBe(true)

    const many = await grep({ pattern: "pin", maxResults: 500 })
    const returned = many.data.matches as GrepMatch[]
    expect(many.data).toMatchObject({ total: 200, truncated: true })
    expect(returned.length).toBeGreaterThan(0)
    expect(returned.length).toBeLessThan(200)
    expect(JSON.stringify(returned).length).toBeLessThan(150_000)
  })
})
