import { describe, expect, it } from "bun:test"
import { decodeCursor, encodeCursor } from "./cursor.ts"
import type { WorktableEntry } from "./directory.ts"
import { createRouter, type RouterHost } from "./router.ts"
import { NoAnswerInTime, WorktableRefused, type ToolResult } from "./tool.ts"
import { panelContents } from "./panel-page.ts"
import { withToolCallers } from "./panel.ts"

// A result id as a released Worktable makes it: its target, without the Worktable.
const SAME_ID = `wt1.${btoa(JSON.stringify({ kind: "doc", spaceId: "general", docPath: "plan" })).replace(/=+$/, "")}`
const ANA = "k7q2m9xd"
const ACME = "p3x8w2ra"
const NORTHWIND = "n4w9r2tb"

function ok(data: Record<string, unknown>): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data }
}

interface Item {
  itemId: string
  revision: number
  at: string
  shown: boolean
}

/**
 * One fake Worktable: search answers after `delay`, pending keeps items by
 * revision and marks what a notices answer returns as shown, as the server
 * does, and claims hand out its waiting deliveries one at a time.
 */
class FakeWorktable {
  up = true
  /** Answers, and turns the agent away. */
  refuses = false
  /** Takes calls and never answers them. */
  silent = false
  /** Answers like a released Worktable, whose results don't name it. */
  released = false
  /** Spaces it has that the directory doesn't list yet; with any, a read of a Space it lacks fails. */
  newSpaces: string[] | undefined
  stallLocate = false
  delay = 0
  /** How long an answer takes to arrive after its items were marked shown. */
  answerDelay = 0
  searchError = false
  meta?: Record<string, unknown>
  revision = 0
  items: Item[] = []
  deliveries: string[] = []
  calls: Array<{ name: string; args: Record<string, unknown> }> = []
  threads = new Set<string>()
  private waiting = new Set<() => void>()
  private answered: Array<() => void> = []

  readonly entry: WorktableEntry
  constructor(entry: WorktableEntry) {
    this.entry = entry
  }

  add(itemId: string) {
    this.revision += 1
    this.items.push({ itemId, revision: this.revision, at: new Date(Date.now() + this.revision).toISOString(), shown: false })
    for (const wake of this.waiting) wake()
  }

  /** Resolves when this Worktable next sends a pending answer. */
  nextAnswer(): Promise<void> {
    return new Promise((resolve) => this.answered.push(resolve))
  }

  async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    if (!this.up) throw new Error("connection refused")
    if (this.refuses) throw new WorktableRefused()
    this.calls.push({ name, args })
    if (this.silent) throw new NoAnswerInTime()
    if (this.delay) await sleep(this.delay, signal)
    const spaceId = args["spaceId"]
    if (this.newSpaces && typeof spaceId === "string" && ![...this.entry.spaces.map((space) => space.id), ...this.newSpaces].includes(spaceId))
      return { isError: true, content: [{ type: "text", text: `No Space ${spaceId} here.` }] }
    if (this.released && name !== "worktable_search") return ok({ answeredBy: this.entry.name })
    const worktable = { handle: this.entry.handle, name: this.entry.name }
    if (name === "worktable_search") {
      if (this.searchError) return { isError: true, content: [{ type: "text", text: "Searching needs Search access." }] }
      return ok({ results: [1, 2].map((rank) => ({ spaceId: "general", type: "doc", title: `${this.entry.name} ${rank}`, score: 1 })), worktable })
    }
    // Released Worktables' result ids don't say where they're from.
    if (name === "search") return ok({ results: [{ id: SAME_ID, title: this.entry.name, url: "https://example.com" }] })
    if (name === "worktable_pending") return this.pending(args, signal)
    if (name === "worktable_delivery_claim") {
      const messageId = this.deliveries.shift()
      // Like the server, a claim without waitSeconds waits its longest for one.
      if (!messageId && args["waitSeconds"] !== 0) await sleep(2_000, signal)
      return ok({ delivery: messageId ? { messageId, leaseId: `lease-${messageId}` } : null, worktable })
    }
    return { ...ok({ answeredBy: this.entry.name, worktable }), ...(this.meta ? { _meta: this.meta } : {}) }
  }

  private async pending(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    const since = args["since"] as number | undefined
    const select = () =>
      this.items.filter((item) =>
        since === undefined || args["undelivered"] === true ? !item.shown : item.revision > since
      )
    if (args["wait"] === true && select().length === 0) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          this.waiting.delete(wake)
          resolve()
        }
        this.waiting.add(wake)
        signal.addEventListener("abort", () => {
          this.waiting.delete(wake)
          reject(signal.reason)
        })
        setTimeout(wake, 300)
      })
    }
    const items = select()
    for (const item of items) item.shown = true
    if (this.answerDelay) await sleep(this.answerDelay, signal)
    for (const done of this.answered.splice(0)) done()
    return ok({
      revision: this.revision,
      count: items.length,
      items: items.map(({ itemId, revision, at }) => ({ itemId, revision, at })),
    })
  }
}

/** One turn of the event loop, for promise chains already under way to finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener("abort", () => {
      clearTimeout(timer)
      reject(signal.reason)
    })
  })
}

function entry(handle: string, name: string, isDefault = false): WorktableEntry {
  return {
    handle,
    name,
    kind: isDefault ? "personal" : "team",
    access: "edit",
    spaces: [{ id: "general", name: "General" }],
    isDefault,
    available: true,
  }
}

function setup(options: { searchBudgetMs?: number; locateBudgetMs?: number; chooseDefaultAt?: string } = {}) {
  const worktables = {
    ana: new FakeWorktable(entry(ANA, "Ana's Worktable", true)),
    acme: new FakeWorktable(entry(ACME, "Acme")),
    northwind: new FakeWorktable(entry(NORTHWIND, "Northwind")),
  }
  const all = Object.values(worktables)
  const at = (handle: string) => all.find((worktable) => worktable.entry.handle === handle)!
  let inFlightClaims = 0
  let mostClaimsAtOnce = 0
  const locates: string[][] = []
  const host: RouterHost = {
    directory: async () => ({
      worktables: all.map((worktable) => worktable.entry),
      ...(options.chooseDefaultAt ? { chooseDefaultAt: options.chooseDefaultAt } : {}),
    }),
    call: async (handle, name, args, signal) => {
      if (name !== "worktable_delivery_claim") return at(handle).call(name, args, signal)
      inFlightClaims += 1
      mostClaimsAtOnce = Math.max(mostClaimsAtOnce, inFlightClaims)
      try {
        return await at(handle).call(name, args, signal)
      } finally {
        inFlightClaims -= 1
      }
    },
    locate: async (handle, ids, signal) => {
      locates.push(ids)
      const worktable = at(handle)
      if (worktable.stallLocate) await sleep(60_000, signal)
      return worktable.up ? { here: ids.filter((id) => worktable.threads.has(id)) } : null
    },
  }
  const router = createRouter(host, options)
  router.listTools([
    { name: "worktable_docs_read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    { name: "worktable_docs_write", inputSchema: { type: "object" } },
  ])
  const call = (name: string, args: Record<string, unknown> = {}, signal = new AbortController().signal) =>
    router.callTool(name, args, signal)
  return { ...worktables, call, router, claims: () => mostClaimsAtOnce, locates }
}

const data = (result: ToolResult) => result.structuredContent as Record<string, unknown>
const text = (result: ToolResult) => result.content.map((item) => item.text ?? "").join("\n")
const error = (result: ToolResult) => JSON.parse(result.content[0]!.text!) as { code: string; error: string }

describe("a router across three Worktables", () => {
  it("answers a search without the Worktable that's late, and says so", async () => {
    const { ana, call } = setup({ searchBudgetMs: 100 })
    ana.delay = 2_000
    const started = Date.now()
    const result = await call("worktable_search", { query: "plan" })
    expect(Date.now() - started).toBeLessThan(1_000)
    // Interleaved by each Worktable's own rank, each naming its Worktable.
    expect((data(result)["results"] as Array<{ title: string; worktable: { name: string } }>).map((item) => [item.title, item.worktable.name])).toEqual([
      ["Acme 1", "Acme"],
      ["Northwind 1", "Northwind"],
      ["Acme 2", "Acme"],
      ["Northwind 2", "Northwind"],
    ])
    expect(text(result)).toContain(`Ana's Worktable (@${ANA}, your Default) can't be reached right now`)
    // In the data too, which is all some clients show the agent.
    expect(data(result)["notices"]).toContain(`Ana's Worktable (@${ANA}, your Default) can't be reached right now`)
    // Slow isn't down: new work still goes to the Default.
    ana.delay = 0
    expect(data(await call("worktable_docs_write", { docPath: "plan", content: "x" }))).toMatchObject({ answeredBy: "Ana's Worktable" })
  })

  it("waits for the first Worktable to answer a search when none answers in time", async () => {
    const { ana, acme, northwind, call } = setup({ searchBudgetMs: 100 })
    ana.delay = 5_000
    acme.delay = 300
    northwind.delay = 5_000
    const started = Date.now()
    const result = await call("worktable_search", { query: "plan" })
    expect(Date.now() - started).toBeLessThan(2_000)
    expect((data(result)["results"] as Array<{ title: string }>).map((item) => item.title)).toEqual(["Acme 1", "Acme 2"])
    expect(text(result)).toContain(`Ana's Worktable (@${ANA}, your Default), Northwind (@${NORTHWIND}) can't be reached right now`)
  })

  it("keeps one search's limit and names a Worktable whose search failed", async () => {
    const { northwind, call } = setup()
    northwind.searchError = true
    const result = await call("worktable_search", { query: "plan", maxResults: 3 })
    expect(data(result)).toMatchObject({ truncated: true })
    expect((data(result)["results"] as Array<{ title: string }>).map((item) => item.title)).toEqual([
      "Ana's Worktable 1",
      "Acme 1",
      "Ana's Worktable 2",
    ])
    expect(text(result)).toContain(`Northwind (@${NORTHWIND}) couldn't search: Searching needs Search access.`)
  })

  it("keeps reading and searching with the Default offline, and never creates without it", async () => {
    const { ana, acme, call } = setup()
    ana.up = false
    const created = await call("worktable_docs_write", { docPath: "plan", content: "x" })
    expect(created.isError).toBe(true)
    expect(error(created)).toMatchObject({
      code: "default_unreachable",
      error: expect.stringContaining("Ana's Worktable, your Default Worktable, can't be reached right now."),
    })
    expect([ana, acme].flatMap((worktable) => worktable.calls.filter((made) => made.name === "worktable_docs_write"))).toEqual([])

    const read = await call("worktable_docs_read", { docPath: "plan" })
    expect(data(read)).toMatchObject({ answeredBy: "Acme" })
    const searched = await call("worktable_search", { query: "plan" })
    expect((data(searched)["results"] as unknown[]).length).toBe(4)
    const named = await call("worktable_docs_write", { docPath: "plan", content: "x", worktable: "Acme" })
    expect(data(named)).toMatchObject({ answeredBy: "Acme" })
    expect(acme.calls.at(-1)!.args).not.toHaveProperty("worktable")
  })

  it("asks where new work goes without a Default, and says where to choose one", async () => {
    const { ana, acme, call } = setup({ chooseDefaultAt: "https://cloud.example/gateway/agents" })
    ana.entry.isDefault = false
    const asked = await call("worktable_docs_write", { docPath: "plan", content: "x" })
    expect(asked.isError).toBe(true)
    expect(error(asked)).toMatchObject({
      code: "ambiguous_worktable",
      error:
        `You don't have a Default Worktable, so this could go in any of yours: Ana's Worktable (@${ANA}), Acme (@${ACME}), Northwind (@${NORTHWIND}). ` +
        "Ask the person which one, then name it with the worktable argument. " +
        "They can choose a Default at https://cloud.example/gateway/agents so new things go there.",
    })
    // Reads and named writes go on.
    expect(data(await call("worktable_docs_read", { docPath: "plan" }))).toMatchObject({ answeredBy: "Acme" })
    expect(data(await call("worktable_docs_write", { docPath: "plan", content: "x", worktable: "Acme" }))).toMatchObject({ answeredBy: "Acme" })
    expect(acme.calls.filter((made) => made.name === "worktable_docs_write")).toHaveLength(1)
  })

  it("writes to a plain Space only in the Default, and reads it wherever it is", async () => {
    const { ana, acme, northwind, call } = setup()
    acme.entry.spaces.push({ id: "sales", name: "Sales" })
    const writes = () =>
      [ana, acme, northwind].flatMap((worktable) =>
        worktable.calls.filter((made) => made.name === "worktable_docs_write").map(() => worktable.entry.name)
      )

    // In the Default: the write goes there.
    expect(data(await call("worktable_docs_write", { spaceId: "general", docPath: "plan" }))).toMatchObject({
      answeredBy: "Ana's Worktable",
    })
    // Only in Acme, a Team Worktable: the write goes nowhere, and says where the Space is.
    const refused = await call("worktable_docs_write", { spaceId: "sales", docPath: "plan" })
    expect(error(refused)).toMatchObject({
      code: "space_elsewhere",
      error: expect.stringContaining(`It's in Acme, a Team Worktable. To write there, give the Space id as "sales@${ACME}".`),
    })
    expect(writes()).toEqual(["Ana's Worktable"])
    // What it says to give works, with or without a worktable argument.
    expect(data(await call("worktable_docs_write", { spaceId: `sales@${ACME}`, docPath: "plan" }))).toMatchObject({ answeredBy: "Acme" })
    // As the plain id it is there, which a released Worktable reads too.
    expect(acme.calls.pop()!.args).toMatchObject({ spaceId: "sales" })
    // A read follows the same Space to Acme.
    expect(data(await call("worktable_docs_read", { spaceId: "sales", docPath: "plan" }))).toMatchObject({ answeredBy: "Acme" })
    // Named on purpose, the write goes to Acme.
    expect(data(await call("worktable_docs_write", { spaceId: "sales", docPath: "plan", worktable: "Acme" }))).toMatchObject({
      answeredBy: "Acme",
    })

    // With the Default down, its last known Spaces still decide: a Space it
    // had waits for it (D4), one it didn't is named, and nothing goes elsewhere.
    ana.up = false
    expect(error(await call("worktable_docs_write", { spaceId: "general", docPath: "plan" }))).toMatchObject({
      code: "default_unreachable",
      error: expect.stringContaining("Ana's Worktable, your Default Worktable, can't be reached right now."),
    })
    expect(error(await call("worktable_docs_write", { spaceId: "sales", docPath: "plan" }))).toMatchObject({ code: "space_elsewhere" })
    expect(writes()).toEqual(["Ana's Worktable", "Acme"])
  })

  it("says a change that went unanswered may have been made, and reads on elsewhere", async () => {
    const { ana, acme, northwind, call } = setup()
    ana.silent = true
    const write = await call("worktable_docs_write", { docPath: "plan", content: "x" })
    expect(error(write)).toMatchObject({
      code: "outcome_unknown",
      error: "Ana's Worktable, your Default Worktable, didn't answer in time, so this may have been done. Check whether it was before you try again.",
    })
    expect(ana.calls.map((made) => made.name)).toEqual(["worktable_docs_write"])
    expect(data(await call("worktable_docs_read", { docPath: "plan" }))).toMatchObject({ answeredBy: "Acme" })
    // A claim that may have taken a lease stops there, so it never takes a second.
    acme.silent = true
    northwind.deliveries.push("msg-northwind")
    expect(error(await call("worktable_delivery_claim", {}))).toMatchObject({ code: "outcome_unknown" })
    expect(northwind.deliveries).toEqual(["msg-northwind"])
  })

  it("tells a Worktable that turned the agent away from one it can't reach", async () => {
    const { ana, acme, call } = setup()
    ana.refuses = true
    const refused = {
      code: "worktable_refused",
      error: "Ana's Worktable, your Default Worktable, didn't accept this agent's sign-in, so trying again won't help.",
    }
    expect(error(await call("worktable_docs_write", { docPath: "plan", content: "x" }))).toEqual(refused)
    // While it counts as down, the router answers for it the same way.
    expect(error(await call("worktable_docs_write", { docPath: "plan", content: "x" }))).toEqual(refused)
    // Reads go on elsewhere, and a search names it.
    expect(data(await call("worktable_docs_read", { docPath: "plan" }))).toMatchObject({ answeredBy: "Acme" })
    expect(text(await call("worktable_search", { query: "plan" }))).toContain(
      `Ana's Worktable (@${ANA}, your Default) didn't accept this agent's sign-in, so these results leave it out.`
    )
    acme.refuses = true
    expect(error(await call("worktable_docs_write", { docPath: "plan", worktable: "Acme" }))).toMatchObject({
      code: "worktable_refused",
      error: `Acme (@${ACME}) didn't accept this agent's sign-in, so trying again won't help.`,
    })
  })

  it("treats a Worktable the host saw miss as unreachable, even after it answered", async () => {
    const { call, router } = setup()
    expect(data(await call("worktable_docs_write", { docPath: "plan", content: "x" }))).toMatchObject({ answeredBy: "Ana's Worktable" })
    router.noteUnreachable(ANA)
    expect(error(await call("worktable_docs_write", { docPath: "plan", content: "x" }))).toMatchObject({ code: "default_unreachable" })
  })

  it("finds a Space no Worktable lists yet for a read", async () => {
    const { ana, acme, northwind, call } = setup()
    ana.newSpaces = []
    acme.newSpaces = []
    northwind.newSpaces = ["fresh"]
    expect(data(await call("worktable_docs_read", { spaceId: "fresh", docPath: "plan" }))).toMatchObject({ answeredBy: "Northwind" })
    // Nowhere at all: the Default's own answer.
    expect(text(await call("worktable_docs_read", { spaceId: "nowhere", docPath: "plan" }))).toBe("No Space nowhere here.")
  })

  it("names the Worktable in a released result's data, where its schema allows", async () => {
    const { acme, call, router } = setup()
    acme.released = true
    router.listTools([
      { name: "worktable_docs_read", inputSchema: { type: "object" }, outputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
      { name: "worktable_docs_write", inputSchema: { type: "object" }, outputSchema: { type: "object", additionalProperties: false } },
    ])
    const read = await call("worktable_docs_read", { worktable: "Acme", docPath: "plan" })
    expect(data(read)).toEqual({ answeredBy: "Acme", worktable: { handle: ACME, name: "Acme" } })
    expect(text(read)).toContain(`From the Worktable "Acme" (@${ACME}).`)
    // A closed schema gets the line only.
    const write = await call("worktable_docs_write", { worktable: "Acme", docPath: "plan" })
    expect(data(write)).toEqual({ answeredBy: "Acme" })
    expect(text(write)).toContain(`From the Worktable "Acme" (@${ACME}).`)
  })

  it("sends a panel's calls to the Worktable it shows and keeps what only the panel reads", async () => {
    const { acme, call } = setup()
    acme.meta = { "worktable/panel": { key: "k" } }
    const shown = await call("worktable_show", { spaceId: `general@${ACME}`, path: "plan" })
    expect(shown._meta).toEqual(acme.meta)
    expect(data(shown)["worktable"]).toEqual({ handle: ACME, name: "Acme" })
    await call("worktable_panel_save", { worktable: `@${ACME}`, key: "k" })
    expect(acme.calls.at(-1)).toEqual({ name: "worktable_panel_save", args: { key: "k" } })
  })

  it("lets a panel call only the panel's tools, whatever the Default says", () => {
    const { router } = setup()
    const open = { ui: { visibility: ["model", "app"] }, kept: true }
    const listed = router.listTools([
      { name: "worktable_show", inputSchema: { type: "object" }, _meta: { ui: { ...open.ui, resourceUri: "ui://worktable/panel" } } },
      { name: "worktable_docs_write", inputSchema: { type: "object" }, _meta: open },
      { name: "worktable_panel_load", inputSchema: { type: "object" } },
    ])
    expect(listed.map((tool) => (tool as { _meta?: unknown })._meta)).toEqual([
      { ui: { resourceUri: "ui://worktable/panel", visibility: ["model"] } },
      { ui: { visibility: ["model"] }, kept: true },
      { ui: { visibility: ["app"] } },
    ])
    // A router that serves the page itself says where, whatever release answered.
    const { uri } = panelContents().contents[0]!
    expect(withToolCallers(listed, uri).map((tool) => (tool as { _meta?: unknown })._meta)[0]).toEqual({
      ui: { resourceUri: uri, visibility: ["model"] },
      "openai/outputTemplate": uri,
    })
  })

  it("hands back a pending answer that never reached the agent on its next wait", async () => {
    const { acme, call } = setup()
    const start = data(await call("worktable_pending", {}))
    expect(start).toMatchObject({ count: 0 })

    const waiting = call("worktable_pending", { wait: true, since: start["revision"] })
    setTimeout(() => acme.add("comment-1"), 20)
    const answer = data(await waiting)
    expect(answer).toMatchObject({ count: 1, items: [{ itemId: "comment-1", worktable: { handle: ACME } }] })
    expect(answer["revision"]).not.toBe(start["revision"])

    // That answer was lost on its way: the agent waits again from where it was.
    const again = data(await call("worktable_pending", { wait: true, since: start["revision"] }))
    expect(again).toMatchObject({ count: 1, items: [{ itemId: "comment-1" }] })
    // From the answer it did get, nothing is new.
    const after = data(await call("worktable_pending", { wait: true, since: answer["revision"] }))
    expect(after).toMatchObject({ count: 0 })
  })

  it("claims from one Worktable at a time, the Default first, and stops at the first delivery", async () => {
    const { ana, acme, northwind, call, claims } = setup()
    ana.deliveries.push("msg-ana")
    acme.deliveries.push("msg-acme")
    northwind.deliveries.push("msg-northwind")
    expect(data(await call("worktable_delivery_claim", {}))).toMatchObject({ delivery: { messageId: "msg-ana" } })
    expect([acme.calls, northwind.calls]).toEqual([[], []])

    // The Default has nothing left: the claim moves on without waiting there.
    const started = Date.now()
    expect(data(await call("worktable_delivery_claim", {}))).toMatchObject({ delivery: { messageId: "msg-acme" } })
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(northwind.calls).toEqual([])
    ana.up = false
    expect(data(await call("worktable_delivery_claim", {}))).toMatchObject({ delivery: { messageId: "msg-northwind" } })
    expect(claims()).toBe(1)
  })

  it("loses nothing a Worktable marked shown while a first wait was cut short", async () => {
    const { acme, northwind, call } = setup()
    acme.add("comment-acme")
    northwind.add("comment-northwind")
    acme.answerDelay = 100
    const first = data(await call("worktable_pending", { wait: true }))
    const next = data(await call("worktable_pending", { wait: true, since: first["revision"] }))
    const seen = [first, next].flatMap((answer) => (answer["items"] as Array<{ itemId: string }> | undefined) ?? [])
    expect(seen.map((item) => item.itemId).sort()).toEqual(["comment-acme", "comment-northwind"])
  })

  it("keeps what a wait the agent gave up on found, for its next wait", async () => {
    const { acme, call } = setup()
    // Each answer arrives 100 ms after Acme marked its items shown.
    acme.answerDelay = 100
    const items = (answer: ToolResult) => ((data(answer)["items"] as Array<{ itemId: string }> | undefined) ?? []).map((item) => item.itemId)
    // Codex waits without since, and gives up on a held call when its own limit comes.
    async function giveUpOnWait(itemId: string) {
      const gaveUp = new AbortController()
      const waiting = call("worktable_pending", { wait: true }, gaveUp.signal)
      // The router's first read takes 100 ms; then it waits, and the item is marked when it comes.
      setTimeout(() => acme.add(itemId), 150)
      setTimeout(() => gaveUp.abort(new Error("cancelled")), 200)
      await expect(waiting).rejects.toThrow("cancelled")
    }

    // The next wait comes after the late answer did.
    await giveUpOnWait("comment-1")
    await acme.nextAnswer()
    await settle()
    const next = await call("worktable_pending", { wait: true })
    expect(items(next)).toEqual(["comment-1"])

    // The next wait is already waiting when it comes.
    await giveUpOnWait("comment-2")
    const started = Date.now()
    expect(items(await call("worktable_pending", { wait: true }))).toEqual(["comment-2"])
    expect(Date.now() - started).toBeLessThan(250)

    // Each was handed over once.
    expect(items(await call("worktable_pending", { wait: true }))).toEqual([])
  })

  it("hands each late answer to one wait, and each item out once", async () => {
    // One Worktable whose answers the test gives, in the order the router asks.
    const asked: Array<(result: ToolResult) => void> = []
    let wake = () => {}
    const router = createRouter({
      directory: async () => ({ worktables: [entry(ACME, "Acme", true)] }),
      call: () =>
        new Promise((answer) => {
          asked.push(answer)
          wake()
        }),
      locate: async () => ({ here: [] }),
    })
    const nextAsk = async () => {
      while (asked.length === 0) await new Promise<void>((resolve) => (wake = resolve))
      return asked.shift()!
    }
    const answer = (revision: number, ...itemIds: string[]) =>
      ok({ revision, count: itemIds.length, items: itemIds.map((itemId) => ({ itemId, revision, at: `2026-12-02T10:00:00Z` })) })
    const items = (result: ToolResult) =>
      ((data(result)["items"] as Array<{ itemId: string }> | undefined) ?? []).map((item) => item.itemId)
    const wait = (signal = new AbortController().signal) => router.callTool("worktable_pending", { wait: true }, signal)
    /** A wait without since, past its first read and held, that the agent then gives up on. */
    async function givenUp() {
      const gaveUp = new AbortController()
      const waiting = wait(gaveUp.signal)
      ;(await nextAsk())(answer(0))
      const held = await nextAsk()
      gaveUp.abort(new Error("cancelled"))
      await expect(waiting).rejects.toThrow("cancelled")
      return held
    }

    const first = await givenUp()
    const second = await givenUp()
    const third = wait()
    ;(await nextAsk())(answer(0))
    const thirdHeld = await nextAsk()
    // Both late answers land at once: the wait in progress takes one, the next wait the other.
    first(answer(1, "item-1"))
    second(answer(2, "item-2"))
    expect(items(await third)).toEqual(["item-1"])
    // The third wait's own round saw item-1 too, and doesn't hand it out again.
    thirdHeld(answer(1, "item-1"))
    await settle()
    expect(items(await wait())).toEqual(["item-2"])
    const last = wait()
    ;(await nextAsk())(answer(2))
    ;(await nextAsk())(answer(2))
    expect(items(await last)).toEqual([])
    // A request that reopens comes back under its id at a later revision, and is new.
    const reopened = await givenUp()
    reopened(answer(3, "item-1"))
    await settle()
    expect(items(await wait())).toEqual(["item-1"])
  })

  it("asks which Worktable when two returned the same result id", async () => {
    const { call } = setup()
    await call("search", { query: "plan" })
    expect(error(await call("fetch", { id: SAME_ID }))).toMatchObject({ code: "ambiguous_worktable" })
  })

  it("finds an old thread id while another Worktable never answers where it is", async () => {
    const { acme, northwind, call } = setup({ locateBudgetMs: 50 })
    const old = `thr_${"r".repeat(16)}`
    northwind.threads.add(old)
    acme.stallLocate = true
    expect(data(await call("worktable_threads_read", { threadId: old }))).toMatchObject({ answeredBy: "Northwind" })
  })

  it("finds an old thread id once and remembers where it is", async () => {
    const { northwind, call, locates } = setup()
    const old = `thr_${"q".repeat(16)}`
    northwind.threads.add(old)
    for (let round = 0; round < 2; round++)
      expect(data(await call("worktable_threads_read", { threadId: old }))).toMatchObject({ answeredBy: "Northwind" })
    expect(locates).toEqual([[old], [old], [old]])
  })
})

describe("the pending cursor", () => {
  it("survives a task id and refuses anything else", () => {
    const cursor = { [ACME]: 5, [ANA]: 12 }
    const encoded = encodeCursor(cursor)
    expect(encoded).toBe(`${ANA}-12.${ACME}-5`)
    expect(decodeCursor(encoded)).toEqual(cursor)
    expect(decodeCursor("")).toEqual({})
    for (const bad of [`${ANA}-1.${ANA}-2`, "Acme-1", `${ANA}-01`, `${ANA}-x`, `${ANA}-1.`, `${ANA}-99999999999999999`])
      expect(decodeCursor(bad)).toBeNull()
  })
})
