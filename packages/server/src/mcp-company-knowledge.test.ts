import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  decodeCompanyKnowledgeId,
  encodeCompanyKnowledgeId,
} from "./mcp/company-knowledge.ts"
import { dispatchOperation } from "./mcp/dispatcher.ts"
import { createWorktableMcpServer } from "./mcp/server.ts"
import { invalidateSearchIndex } from "./search-index.ts"
import { writeDoc } from "./store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"

let workspaceDir: string
const openClients: Client[] = []

beforeEach(async () => {
  workspaceDir = mkdtempSync(join(tmpdir(), "worktable-company-knowledge-"))
  setWorkspaceRootOverride(workspaceDir)
  ensureWorkspaceManifest()
  mkdirSync(join(workspaceDir, "spaces"), { recursive: true })
  invalidateSearchIndex()
  await dispatchOperation("spaces.create", { name: "Product" })
  await writeDoc(
    "product",
    "research/überblick",
    "# Launch Research\n\nThe cobalt launch depends on the Atlas partner."
  )
  await dispatchOperation("html.create", { lifetime: "durable",
    spaceId: "product",
    id: "dashboards/launch",
    name: "Launch dashboard",
    html: "<main><h1>Launch status</h1><p>The heliograph signal is ready.</p><script>runtimephantom</script></main>",
  })
})

afterEach(async () => {
  await Promise.all(openClients.splice(0).map((client) => client.close()))
  setWorkspaceRootOverride(null)
  invalidateSearchIndex()
  if (existsSync(workspaceDir)) {
    rmSync(workspaceDir, { recursive: true, force: true })
  }
})

async function connectedClient(scopes: string[]): Promise<Client> {
  const server = createWorktableMcpServer({
    version: "test",
    scopes,
    urlOrigin: "https://app.worktable.cloud",
  })
  const client = new Client({ name: "company-knowledge-test", version: "1" })
  openClients.push(client)
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair()
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ])
  return client
}

describe("ChatGPT Company Knowledge tools", () => {
  it("enforces the fetched item's scope and names the missing access", async () => {
    const client = await connectedClient(["records:read"])
    const id = encodeCompanyKnowledgeId({
      kind: "doc",
      spaceId: "product",
      docPath: "research/überblick",
    })
    const result = await client.callTool({
      name: "fetch",
      arguments: { id },
    })

    expect(result.isError).toBe(true)
    expect(JSON.stringify(result.content)).toContain(
      "fetch needs Read Only access"
    )
    expect(result._meta?.["mcp/www_authenticate"]).toBeUndefined()

    const common = await client.callTool({
      name: "fetch",
      arguments: {
        id: encodeCompanyKnowledgeId({
          kind: "document",
          spaceId: "product",
          path: "dashboards/launch",
        }),
      },
    })
    expect(common.isError).toBe(true)
    expect(JSON.stringify(common.content)).toContain("Read Only")

    // An id made by hand can't name a path outside the Space.
    const unsafe = { kind: "doc", spaceId: "product", docPath: "../../secret" }
    const id64 = Buffer.from(JSON.stringify(unsafe)).toString("base64url")
    expect(() => decodeCompanyKnowledgeId(`wt1.${id64}`)).toThrow()
  })
})
