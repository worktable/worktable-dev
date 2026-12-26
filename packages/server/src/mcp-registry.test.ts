import { afterEach, describe, expect, it } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

const openClients: Client[] = []

afterEach(async () => {
  await Promise.all(openClients.splice(0).map((client) => client.close()))
})

async function listToolsOnWire(): Promise<
  Array<{
    name: string
    securitySchemes?: unknown
    _meta?: Record<string, unknown>
  }>
> {
  const server = createWorktableMcpServer({ version: "wire-test" })
  const client = new Client({ name: "wire-registry-test", version: "1" })
  openClients.push(client)
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  let wireTools: Array<{
    name: string
    securitySchemes?: unknown
    _meta?: Record<string, unknown>
  }> = []
  const mutableTransport = serverTransport as unknown as {
    send: (message: unknown, options?: unknown) => Promise<void>
  }
  const originalSend = mutableTransport.send.bind(mutableTransport)
  mutableTransport.send = async (message, options) => {
    const result = (message as { result?: { tools?: unknown } }).result
    if (Array.isArray(result?.tools)) {
      wireTools = result.tools as typeof wireTools
    }
    await originalSend(message, options)
  }
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ])
  await client.listTools()
  return wireTools
}

async function connectedClient(
  scopes: string[],
  surface?: "released" | "preview"
) {
  const server = createWorktableMcpServer({
    version: "test",
    scopes,
    urlOrigin: "http://127.0.0.1:7480",
    surface,
  })
  const client = new Client({ name: "call-test", version: "1" })
  openClients.push(client)
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ])
  return client
}

describe("consolidated MCP registry", () => {
  it("publishes OAuth schemes in current and compatibility wire fields", async () => {
    const tools = await listToolsOnWire()
    for (const tool of tools) {
      expect(tool.securitySchemes).toEqual(tool._meta?.securitySchemes)
      expect(tool.securitySchemes).toEqual([{ type: "oauth2", scopes: [] }])
    }
  })

  it("enforces the scope of the operation a call resolves to", async () => {
    const client = await connectedClient(["docs:read"])
    const denied = await client.callTool({
      name: "worktable_docs_write",
      arguments: { spaceId: "s", docPath: "d", content: "# D" },
    })
    expect(denied.isError).toBe(true)
    expect(JSON.stringify(denied.content)).toContain("needs Edit access")
  })
})

describe("released tool surface", () => {
  it("names the Worktable on both surfaces and omits owner names on Teams", async () => {
    const root = mkdtempSync(join(tmpdir(), "worktable-mcp-name-"))
    const manifest = join(root, "worktable.workspace.json")
    setWorkspaceRootOverride(root)
    try {
      const real = ensureWorkspaceManifest()
      writeFileSync(manifest, JSON.stringify({ ...real, name: "Studio Notes" }))
      const instructions = async (surface?: "preview") => {
        const server = createWorktableMcpServer({ version: "test", surface })
        const client = new Client({ name: "instructions-test", version: "1" })
        openClients.push(client)
        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair()
        await Promise.all([
          server.connect(serverTransport),
          client.connect(clientTransport),
        ])
        return client.getInstructions() ?? ""
      }
      expect(await instructions("preview")).toStartWith(
        'You are connected to the Worktable "Studio Notes".\n\n'
      )
      expect(await instructions()).toContain("Studio Notes")
      // A rename shows on the next connection.
      writeFileSync(manifest, JSON.stringify({ ...real, name: "Field Notes" }))
      utimesSync(manifest, new Date(), new Date(Date.now() + 5_000))
      expect(await instructions("preview")).toContain('"Field Notes"')
      // On a team Worktable the owner's name for it doesn't reach members'
      // agents as instructions.
      writeFileSync(
        manifest,
        JSON.stringify({ ...real, name: "Field Notes", teamAccessRequired: true })
      )
      utimesSync(manifest, new Date(), new Date(Date.now() + 10_000))
      expect(await instructions("preview")).not.toContain("Field Notes")
    } finally {
      setWorkspaceRootOverride(null)
      rmSync(root, { recursive: true, force: true })
    }
  })
})
