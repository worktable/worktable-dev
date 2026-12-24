// The pages' live connections, as tool calls. One listen call at a time
// brings what every socket would have received; typing goes out in its own
// calls. The sockets behave as the browser's do, so what already reconnects
// and catches up after a lost connection does the same here.

import { callPanel } from "./host"
import { fromBase64, toBase64, TOOLS, type ListenAnswer, type PanelFrame } from "./wire"

const RealWebSocket = window.WebSocket
/** With nobody at the panel this long, it stops listening until they return. */
const AWAY_MS = 15 * 60_000
const RETRY_MS = [500, 1_000, 2_000, 5_000]

let session = newId()
let ack: number | null = null
let round = 0
let listening = false
let failures = 0
let paused = false
let away: ReturnType<typeof setTimeout> | undefined
const sockets = new Map<string, PanelSocket>()
let opening: { socket: string; address: string }[] = []
let closing: string[] = []

function newId(): string {
  return crypto.randomUUID().replaceAll("-", "")
}

/** Every socket lost its connection; each caller opens a new one. */
function lose(): void {
  const lost = [...sockets.values()]
  session = newId()
  ack = null
  opening = []
  closing = []
  for (const socket of lost) socket.end(1006, "")
}

async function listen(): Promise<void> {
  // A newer call takes over from the one being held.
  const mine = ++round
  listening = true
  while (mine === round) {
    if (paused || (sockets.size === 0 && closing.length === 0)) break
    const open = opening
    const close = closing
    opening = []
    closing = []
    let answer: ListenAnswer
    try {
      answer = await callPanel<ListenAnswer>(TOOLS.listen, {
        session,
        ack,
        ...(open.length > 0 ? { open } : {}),
        ...(close.length > 0 ? { close } : {}),
      })
    } catch {
      if (mine !== round) {
        // What it was to say goes with a later call. Hearing it twice, the
        // server does it once.
        opening.unshift(...open.filter(({ socket }) => sockets.has(socket)))
        closing.unshift(...close)
        relisten()
        return
      }
      failures += 1
      lose()
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_MS[Math.min(failures, RETRY_MS.length) - 1])
      )
      continue
    }
    if (mine !== round) return
    failures = 0
    if ("ended" in answer) {
      lose()
      continue
    }
    ack = answer.seq
    for (const frame of answer.frames) deliver(frame)
  }
  if (mine === round) listening = false
}

function deliver(frame: PanelFrame): void {
  const socket = sockets.get(frame.socket)
  if (!socket) return
  if (frame.type === "open") socket.opened()
  else if (frame.type === "close") socket.end(frame.code, frame.reason)
  else
    socket.receive(
      frame.type === "text" ? frame.data : fromBase64(frame.data).buffer
    )
}

/** Listen from now on, telling the server about new and closed sockets. */
let queued = false
function relisten(): void {
  if (queued) return
  queued = true
  // Sockets a page opens together go in one call.
  setTimeout(() => {
    queued = false
    if (!paused) void listen()
  }, 0)
}

class PanelSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readonly url: string
  readonly protocol = ""
  readonly extensions = ""
  binaryType: BinaryType = "blob"
  readyState = 0
  bufferedAmount = 0
  onopen: ((event: Event) => void) | null = null
  onmessage: ((event: MessageEvent) => void) | null = null
  onclose: ((event: CloseEvent) => void) | null = null
  onerror: ((event: Event) => void) | null = null
  readonly #id = newId().slice(0, 16)
  #frames: string[] = []
  #sending: Promise<void> | null = null

  constructor(url: URL) {
    super()
    this.url = url.href
    sockets.set(this.#id, this)
    opening.push({ socket: this.#id, address: url.pathname + url.search })
    relisten()
  }

  #emit(event: Event): void {
    const handler = this[`on${event.type}` as "onopen"]
    handler?.call(this, event)
    this.dispatchEvent(event)
  }

  opened(): void {
    if (this.readyState !== 0) return
    this.readyState = 1
    this.#emit(new Event("open"))
  }

  receive(data: string | ArrayBuffer): void {
    if (this.readyState !== 1) return
    this.#emit(new MessageEvent("message", { data }))
  }

  end(code: number, reason: string): void {
    if (this.readyState === 3) return
    this.readyState = 3
    sockets.delete(this.#id)
    if (code !== 1000) this.#emit(new Event("error"))
    this.#emit(new CloseEvent("close", { code, reason, wasClean: code === 1000 }))
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    if (this.readyState !== 1 || typeof data === "string") return
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data)
    this.#frames.push(toBase64(bytes))
    this.#sending ??= this.#flush()
  }

  /** What was typed, in order: one call at a time, with all there is. */
  async #flush(): Promise<void> {
    // Frames written in one go travel together.
    await Promise.resolve()
    // Also while it closes: leaving a page mustn't lose its last words.
    while (this.#frames.length > 0 && this.readyState !== 3) {
      const frames = this.#frames.splice(0, 500)
      const send = () =>
        callPanel<{ accepted: boolean }>(TOOLS.type, {
          session,
          socket: this.#id,
          frames,
        })
      // Sent again after a failure: applying a change twice changes nothing.
      const answer = await send().catch(send).catch(() => null)
      if (!answer?.accepted) {
        closing.push(this.#id)
        this.end(1006, "")
        relisten()
        break
      }
    }
    // Here, not after: a frame written meanwhile starts a new round.
    this.#sending = null
  }

  sent(): Promise<void> {
    return this.#sending ?? Promise.resolve()
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return
    // The browser reports a close after the call that asked for it, and what
    // was typed before it still goes out.
    this.readyState = 2
    void this.sent().then(() => {
      if (!sockets.has(this.#id)) return
      const unopened = opening.findIndex(({ socket }) => socket === this.#id)
      if (unopened >= 0) opening.splice(unopened, 1)
      else closing.push(this.#id)
      this.end(code, reason)
      relisten()
    })
  }
}

export function typingSent(): Promise<unknown> {
  return Promise.allSettled([...sockets.values()].map((socket) => socket.sent()))
}

function pause(): void {
  if (paused) return
  paused = true
  // What a hidden panel misses it reads again when it is back.
  void typingSent().then(() => {
    if (paused) lose()
  })
}

function resume(): void {
  clearTimeout(away)
  away = setTimeout(pause, AWAY_MS)
  if (!paused) return
  paused = false
  if (!listening || sockets.size > 0) relisten()
}

export function installSockets(): void {
  window.WebSocket = new Proxy(RealWebSocket, {
    construct(target, [address, protocols]: [string | URL, string[]?]) {
      const url = new URL(address, window.location.href)
      if (
        url.host === window.location.host &&
        (url.pathname === "/ws" || url.pathname.startsWith("/yjs/"))
      )
        return new PanelSocket(url)
      return Reflect.construct(target, [address, protocols])
    },
  })
  const visibility = () => {
    if (document.visibilityState === "hidden") {
      clearTimeout(away)
      // A glance at another tab isn't leaving.
      away = setTimeout(pause, 60_000)
    } else resume()
  }
  document.addEventListener("visibilitychange", visibility)
  for (const type of ["pointerdown", "pointermove", "keydown", "wheel"])
    window.addEventListener(type, resumeSoon, { passive: true, capture: true })
  resume()
}

let resumed = 0
/** Any sign of the person, looked at once a minute unless it woke the panel. */
function resumeSoon(): void {
  const now = Date.now()
  if (!paused && now - resumed < 60_000) return
  resumed = now
  resume()
}
