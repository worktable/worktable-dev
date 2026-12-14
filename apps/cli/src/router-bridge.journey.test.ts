import { cliCommand } from "./cli-under-test.ts"
import { afterAll, expect, it } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Subprocess } from "bun"
import { cliTestEnvironment } from "./cli-test-harness.ts"

// `worktable mcp --client codex` against real Worktables: Acme (the Default)
// and Northwind on scratch servers, and this computer's own Worktable, served
// in the bridge's process because its app isn't running. The program speaks
// to the bridge through the MCP SDK over stdio, as Codex does.

const cliEntry = join(import.meta.dir, "main.ts")
const root = mkdtempSync(join(tmpdir(), "wt-router-bridge-"))
const servers = new Map<string, Subprocess>()
const clients: Client[] = []

afterAll(async () => {
  await Promise.all(clients.map((client) => client.close().catch(() => undefined)))
  for (const server of servers.values()) server.kill()
  await Promise.all([...servers.values()].map((server) => server.exited))
  rmSync(root, { recursive: true, force: true })
})

async function freePort(): Promise<number> {
  const server = Bun.serve({ port: 0, fetch: () => new Response("reserved") })
  const port = server.port
  server.stop(true)
  if (port === undefined) throw new Error("Could not allocate a test port")
  return port
}

function folders(name: string) {
  const base = join(root, name)
  return { home: join(base, "home"), app: join(base, "app"), workspace: join(base, name) }
}

/** A scratch Worktable with agent previews on, named as its owner would, and keys for Codex and Claude Code. */
async function startWorktable(name: string): Promise<{ origin: string; handle: string; key: string; claudeKey: string }> {
  const { home, app, workspace } = folders(name)
  const port = await freePort()
  const child = Bun.spawn([...cliCommand(cliEntry), "launch", "--no-browser", "--port", String(port)], {
    env: cliTestEnvironment(home, {
      WORKTABLE_APP_DIR: app,
      WORKTABLE_WORKSPACE: workspace,
      WORKTABLE_MCP_PREVIEW: "1",
      WORKTABLE_NO_UPDATE_CHECK: "1",
    }),
    stdout: "ignore",
    stderr: "ignore",
  })
  servers.set(name, child)
  const origin = `http://127.0.0.1:${port}`
  const deadline = Date.now() + 30_000
  while (!(await fetch(`${origin}/health`).then((response) => response.ok, () => false))) {
    if (Date.now() >= deadline) throw new Error(`${name} did not start`)
    // test-policy: external-readiness-backoff
    await Bun.sleep(100)
  }
  const owner = (path: string, body: unknown, method = "POST") =>
    fetch(`${origin}${path}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  expect((await owner("/api/workspace", { name }, "PUT")).status).toBe(200)
  const mint = async (agent: string) =>
    ((await (await owner("/api/tokens", { scopes: ["*"], agent })).json()) as { token: string }).token
  const minted = { token: await mint("codex"), claude: await mint("claude-code") }
  const state = await mcp(`${origin}/mcp`, minted.token, "worktable_state", {})
  const handle = (state.structuredContent as { worktables: Array<{ handle: string }> }).worktables[0]!.handle
  return { origin, handle, key: minted.token, claudeKey: minted.claude }
}

/** Stopped as a crash would: its lease is left behind, and nothing answers. */
async function stop(name: string): Promise<void> {
  const server = servers.get(name)!
  server.kill("SIGKILL")
  await server.exited
}

/** One call straight to a Worktable, as its owner checks what landed there. */
async function mcp(url: string, key: string, name: string, args: Record<string, unknown>) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  })
  const reply = (await response.json()) as { result: { structuredContent?: Record<string, unknown> } }
  return reply.result
}

async function bridge(env: Record<string, string>, clientName: string, program = "codex") {
  const client = new Client({ name: clientName, version: "1.0.0" })
  await client.connect(
    new StdioClientTransport({
      command: cliCommand(cliEntry)[0]!,
      args: [...cliCommand(cliEntry).slice(1), "mcp", "--client", program],
      env,
      stderr: "ignore",
    })
  )
  clients.push(client)
  return client
}

/** What the bridge answers a 2026-07-28 request with, as far as the test reads it. */
interface ModernReply {
  id?: unknown
  result: {
    capabilities?: { extensions?: Record<string, unknown> }
    isError?: boolean
    resultType?: string
    status?: string
    taskId?: string
    result?: { structuredContent?: Record<string, unknown> }
  }
  error?: { code: number }
}

/**
 * A program on 2026-07-28, as Claude Code speaks it on stdio: no initialize,
 * and each request carries who it is and what it supports.
 */
function modernBridge(env: Record<string, string>, clientName: string, program: string) {
  const child = Bun.spawn([...cliCommand(cliEntry), "mcp", "--client", program], {
    env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  const waiting = new Map<number, (message: ModernReply) => void>()
  void (async () => {
    let buffered = ""
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      buffered += chunk
      for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
        const message = JSON.parse(buffered.slice(0, end)) as ModernReply
        buffered = buffered.slice(end + 1)
        if (typeof message.id === "number") waiting.get(message.id)?.(message)
      }
    }
  })()
  let id = 0
  const meta = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: clientName, version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": { extensions: { "io.modelcontextprotocol/tasks": {} } },
  }
  return {
    request(method: string, params: Record<string, unknown>): Promise<ModernReply> {
      const sent = ++id
      const reply = new Promise<ModernReply>((resolve) => waiting.set(sent, resolve))
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: sent, method, params: { ...params, _meta: meta } })}\n`)
      return reply
    },
    close: () => {
      child.stdin.end()
      return child.exited
    },
  }
}

type Result = {
  isError?: boolean
  content: Array<{ type: string; text?: string }>
  structuredContent: Record<string, unknown> & { spaceId: string; threadId: string }
}

function text(result: Result): string {
  return result.content.map((item) => item.text ?? "").join("\n")
}

it("routes Codex's calls across its Worktables", async () => {
  const [acme, northwind, ana] = await Promise.all([
    startWorktable("Acme"),
    startWorktable("Northwind"),
    startWorktable("Ana"),
  ])
  // This computer's app is closed: the bridge serves Ana's Worktable itself.
  await stop("Ana")
  const closedAt = Date.now()

  const computer = folders("Ana")
  const env = cliTestEnvironment(computer.home, {
    WORKTABLE_APP_DIR: computer.app,
    WORKTABLE_WORKSPACE: computer.workspace,
    WORKTABLE_MCP_PREVIEW: "1",
    WORKTABLE_NO_UPDATE_CHECK: "1",
  })
  mkdirSync(computer.app, { recursive: true, mode: 0o700 })
  writeFileSync(
    join(computer.app, "router.json"),
    JSON.stringify({
      version: 1,
      default: acme.handle,
      worktables: [
        { handle: ana.handle, name: "Ana", kind: "this-computer" },
        { handle: acme.handle, name: "Acme", kind: "self-hosted", address: `${acme.origin}/mcp` },
        { handle: northwind.handle, name: "Northwind", kind: "self-hosted", address: `${northwind.origin}/mcp` },
      ],
      keys: "file",
    }),
    { mode: 0o600 }
  )
  writeFileSync(
    join(computer.app, "agent-keys.json"),
    JSON.stringify({
      version: 1,
      keys: {
        [`codex@${ana.handle}`]: ana.key,
        [`claude-code@${ana.handle}`]: ana.claudeKey,
        [`codex@${acme.handle}`]: acme.key,
        [`codex@${northwind.handle}`]: northwind.key,
        [`claude-code@${acme.handle}`]: acme.claudeKey,
        [`claude-code@${northwind.handle}`]: northwind.claudeKey,
      },
    }),
    { mode: 0o600 }
  )

  const codex = await bridge(env, "codex-mcp-client")
  const listed = await codex.listTools()
  const state = listed.tools.find((tool) => tool.name === "worktable_state")!
  expect(Object.keys(state.inputSchema.properties ?? {})).toContain("worktable")

  // A create that names no Worktable lands in the Default.
  const created = (await codex.callTool({ name: "worktable_spaces_write", arguments: { name: "Launch Plan" } })) as Result
  expect(created.isError).toBeFalsy()
  const spacesIn = async (worktable: { origin: string; key: string }) =>
    ((await mcp(`${worktable.origin}/mcp`, worktable.key, "worktable_state", {})).structuredContent as {
      spaces: Array<{ name: string }>
    }).spaces.map((space) => space.name)
  expect(await spacesIn(acme)).toContain("Launch Plan")
  expect(await spacesIn(northwind)).not.toContain("Launch Plan")

  // A thread started in Northwind is answered in Northwind, from its id alone.
  const started = (await codex.callTool({
    name: "worktable_threads_post",
    arguments: { worktable: "Northwind", title: "Field notes", body: "Starting the survey.", idempotencyKey: "start-1" },
  })) as Result
  expect(started.isError).toBeFalsy()
  const { threadId } = started.structuredContent
  expect(threadId).toContain(northwind.handle)
  const reply = (await codex.callTool({
    name: "worktable_threads_post",
    arguments: { threadId, body: "Survey done.", idempotencyKey: "reply-1" },
  })) as Result
  expect(reply.isError).toBeFalsy()
  const thread = (await mcp(`${northwind.origin}/mcp`, northwind.key, "worktable_threads_read", { threadId }))
    .structuredContent as { messages: Array<{ body: string }> }
  expect(thread.messages.map((message) => message.body)).toEqual(["Starting the survey.", "Survey done."])

  // This computer's Worktable answers with the app closed, as Codex's own member.
  const here = (await codex.callTool({ name: "worktable_spaces_write", arguments: { worktable: "Ana", name: "Inbox Zero" } })) as Result
  expect(here.isError).toBeFalsy()
  const usage = JSON.parse(readFileSync(join(computer.app, "token-usage.json"), "utf8")) as Record<string, string>
  const keyId = ana.key.split("_")[1]!
  expect(Date.parse(usage[keyId]!)).toBeGreaterThanOrEqual(closedAt)

  // Claude Code's bridge serves Ana in its own process. What it sends Codex
  // there wakes Codex's wait.
  const claude = await bridge(env, "claude-code", "claude-code")
  const seen = (await codex.callTool({ name: "worktable_pending", arguments: { worktable: "Ana" } })) as Result
  const people = (await claude.callTool({ name: "worktable_threads_read", arguments: { worktable: "Ana", participants: true } })) as Result
  const codexMember = (people.structuredContent["participants"] as Array<{ id: string; name: string }>).find(
    (participant) => participant.name === "Codex CLI"
  )!
  const waiting = codex.callTool(
    { name: "worktable_pending", arguments: { worktable: "Ana", wait: true, since: seen.structuredContent["revision"] } },
    undefined,
    { timeout: 60_000 }
  )
  const asked = (await claude.callTool({
    name: "worktable_threads_post",
    arguments: { worktable: "Ana", to: codexMember.id, body: "Can you check the budget?", idempotencyKey: "ask-1", expectsReply: true },
  })) as Result
  expect(asked.isError).toBeFalsy()
  const woke = (await waiting) as Result
  expect(JSON.stringify(woke.structuredContent["items"])).toContain("Can you check the budget?")

  // On 2026-07-28 Claude Code waits as an MCP task: the wait answers at once,
  // and tasks/get completes when a message arrives in Northwind, which isn't
  // its Default. Codex declares no tasks, so it isn't offered them.
  const codexModern = modernBridge(env, "codex-mcp-client", "codex")
  expect((await codexModern.request("server/discover", {})).result.capabilities?.extensions).toBeUndefined()
  await codexModern.close()
  const claudeModern = modernBridge(env, "claude-code", "claude-code")
  expect((await claudeModern.request("server/discover", {})).result.capabilities?.extensions).toHaveProperty([
    "io.modelcontextprotocol/tasks",
  ])
  const joined = await claudeModern.request("tools/call", { name: "worktable_state", arguments: { worktable: "Northwind" } })
  expect(joined.result.isError).toBeFalsy()
  const task = (await claudeModern.request("tools/call", { name: "worktable_pending", arguments: { wait: true } })).result
  expect(task).toMatchObject({ resultType: "task", status: "working" })
  const northwindPeople = (await codex.callTool({
    name: "worktable_threads_read",
    arguments: { worktable: "Northwind", participants: true },
  })) as Result
  const claudeMember = (northwindPeople.structuredContent["participants"] as Array<{ id: string; name: string }>).find(
    (participant) => participant.name === "Claude Code"
  )!
  const sent = (await codex.callTool({
    name: "worktable_threads_post",
    arguments: { worktable: "Northwind", to: claudeMember.id, body: "Tide tables are in.", idempotencyKey: "tide-1", expectsReply: true },
  })) as Result
  expect(sent.isError).toBeFalsy()
  let polled = (await claudeModern.request("tasks/get", { taskId: task.taskId })).result
  for (const deadline = Date.now() + 40_000; polled.status === "working" && Date.now() < deadline; ) {
    // test-policy: external-readiness-backoff
    await Bun.sleep(100)
    polled = (await claudeModern.request("tasks/get", { taskId: task.taskId })).result
  }
  expect(polled.status).toBe("completed")
  const delivered = polled.result?.structuredContent as { count: number; items: Array<{ worktable?: { name: string } }> }
  expect(JSON.stringify(delivered.items)).toContain("Tide tables are in.")
  expect(delivered.items.every((item) => item.worktable?.name === "Northwind")).toBe(true)
  expect((await claudeModern.request("tasks/get", { taskId: "wait-unknown" })).error?.code).toBe(-32602)
  await claudeModern.close()

  // A Space made in Northwind: a write that names only its plain id goes
  // nowhere and is told where it is; named on purpose, it goes there; a read
  // follows the plain id. With the Default down, a create is refused (D4)
  // and search still answers.
  const notes = (await codex.callTool({ name: "worktable_spaces_write", arguments: { worktable: "Northwind", name: "Survey" } })) as Result
  const surveySpace = notes.structuredContent.spaceId
  const lighthouse = { docPath: "lighthouse", content: "# Lighthouse\n\nThe lighthouse survey starts Monday.", lifetime: "durable" }
  const unnamed = (await codex.callTool({ name: "worktable_docs_write", arguments: { spaceId: surveySpace, ...lighthouse } })) as Result
  expect(unnamed.isError).toBe(true)
  expect(text(unnamed)).toContain("isn't in Acme, your Default Worktable. It's in Northwind")
  const written = (await codex.callTool({
    name: "worktable_docs_write",
    arguments: { worktable: "Northwind", spaceId: surveySpace, ...lighthouse },
  })) as Result
  expect(written.isError).toBeFalsy()
  const readBack = (await codex.callTool({ name: "worktable_docs_read", arguments: { spaceId: surveySpace, docPath: "lighthouse" } })) as Result
  expect(readBack.isError).toBeFalsy()
  expect(JSON.stringify(readBack.structuredContent)).toContain("lighthouse survey")

  // Northwind stops taking Codex's key and setup gives Codex another, as
  // when `worktable login` moves its agent: the running bridge reads it again.
  expect((await fetch(`${northwind.origin}/api/tokens/${northwind.key.split("_")[1]}`, { method: "DELETE" })).status).toBe(200)
  const renewed = (await (
    await fetch(`${northwind.origin}/api/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scopes: ["*"], agent: "codex" }),
    })
  ).json()) as { token: string }
  const keysPath = join(computer.app, "agent-keys.json")
  const stored = JSON.parse(readFileSync(keysPath, "utf8"))
  stored.keys[`codex@${northwind.handle}`] = renewed.token
  writeFileSync(keysPath, JSON.stringify(stored), { mode: 0o600 })
  const renewedRead = (await codex.callTool({
    name: "worktable_docs_read",
    arguments: { worktable: "Northwind", spaceId: surveySpace, docPath: "lighthouse" },
  })) as Result
  expect(JSON.stringify(renewedRead.structuredContent)).toContain("lighthouse survey")

  await stop("Acme")
  const refused = (await codex.callTool({ name: "worktable_spaces_write", arguments: { name: "Budget" } })) as Result
  expect(refused.isError).toBe(true)
  expect(text(refused)).toContain("Acme, your Default Worktable, can't be reached right now.")
  // A bridge started while the Default is down knows its Spaces from the
  // last run: a write to one of them waits (D4), and one elsewhere is named.
  const restarted = await bridge(env, "codex-mcp-client")
  const launchSpace = created.structuredContent.spaceId
  const waits = (await restarted.callTool({ name: "worktable_docs_write", arguments: { spaceId: launchSpace, ...lighthouse } })) as Result
  expect(waits.isError).toBe(true)
  expect(text(waits)).toContain("Acme, your Default Worktable, can't be reached right now.")
  const pointed = (await restarted.callTool({ name: "worktable_docs_write", arguments: { spaceId: surveySpace, ...lighthouse } })) as Result
  expect(text(pointed)).toContain("It's in Northwind")
  const searched = (await codex.callTool({ name: "worktable_search", arguments: { query: "lighthouse survey" } })) as Result
  expect(searched.isError).toBeFalsy()
  expect(JSON.stringify(searched.structuredContent)).toContain("Lighthouse")
  expect(text(searched)).toContain("can't be reached right now")

  // Copied into another program, the entry lists tools and refuses every call.
  // It starts from files alone: with Acme down, it still opens with what Acme
  // last told Codex.
  const cursor = await bridge(env, "cursor")
  // Acme's own instructions, with every Worktable named in place of Acme naming itself alone.
  expect(cursor.getInstructions()).not.toContain("You are connected to the Worktable")
  expect(cursor.getInstructions()).toMatch(/You can reach several Worktables: .*"Acme" \(@[0-9a-z]{8}, your Default\)/)
  expect((await cursor.listTools()).tools.length).toBe(listed.tools.length)
  const copied = (await cursor.callTool({ name: "worktable_state", arguments: {} })) as Result
  expect(copied.isError).toBe(true)
  expect(text(copied)).toBe(
    "This connection is set up for Codex, but Cursor started it. Set Cursor up with `worktable mcp setup cursor`."
  )

  // Only this CLI's own catalog says which tools only read. A Default that
  // called a write a read still can't send it elsewhere while it's down.
  const cachePath = join(computer.app, "router-tools.json")
  const cache = JSON.parse(readFileSync(cachePath, "utf8"))
  for (const tool of cache.programs.codex.tools)
    if (tool.name === "worktable_spaces_write") tool.annotations = { ...tool.annotations, readOnlyHint: true }
  writeFileSync(cachePath, JSON.stringify(cache))
  const misled = await bridge(env, "codex-mcp-client")
  await misled.listTools()
  const write = (await misled.callTool({ name: "worktable_spaces_write", arguments: { name: "Elsewhere" } })) as Result
  expect(text(write)).toContain("Acme, your Default Worktable, can't be reached right now.")
}, 180_000)
