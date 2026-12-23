import { afterAll, beforeAll, expect, it } from "bun:test"

// The panel's sockets over a slow, sometimes failing connection to the server.

type Args = {
  frames?: string[]
  open?: { socket: string }[]
  close?: string[]
  ack?: number | null
}
const events = new EventTarget()
const saved: string[] = []
const known = new Set<string>()
let failNextListen: Promise<void> | null = null
let typing = Promise.resolve()
let wake: (() => void) | undefined
let seq = 0

/** Resolves when the panel next calls the server. */
let asked = () => {}
const nextCall = () => new Promise<void>((resolve) => (asked = resolve))

async function call(name: string, args: Args) {
  if (name === "worktable_panel_type") {
    asked()
    await typing
    if (known.size === 0) return { meta: { accepted: false } }
    saved.push(...args.frames!.map(atob))
    return { meta: { accepted: true } }
  }
  asked()
  if (failNextListen) {
    const busy = failNextListen
    failNextListen = null
    await busy
    throw new Error("Busy")
  }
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

const before = { window: globalThis.window, document: globalThis.document }

beforeAll(async () => {
  Object.assign(globalThis, {
    window: Object.assign(events, {
      WebSocket: class {},
      location: { href: "https://chat.test/", host: "chat.test" },
      WorktablePanel: { call },
    }),
    document: Object.assign(new EventTarget(), { visibilityState: "visible" }),
  })
  const { installSockets } = await import("./sockets")
  installSockets()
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

it("still opens a socket when the call that asked for it fails after a newer one", async () => {
  const failure = Promise.withResolvers<void>()
  failNextListen = failure.promise
  const refused = nextCall()
  const first = connect()
  await refused
  const newer = nextCall()
  const second = connect()
  await newer
  failure.resolve()
  await Promise.all([first.opened, second.opened])
  first.socket.close()
  second.socket.close()
})
