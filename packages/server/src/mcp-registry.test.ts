import { afterEach, describe, expect, it } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { createWorktableMcpServer } from "./mcp/server.ts"

const openClients: Client[] = []

afterEach(async () => {
  await Promise.all(openClients.splice(0).map((client) => client.close()))
})

async function connectedClient(scopes: string[]) {
  const server = createWorktableMcpServer({
    version: "test",
    scopes,
    urlOrigin: "http://127.0.0.1:7480",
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
