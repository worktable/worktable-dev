import { describe, expect, it } from "bun:test"
import type { WorktableEntry } from "./directory.ts"
import { createRouter, type RouterHost } from "./router.ts"
import { NoAnswerInTime, type ToolResult } from "./tool.ts"
import { panelContents } from "./panel-page.ts"
import { withToolCallers } from "./panel.ts"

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
 * One fake Worktable: calls answer after `delay`, pending keeps items by
 * revision and marks what a notices answer returns as shown, as the server
 * does, and claims hand out its waiting deliveries one at a time.
 */
class FakeWorktable {
  up = true
  /** Takes calls and never answers them. */
  silent = false
  /** Spaces it has that the directory doesn't list yet; with any, a read of a Space it lacks fails. */
  newSpaces: string[] | undefined
  delay = 0
  /** How long an answer takes to arrive after its items were marked shown. */
  answerDelay = 0
  meta?: Record<string, unknown>
  revision = 0
  items: Item[] = []
  deliveries: string[] = []
  calls: Array<{ name: string; args: Record<string, unknown> }> = []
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
    this.calls.push({ name, args })
    if (this.silent) throw new NoAnswerInTime()
    if (this.delay) await sleep(this.delay, signal)
    const spaceId = args["spaceId"]
    if (this.newSpaces && typeof spaceId === "string" && ![...this.entry.spaces.map((space) => space.id), ...this.newSpaces].includes(spaceId))
      return { isError: true, content: [{ type: "text", text: `No Space ${spaceId} here.` }] }
    const worktable = { handle: this.entry.handle, name: this.entry.name }
    if (name === "worktable_search")
      return ok({ results: [1, 2].map((rank) => ({ spaceId: "general", type: "doc", title: `${this.entry.name} ${rank}`, score: 1 })), worktable })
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

function setup(options: { searchBudgetMs?: number } = {}) {
  const worktables = {
    ana: new FakeWorktable(entry(ANA, "Ana's Worktable", true)),
    acme: new FakeWorktable(entry(ACME, "Acme")),
    northwind: new FakeWorktable(entry(NORTHWIND, "Northwind")),
  }
  const all = Object.values(worktables)
  const at = (handle: string) => all.find((worktable) => worktable.entry.handle === handle)!
  let inFlightClaims = 0
  let mostClaimsAtOnce = 0
  const host: RouterHost = {
    directory: async () => ({ worktables: all.map((worktable) => worktable.entry) }),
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
    locate: async () => ({ here: [] }),
  }
  const router = createRouter(host, options)
  router.listTools([
    { name: "worktable_docs_read", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
    { name: "worktable_docs_write", inputSchema: { type: "object" } },
  ])
  const call = (name: string, args: Record<string, unknown> = {}, signal = new AbortController().signal) =>
    router.callTool(name, args, signal)
  return { ...worktables, call, router, claims: () => mostClaimsAtOnce }
}

const data = (result: ToolResult) => result.structuredContent as Record<string, unknown>
const text = (result: ToolResult) => result.content.map((item) => item.text ?? "").join("\n")
const error = (result: ToolResult) => JSON.parse(result.content[0]!.text!) as { code: string; error: string }

describe("a router across three Worktables", () => {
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

  it("finds a Space no Worktable lists yet for a read", async () => {
    const { ana, acme, northwind, call } = setup()
    ana.newSpaces = []
    acme.newSpaces = []
    northwind.newSpaces = ["fresh"]
    expect(data(await call("worktable_docs_read", { spaceId: "fresh", docPath: "plan" }))).toMatchObject({ answeredBy: "Northwind" })
    // Nowhere at all: the Default's own answer.
    expect(text(await call("worktable_docs_read", { spaceId: "nowhere", docPath: "plan" }))).toBe("No Space nowhere here.")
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
})
