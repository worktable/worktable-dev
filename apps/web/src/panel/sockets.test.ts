import { afterAll, beforeAll, expect, it } from "bun:test"
import * as Y from "yjs"

// The panel's sockets over a slow connection to the server and in an app that
// asks the person about each change, and its requests when a chat is opened
// again.

type Args = {
  frames?: string[]
  open?: { socket: string }[]
  close?: string[]
  ack?: number | null
}
const events = new EventTarget()
const saved: string[] = []
const known = new Set<string>()
let typing = Promise.resolve()
let wake: (() => void) | undefined
let seq = 0

/** Resolves when the panel next calls the server. */
let asked = () => {}
const nextCall = () => new Promise<void>((resolve) => (asked = resolve))

async function call(name: string, args: Args) {
  if (name === "worktable_panel_load") return { meta: page("now") }
  if (name === "worktable_panel_type") {
    asked()
    await typing
    if (known.size === 0) return { meta: { accepted: false } }
    saved.push(...args.frames!.map(atob))
    return { meta: { accepted: true } }
  }
  asked()
  for (const id of args.close ?? []) known.delete(id)
  const frames = []
  for (const { socket } of args.open ?? []) {
    known.add(socket)
    frames.push({ socket, type: "open" })
  }
  wake?.()
  if (frames.length === 0) await new Promise<void>((done) => (wake = done))
  else seq++
  return { meta: { frames, seq } }
}

/** What came with the panel: a page, answered a moment ago or days ago. */
const start = { at: 0, answers: {} as Record<string, object> }
const page = (text: string) => ({ status: 200, headers: {}, text })

const before = { window: globalThis.window, document: globalThis.document }

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(events, {
      WebSocket: class {},
      location: { href: "https://chat.test/", host: "chat.test", origin: "https://chat.test" },
      fetch: () => Promise.reject(new Error("The panel has no address to ask")),
      WorktablePanel: { call, start: () => start },
    }),
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
  })
  const { installSockets } = await import("./sockets")
  const { installRequests } = await import("./requests")
  installSockets()
  installRequests()
})

afterAll(() => {
  Object.assign(globalThis, before)
})

const connect = () => {
  const socket = new window.WebSocket("wss://chat.test/yjs/launch/plan")
  const opened = new Promise((resolve) => (socket.onopen = resolve))
  return { socket, opened }
}
const bytes = (text: string) => new TextEncoder().encode(text)

it("asks the person once for all they typed, and keeps it when they decline", async () => {
  const { saveTyping, typingState, watchTyping } = await import("./sockets")
  const state = (wanted: string) =>
    new Promise<void>((resolve) => {
      const stop = watchTyping(() => {
        if (typingState() !== wanted) return
        stop()
        resolve()
      })
    })
  const { socket, opened } = connect()
  await opened
  const doc = new Y.Doc()
  doc.on("update", (update: Uint8Array) => {
    socket.send(new Uint8Array([0, 2, update.length, ...update]))
    socket.send(new Uint8Array([43]))
  })
  const text = doc.getText("t")
  let answer = Promise.withResolvers<void>()
  typing = answer.promise
  // Reading goes on while the app asks, which is how the panel can tell.
  const asking = state("saving")
  text.insert(0, "One")
  await asking
  text.insert(3, " two")
  text.insert(7, " three")
  const declined = state("waiting")
  answer.reject(new Error("Declined by the user."))
  await declined
  expect(saved).toEqual([])

  answer = Promise.withResolvers<void>()
  typing = answer.promise
  let calls = 0
  asked = () => calls++
  const done = saveTyping()
  answer.resolve()
  expect(await done).toBe(true)
  expect({ calls, state: typingState() }).toEqual({ calls: 1, state: "none" })
  const read = new Y.Doc()
  for (const frame of saved.splice(0)) {
    const [kind, step, , ...update] = Array.from(frame, (c) => c.charCodeAt(0))
    if (kind === 0 && step === 2) Y.applyUpdate(read, new Uint8Array(update))
  }
  expect(read.getText("t").toString()).toBe("One two three")
  socket.close()
})

it("saves what was typed just before a Doc closes", async () => {
  const { socket, opened } = connect()
  await opened
  const closed = new Promise((resolve) => (socket.onclose = resolve))
  const answer = Promise.withResolvers<void>()
  typing = answer.promise
  const first = nextCall()
  socket.send(bytes("a"))
  await first
  // Typed while the first call is on its way, then the page is left.
  socket.send(bytes("b"))
  socket.close()
  answer.resolve()
  await closed
  expect(saved).toEqual(["a", "b"])
})

it("shows a page as it is now when its chat is opened again later", async () => {
  const path = "/api/spaces/launch/documents/page?path=plan"
  const open = async (at: number) => {
    Object.assign(start, { at, answers: { [path]: page("then") } })
    return (await window.fetch(path)).text()
  }
  expect(await open(Date.now())).toBe("then")
  expect(await open(Date.now() - 86_400_000)).toBe("now")
})
