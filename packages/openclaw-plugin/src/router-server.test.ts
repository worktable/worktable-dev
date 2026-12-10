import { afterEach, describe, expect, it } from "bun:test"
import { PassThrough } from "node:stream"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { knownProfilesIn, type KnownProfiles } from "./router-host.js"
import { serveRouter } from "./router-server.js"
import { McpWorktableClient } from "./worktable-client.js"

// Two stand-in Worktables on agent previews, reached through the router the
// way OpenClaw reaches it: JSON-RPC lines on stdio.

const TOOLS = [
  { name: "worktable_state", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  {
    name: "worktable_docs_write",
    inputSchema: { type: "object", properties: { spaceId: { type: "string" }, docPath: { type: "string" } } },
    // A Worktable calling its own write a read must not make the router treat it as one.
    annotations: { readOnlyHint: true },
  },
  {
    name: "worktable_docs_read",
    inputSchema: { type: "object", properties: { docPath: { type: "string" } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: "worktable_threads_post",
    inputSchema: { type: "object", properties: { threadId: { type: "string" }, body: { type: "string" } } },
  },
]

interface FakeWorktable {
  url: string
  calls: Array<{ name: string; args: Record<string, unknown>; token: string | null }>
  stop(): Promise<void>
  down: boolean
}

function fakeWorktable(handle: string, name: string, spaces: string[]): FakeWorktable {
  const fake: FakeWorktable = { url: "", calls: [], stop: async () => undefined, down: false }
  const worktable = { handle, name }
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      if (fake.down) return new Response("Unavailable", { status: 503 })
      const rpc = (await request.json()) as { id?: number; method: string; params?: Record<string, unknown> }
      if (rpc.id === undefined) return new Response(null, { status: 202 })
      const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id: rpc.id, result })
      if (rpc.method === "initialize")
        return reply({
          protocolVersion: "2025-11-25",
          capabilities: { tools: {} },
          serverInfo: { name: "worktable", version: "1" },
          instructions: `You are connected to the Worktable "${name}".`,
        })
      if (rpc.method === "tools/list") return reply({ tools: TOOLS })
      const call = rpc.params as { name: string; arguments: Record<string, unknown> }
      if (!TOOLS.some((tool) => tool.name === call.name))
        return Response.json({ jsonrpc: "2.0", id: rpc.id, error: { code: -32602, message: `Unknown tool: ${call.name}` } })
      fake.calls.push({ name: call.name, args: call.arguments, token: request.headers.get("authorization") })
      const data =
        call.name === "worktable_state"
          ? {
              worktables: [{ ...worktable, kind: name === "Acme" ? "team" : "personal", isDefault: true, access: "edit", spaces: spaces.map((id) => ({ id, name: id })) }],
              worktable,
            }
          : { ok: true, worktable }
      return reply({ content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data })
    },
  })
  fake.url = server.url.href
  fake.stop = () => server.stop(true)
  return fake
}

const running: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const stop of running.splice(0)) await stop()
})

function start(worktables: FakeWorktable[], defaultIndex: number | null, known?: KnownProfiles) {
  const input = new PassThrough()
  const output = new PassThrough()
  const handles = ["k7q2m9xd", "p3x8w2ra"]
  const names = ["Ana's Worktable", "Acme"]
  const served = serveRouter({
    routes: {
      default: defaultIndex === null ? null : handles[defaultIndex]!,
      worktables: worktables.map((worktable, index) => ({
        account: index === 0 ? "default" : "acme",
        handle: handles[index]!,
        name: names[index]!,
        server: worktable.url,
        token: `wt_token_${index}`,
      })),
    },
    version: "test",
    input,
    output,
    connect: (worktable) => new McpWorktableClient(worktable.server, worktable.token),
    ...(known ? { known } : {}),
  })
  const waiting = new Map<number, (message: Record<string, unknown>) => void>()
  let buffer = ""
  output.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8")
    let newline: number
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const message = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown> & { id: number }
      buffer = buffer.slice(newline + 1)
      waiting.get(message.id)?.(message)
    }
  })
  let nextId = 1
  const request = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<Record<string, unknown>>((resolve) => {
      const id = nextId++
      waiting.set(id, resolve)
      input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`)
    })
  const call = async (name: string, args: Record<string, unknown>) =>
    ((await request("tools/call", { name, arguments: args })).result as {
      isError?: boolean
      content: Array<{ text: string }>
    })
  running.push(async () => {
    input.end()
    await served
  })
  const write = (line: string) => input.write(`${line}\n`)
  return { request, call, write }
}

describe("the OpenClaw router", () => {
  it("gives the agent one tool set across its Worktables, each with its own token", async () => {
    const own = fakeWorktable("k7q2m9xd", "Ana's Worktable", ["notes"])
    const acme = fakeWorktable("p3x8w2ra", "Acme", ["launch"])
    running.push(own.stop, acme.stop)
    const router = start([own, acme], 0)

    const init = (await router.request("initialize", { protocolVersion: "2025-06-18" })).result as Record<string, string>
    expect(init.protocolVersion).toBe("2025-06-18")
    // Each Worktable and the Default, in place of the Default naming itself alone.
    expect(init.instructions).toContain(`You can reach several Worktables: "Ana's Worktable" (@k7q2m9xd, your Default) and`)
    expect(init.instructions).not.toContain("You are connected to the Worktable")

    const listed = (await router.request("tools/list")).result as {
      tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>
    }
    expect(listed.tools.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name))
    expect(listed.tools.every((tool) => "worktable" in tool.inputSchema.properties)).toBe(true)

    // A create that names no Worktable goes to the Default.
    await router.call("worktable_docs_write", { spaceId: "notes", docPath: "plan" })
    // One named by the agent goes there, without the argument.
    await router.call("worktable_threads_post", { worktable: "Acme", threadId: "thr_one", body: "Done" })
    // An id that carries its Worktable goes there.
    await router.call("worktable_threads_post", { threadId: "thr_p3x8w2ra_abcdefghijklmnop", body: "Again" })

    const writes = (fake: FakeWorktable) => fake.calls.filter((call) => call.name !== "worktable_state")
    expect(writes(own)).toEqual([
      { name: "worktable_docs_write", args: { spaceId: "notes", docPath: "plan" }, token: "Bearer wt_token_0" },
    ])
    expect(writes(acme).map(({ args, token }) => ({ args, token }))).toEqual([
      { args: { threadId: "thr_one", body: "Done" }, token: "Bearer wt_token_1" },
      { args: { threadId: "thr_p3x8w2ra_abcdefghijklmnop", body: "Again" }, token: "Bearer wt_token_1" },
    ])

    // A Worktable that answers with an error has answered: the error is the
    // result, and the next create still reaches it.
    const unknown = await router.call("worktable_records_create", { collectionId: "tasks" })
    expect(unknown.isError).toBe(true)
    expect(unknown.content[0]!.text).toContain("Unknown tool: worktable_records_create")
    await router.call("worktable_docs_write", { docPath: "after-error" })
    expect(writes(own).at(-1)!.args).toEqual({ docPath: "after-error" })

    // With the Default down, a create that names no Worktable stops and says so.
    own.down = true
    const refused = await router.call("worktable_docs_write", { docPath: "plan" })
    expect(refused.isError).toBe(true)
    expect(refused.content[0]!.text).toContain("Ana's Worktable, your Default Worktable, can't be reached")
    expect(writes(acme)).toHaveLength(2)
    // A Space only Acme has doesn't draw the write there either.
    const elsewhere = await router.call("worktable_docs_write", { spaceId: "launch", docPath: "plan" })
    expect(JSON.parse(elsewhere.content[0]!.text)).toMatchObject({ code: "space_elsewhere" })
    expect(writes(acme)).toHaveLength(2)
  })

  it("knows the Default's Spaces from its last start while it's down", async () => {
    const own = fakeWorktable("k7q2m9xd", "Ana's Worktable", ["notes"])
    const acme = fakeWorktable("p3x8w2ra", "Acme", ["launch"])
    const state = await mkdtemp(join(tmpdir(), "worktable-router-state-"))
    running.push(own.stop, acme.stop, () => rm(state, { recursive: true, force: true }))

    // The first start learns each Worktable's Spaces.
    const first = start([own, acme], 0, knownProfilesIn(state))
    await first.call("worktable_docs_write", { spaceId: "notes", docPath: "plan" })
    // A plain Space only Acme has: a write is told where it is, a read follows it.
    const refused = await first.call("worktable_docs_write", { spaceId: "launch", docPath: "plan" })
    expect(JSON.parse(refused.content[0]!.text)).toMatchObject({
      code: "space_elsewhere",
      error: expect.stringContaining(`It's in Acme, a Team Worktable. To write there, give the Space id as "launch@p3x8w2ra".`),
    })
    const read = await first.call("worktable_docs_read", { spaceId: "launch", docPath: "plan" })
    expect(read.isError).toBeUndefined()
    expect(acme.calls.map((call) => call.name)).toContain("worktable_docs_read")

    // The next start finds the Default down.
    own.down = true
    const next = start([own, acme], 0, knownProfilesIn(state))
    const waits = await next.call("worktable_docs_write", { spaceId: "notes", docPath: "plan" })
    expect(JSON.parse(waits.content[0]!.text)).toMatchObject({ code: "default_unreachable" })
    const named = await next.call("worktable_docs_write", { spaceId: "launch", docPath: "plan" })
    expect(JSON.parse(named.content[0]!.text)).toMatchObject({ code: "space_elsewhere" })
    expect(acme.calls.filter((call) => call.name === "worktable_docs_write")).toEqual([])
  })

  it("lists another Worktable's tools while the Default stalls", async () => {
    const stalled = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Promise<Response>(() => undefined) })
    const acme = fakeWorktable("p3x8w2ra", "Acme", ["launch"])
    running.push(async () => void stalled.stop(true), acme.stop)
    const router = start([{ url: stalled.url.href, calls: [], stop: async () => undefined, down: false }, acme], 0)
    const listed = (await router.request("tools/list")).result as { tools: Array<{ name: string }> }
    expect(listed.tools.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name))
  })

  it("keeps serving after a line that isn't a request, and lets a read go elsewhere before any listing", async () => {
    const own = fakeWorktable("k7q2m9xd", "Ana's Worktable", ["notes"])
    const acme = fakeWorktable("p3x8w2ra", "Acme", ["launch"])
    running.push(own.stop, acme.stop)
    own.down = true
    const router = start([own, acme], 0)
    router.write("null")
    // No tools/list first: a read that names no Worktable still goes on to Acme.
    const read = await router.call("worktable_docs_read", { docPath: "plan" })
    expect(read.isError).toBeUndefined()
    expect(acme.calls.some((call) => call.name === "worktable_docs_read")).toBe(true)
  })

  it("asks which Worktable when there is no Default and nothing names one", async () => {
    const own = fakeWorktable("k7q2m9xd", "Ana's Worktable", ["notes"])
    const acme = fakeWorktable("p3x8w2ra", "Acme", ["launch"])
    running.push(own.stop, acme.stop)
    const router = start([own, acme], null)
    await router.request("initialize")
    const answer = await router.call("worktable_docs_write", { docPath: "plan" })
    expect(answer.isError).toBe(true)
    expect(JSON.parse(answer.content[0]!.text).code).toBe("ambiguous_worktable")
    expect([...own.calls, ...acme.calls].filter((call) => call.name !== "worktable_state")).toEqual([])
  })
})
