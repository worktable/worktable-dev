import { afterEach, beforeEach, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gunzipSync } from "node:zlib"
import { Hono } from "hono"
import * as decoding from "lib0/decoding"
import * as encoding from "lib0/encoding"
import * as syncProtocol from "y-protocols/sync"
import * as Y from "yjs"
import { setAppDirOverride } from "./app-storage.ts"
import { listAnnotations } from "./annotation-store.ts"
import { getWorkspaceCollaborationEpoch } from "./collaboration-epoch.ts"
import { resetPanelBuildForTests } from "./mcp/panel/page.ts"
import { panelPerson } from "./mcp/panel/person.ts"
import { endPanelSessions, listenForPanel } from "./mcp/panel/sockets.ts"
import { mcpRouter } from "./routes/mcp.ts"
import { docExists, getDocCollaborationCacheEpoch, readDoc, writeDoc, writeSpace } from "./store.ts"
import { createToken, verifyToken } from "./token-store.ts"
import { ensureWorkspaceManifest, setWorkspaceRootOverride } from "./workspace.ts"
import { yjsManager } from "./yjs-manager.ts"

// Worktable's pages in a chat app's panel. Each test speaks to the MCP route
// as a chat app does: the agent's sign-in, and what the app says it can show.

const UI = { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } }
const PANEL_TOOLS = [
  "worktable_panel_listen",
  "worktable_panel_load",
  "worktable_panel_save",
  "worktable_panel_type",
  "worktable_show",
]
const DOC = "/api/spaces/launch/docs/plan"

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "worktable-mcp-panel-"))
  setWorkspaceRootOverride(join(root, "workspace"))
  setAppDirOverride(join(root, "app"))
  await mkdir(join(root, "workspace"), { recursive: true })
  ensureWorkspaceManifest()
  await mkdir(join(root, "panel", "modules"), { recursive: true })
  await writeFile(join(root, "panel", "manifest.json"), JSON.stringify({ build: "b1", entry: "main.js", css: "main.css", modules: { "main.js": [] } }))
  await writeFile(join(root, "panel", "main.css"), "")
  await writeFile(join(root, "panel", "modules", "main.js"), "")
  process.env["WORKTABLE_PANEL_DIR"] = join(root, "panel")
  process.env["WORKTABLE_MCP_PREVIEW"] = "1"
  resetPanelBuildForTests()
  const now = new Date().toISOString()
  await writeSpace({ type: "worktable.space", version: 1, id: "launch", name: "Launch", createdAt: now, updatedAt: now, createdBy: "test", settings: {} })
  await writeDoc("launch", "plan", "# Plan\n\nThree weeks.", { lifetime: "durable" } as never)
})

afterEach(async () => {
  endPanelSessions()
  delete process.env["WORKTABLE_PANEL_DIR"]
  delete process.env["WORKTABLE_MCP_PREVIEW"]
  resetPanelBuildForTests()
  setWorkspaceRootOverride(null)
  setAppDirOverride(null)
  await rm(root, { recursive: true, force: true })
})

interface Reply {
  session: string | null
  // Read loosely, as an app would.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  result: Record<string, any>
}

/** A chat app signed in as one agent. */
async function app(scopes: string[] = ["*"], capabilities: object = { extensions: UI }) {
  const { token } = await createToken({ agent: "ChatGPT", scopes })
  const hono = new Hono().route("/mcp", mcpRouter)
  const post = async (method: string, params: object, headers: Record<string, string>): Promise<Reply> => {
    const response = await hono.fetch(
      new Request("http://127.0.0.1/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, ...headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      })
    )
    const text = await response.text()
    const data = text.split("\n").filter((line) => line.startsWith("data:")).at(-1)
    return { session: response.headers.get("mcp-session-id"), result: JSON.parse(data ? data.slice(5) : text).result }
  }
  const request = async (method: string, params: Record<string, unknown> = {}) =>
    (
      await post(
        method,
        {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientInfo": { name: "app", version: "1" },
            "io.modelcontextprotocol/clientCapabilities": capabilities,
          },
        },
        { "mcp-protocol-version": "2026-07-28", "mcp-method": method, ...(params.name ?? params.uri ? { "mcp-name": String(params.name ?? params.uri) } : {}) }
      )
    ).result
  const call = (name: string, args: object = {}) => request("tools/call", { name, arguments: args })
  const tools = async () => (await request("tools/list")).tools as { name: string; _meta?: { ui?: { visibility?: string[]; resourceUri?: string } } }[]
  const panelTools = async () => (await tools()).map(({ name }) => name).filter((name) => PANEL_TOOLS.includes(name)).sort()
  /** The panel itself, opened on the plan: its calls carry the key it was given. */
  const open = async () => {
    const shown = await call("worktable_show", { spaceId: "launch", path: "plan" })
    const { key } = shown._meta["worktable/panel"] as { key: string }
    const ask = async (name: string, args: object) => (await call(name, { key, ...args }))._meta["worktable/panel"]
    return {
      shown,
      key,
      load: (path: string) => ask("worktable_panel_load", { path }),
      save: (method: string, path: string, body?: object) => ask("worktable_panel_save", { method, path, ...(body ? { body: JSON.stringify(body), headers: { "content-type": "application/json" } } : {}) }),
      listen: (args: object) => ask("worktable_panel_listen", args),
      type: (args: object) => ask("worktable_panel_type", args),
    }
  }
  return { post, request, call, tools, panelTools, open }
}

it("offers the panel only on the preview surface, to an app that shows one", async () => {
  expect(await (await app()).panelTools()).toEqual(PANEL_TOOLS)
  expect((await (await app()).request("resources/read", { uri: "ui://worktable/panel" })).contents[0].mimeType).toBe("text/html;profile=mcp-app")
  // The tool, the list and the page itself name one address, and an address
  // an app kept from before still opens it.
  const chat = await app()
  const resourceUri = (await chat.tools()).find(({ name }) => name === "worktable_show")!._meta!.ui!.resourceUri!
  expect((await chat.request("resources/list")).resources.map(({ uri }: { uri: string }) => uri)).toContain(resourceUri)
  const page = async (uri: string) => (await chat.request("resources/read", { uri })).contents[0].text
  // Apps keep what they read at an address, so it follows the page's contents.
  expect(resourceUri).toMatch(/^ui:\/\/worktable\/panel\/[0-9a-f]{8}$/)
  expect(await page(resourceUri)).toBe(await page("ui://worktable/panel"))
  expect(await (await app(["*"], {})).panelTools()).toEqual([])

  // An app of an earlier revision says so once, and its session remembers it.
  const older = await app()
  const opening = (capabilities: object) => older.post("initialize", { protocolVersion: "2025-11-25", capabilities, clientInfo: { name: "app", version: "1" } }, {})
  const listed = async (session: string | null) =>
    ((await older.post("tools/list", {}, { "mcp-protocol-version": "2025-11-25", ...(session ? { "mcp-session-id": session } : {}) })).result.tools as { name: string }[]).some(({ name }) => name === "worktable_show")
  const { session } = await opening({ extensions: UI })
  expect(await listed(session)).toBe(true)
  expect((await opening({})).session).toBeNull()
  expect(await listed(null)).toBe(false)

  delete process.env["WORKTABLE_MCP_PREVIEW"]
  expect(await (await app()).panelTools()).toEqual([])
})

it("tells an agent to show a page it made, once and only where it can", async () => {
  const write = (docPath: string) => ({ spaceId: "launch", docPath, lifetime: "durable", content: "# New" })
  const chat = await app()
  expect((await chat.call("worktable_docs_write", write("new"))).structuredContent.notices).toContain('worktable_show {"spaceId":"launch","path":"new"}')
  const { revision, notices } = (await chat.call("worktable_docs_read", { spaceId: "launch", docPath: "new" })).structuredContent
  expect(notices).toContain("If the person asked to see this Doc")
  const edited = await chat.call("worktable_docs_write", { ...write("new"), content: "# Newer", expectedRevision: revision })
  expect(edited.isError).toBeFalsy()
  expect(JSON.stringify(edited)).not.toContain("worktable_show")
  // Cloud's router calls in an earlier revision, and says what the app shows.
  const routed = async (_meta: object) =>
    JSON.stringify((await chat.post("tools/call", { name: "worktable_docs_write", arguments: write(`routed-${Object.keys(_meta).length}`), _meta }, { "mcp-protocol-version": "2025-06-18" })).result)
  expect(await routed({ "io.modelcontextprotocol/clientCapabilities": { extensions: UI } })).toContain("worktable_show")
  expect(await routed({})).not.toContain("worktable_show")
  // A link to send the page through isn't a page yet.
  const link = await chat.call("worktable_html_write", { spaceId: "launch", name: "Later", lifetime: "durable", upload: true })
  expect(link.isError).toBeFalsy()
  expect(JSON.stringify(link)).not.toContain("worktable_show")
  expect(JSON.stringify(await (await app(["*"], {})).call("worktable_docs_write", write("other")))).not.toContain("worktable_show")
})

it("lets the panel's page call the panel's tools and no other", async () => {
  // Apps refuse a panel's call to a tool that isn't marked for it.
  for (const { name, _meta } of await (await app()).tools())
    expect([name, _meta?.ui?.visibility]).toEqual([name, [name.startsWith("worktable_panel_") ? "app" : "model"]])
})

it("keeps the panel's key from the model and refuses calls without it", async () => {
  const chat = await app()
  const panel = await chat.open()
  expect(JSON.stringify({ ...panel.shown, _meta: undefined })).not.toContain(panel.key)
  for (const key of ["", (await (await app()).open()).key]) {
    const refused = await chat.call("worktable_panel_load", { key, path: "/api/recent" })
    expect(refused.isError).toBe(true)
    expect(refused._meta?.["worktable/panel"]).toBeUndefined()
  }
})

it("sends everything a page opens with at once, in answers a phone's app can carry", async () => {
  // Too large for one answer even compressed.
  const main = Array.from({ length: 10 }, () => Buffer.from(crypto.getRandomValues(new Uint8Array(50_000))).toString("base64")).join("")
  await writeFile(join(root, "panel", "modules", "main.js"), main)
  await writeFile(join(root, "panel", "modules", "doc.js"), "the Doc page")
  await writeFile(join(root, "panel", "manifest.json"), JSON.stringify({ build: "b2", entry: "main.js", css: "main.css", modules: { "main.js": [], "doc.js": ["main.js"] }, renderers: { doc: "doc.js" } }))
  resetPanelBuildForTests()
  const panel = await (await app()).open()
  const start = panel.shown._meta["worktable/panel"]
  expect(start.code).toEqual({ app: 2, "chunk/doc.js": 1 })
  const code = async (name: string) => {
    const parts = await Promise.all(Array.from({ length: start.code[name] }, (_, part) => panel.load(`/panel/pack/${name}?part=${part}&build=b2`)))
    for (const part of parts) {
      expect(part).toMatchObject({ build: "b2", of: parts.length })
      expect(part.gzip.length).toBeLessThan(500_000)
    }
    return JSON.parse(gunzipSync(Buffer.concat(parts.map(({ gzip }) => Buffer.from(gzip, "base64")))).toString())
  }
  expect((await code("app")).chunks.find(({ name }: { name: string }) => name === "main.js").code).toBe(main)
  expect((await code("chunk/doc.js")).chunks).toEqual([{ name: "doc.js", code: "the Doc page" }])

  // The page's own questions come answered, and again once those have aged.
  const content = Object.keys(start.answers).find((address) => address.includes("/documents/content?"))!
  expect(start.answers[content].text).toContain("Three weeks.")
  await writeDoc("launch", "plan", "# Plan\n\nFour weeks.", { lifetime: "durable" } as never)
  // However long the page, it opens; its content then comes in parts.
  await writeDoc("launch", "long", `# Long\n\n${"Many weeks. ".repeat(60_000)}`, { lifetime: "durable" } as never)
  const long = await (await app()).call("worktable_show", { spaceId: "launch", path: "long" })
  expect(long.structuredContent.title).toBe("Long")
  expect(JSON.stringify(long).length).toBeLessThan(500_000)
  const first = await panel.load(`${DOC.replace("plan", "long")}`)
  expect(first.parts).toBeGreaterThan(1)

  const { answers } = await panel.load(start.again)
  expect(JSON.stringify(answers)).toContain("Four weeks.")
  expect(Object.keys(answers)).toContain("/api/workspace")
})

it("saves what the person does as theirs, and nothing the panel isn't for", async () => {
  const panel = await (await app()).open()
  expect((await panel.load("/api/spaces/launch/documents/page?path=plan")).status).toBe(200)
  const commented = await panel.save("POST", "/api/spaces/launch/annotations", { target: { type: "doc", docPath: "plan" }, category: "comment", body: "Still true?" })
  expect(commented.status).toBeLessThan(300)
  const [comment] = (await listAnnotations("launch")).annotations
  expect(comment!.author).toMatchObject({ type: "user" })

  for (const [method, path] of [
    ["DELETE", DOC],
    ["POST", `${DOC}/move`],
    ["POST", "/api/spaces/launch/widgets/x/records/move"],
    ["POST", "/api/spaces/launch/documents/move"],
    ["PUT", "/api/spaces/launch/docs/..%2f..%2f..%2fsystem/settings"],
    ["PUT", "/api/system/settings"],
    ["POST", "/api/tokens"],
    ["POST", "/api/shares"],
    ["POST", "//example.test/api/spaces/launch/annotations"],
  ] as const)
    expect([path, (await panel.save(method, path, {})).status]).toEqual([path, 403])
  for (const path of ["/api/tokens", "/api/system/logs", "/api/spaces/launch/docs/%2e%2e/%2e%2e/%2e%2e/tokens", "/panel/chunk/../manifest.json"])
    expect([path, (await panel.load(path))?.status ?? 403]).toEqual([path, 403])
  expect(await docExists("launch", "plan")).toBe(true)
})

it("never does more than its agent may", async () => {
  const panel = await (await app(["workspace:read", "documents:read", "docs:read", "annotations:read"])).open()
  expect((await panel.load(DOC)).status).toBe(200)
  expect((await panel.save("POST", "/api/spaces/launch/annotations", { target: { type: "doc", docPath: "plan" }, category: "comment", body: "Hi" })).status).toBe(403)
  expect((await panel.load("/api/spaces/launch/records")).status).toBe(403)
  const session = crypto.randomUUID()
  await panel.listen({ session, ack: null, open: [{ socket: "a", address: "/yjs/launch/plan" }] })
  expect(await panel.type({ session, socket: "a", frames: [Buffer.from([0, 2, 0]).toString("base64")] })).toEqual({ accepted: false })
  expect((await listAnnotations("launch")).total).toBe(0)

  // Each kind of page is offered for editing by the scope that saves it.
  const page = await (await app()).call("worktable_html_write", { spaceId: "launch", name: "Countdown", lifetime: "durable", html: "<h1>Soon</h1>" })
  const countdown = encodeURIComponent(page.structuredContent.htmlDoc.id)
  for (const scope of ["docs:write", "widgets:write", "records:write"]) {
    const other = await (await app(["workspace:read", "documents:read", "docs:read", "widgets:read", scope])).open()
    const read = async (path: string) => JSON.parse((await other.load(`/api/spaces/launch${path}`)).text)
    expect({
      "docs:write": (await read("/documents/page?path=plan")).page.capabilities.edit,
      "widgets:write": (await read(`/documents/page?path=${countdown}`)).page.capabilities.edit,
      "records:write": (await read("")).space.permissions.records,
    }).toEqual({ "docs:write": false, "widgets:write": false, "records:write": false, [scope]: true })
  }
})

it("stops telling a panel what its agent may no longer read", async () => {
  const identity = (await verifyToken((await createToken({ agent: "ChatGPT", scopes: ["*"] })).token))!
  const session = crypto.randomUUID()
  const listen = (scopes: string[], ack: number | null, open?: { socket: string; address: string }[]) =>
    listenForPanel(panelPerson({ ...identity, scopes })!, { session, ack, ...(open ? { open } : {}) }, { holdMs: 20 })
  const first = await listen(["*"], null, [{ socket: "a", address: "/ws?spaceId=launch" }])
  expect(first).toMatchObject({ frames: [{ type: "open" }, { type: "text" }] })
  const { seq } = first as { seq: number }
  expect(await listen(["*"], seq)).toEqual({ frames: [], seq })
  expect(await listen(["workspace:read", "docs:read"], seq)).toEqual({ ended: true })
})

const message = (write: (encoder: encoding.Encoder) => void) => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, 0)
  write(encoder)
  return Buffer.from(encoding.toUint8Array(encoder)).toString("base64")
}

it("carries a Doc's typing both ways and gives an answer again until it arrives", async () => {
  // Edited with the full editor, so it opens as a live room.
  await writeDoc("launch", "rich", [{ type: "paragraph", content: [{ type: "text", text: "Hello", styles: {} }] }] as never, { lifetime: "durable" } as never)
  const panel = await (await app()).open()
  const session = crypto.randomUUID()
  const doc = new Y.Doc()
  let ack: number | null = null
  const receive = async (open?: object[]) => {
    const answer = await panel.listen({ session, ack, ...(open ? { open } : {}) })
    for (const frame of answer.frames) {
      if (frame.type !== "bytes") continue
      const decoder = decoding.createDecoder(new Uint8Array(Buffer.from(frame.data, "base64")))
      if (decoding.readVarUint(decoder) === 0) syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, null)
    }
    return answer
  }
  const first = await receive([{ socket: "a", address: `/yjs/launch/rich?collaborationEpoch=${await getWorkspaceCollaborationEpoch()}&collaborationCacheEpoch=${await getDocCollaborationCacheEpoch("launch", "rich")}` }])
  expect(first.frames[0]).toEqual({ socket: "a", type: "open" })
  // Not acknowledged, so the same frames come again.
  expect((await receive()).frames.slice(0, first.frames.length)).toEqual(first.frames)
  ack = first.seq
  expect(await panel.type({ session, socket: "a", frames: [message((e) => syncProtocol.writeSyncStep1(e, doc))] })).toEqual({ accepted: true })
  await receive()
  const find = (node: Y.XmlFragment | Y.XmlElement): Y.XmlText | undefined => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) return child
      const inner = child instanceof Y.XmlElement ? find(child) : undefined
      if (inner) return inner
    }
  }
  const text = find(doc.getXmlFragment("document-store"))!
  const before = Y.encodeStateVector(doc)
  text.insert(text.length, " there")
  expect(await panel.type({ session, socket: "a", frames: [Buffer.from([43]).toString("base64"), message((e) => syncProtocol.writeUpdate(e, Y.encodeStateAsUpdate(doc, before)))] })).toEqual({ accepted: true })
  await yjsManager.flushPersist("launch", "rich")
  expect(JSON.stringify(await readDoc("launch", "rich"))).toContain("Hello there")

  // A panel the server no longer knows starts over instead of losing typing.
  endPanelSessions()
  expect(await panel.type({ session, socket: "a", frames: [message((e) => syncProtocol.writeSyncStep1(e, doc))] })).toEqual({ accepted: false })
  expect(await panel.listen({ session, ack })).toEqual({ ended: true })
})
