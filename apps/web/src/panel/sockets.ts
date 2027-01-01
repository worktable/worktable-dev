// The pages' live connections, as tool calls. One listen call at a time
// brings what every socket would have received; typing goes out in its own
// calls. The sockets behave as the browser's do, so what already reconnects
// and catches up after a lost connection does the same here.
//
// Some apps ask the person before every change, and none says that it does.
// There, typing waits in the panel for one Save (see `asks`).

import { randomUUID } from "@/lib/client-id"
import { guestSpace } from "@/lib/guest-space"
import { callPanel, endGuestAccess } from "./host"
import { sendAhead } from "./requests"
import {
  AHEAD,
  callBytes,
  CALL_BYTES,
  fromBase64,
  toBase64,
  TOOLS,
  type ListenAnswer,
  type PanelFrame,
} from "./wire"

const RealWebSocket = window.WebSocket
/** With nobody at the panel this long, it stops listening until they return. */
const AWAY_MS = 15 * 60_000
const RETRY_MS = [500, 1_000, 2_000, 5_000]
/** A pause in the first typing, for an app that may ask about it. */
const FIRST_PAUSE_MS = 1_500
/** A pause without a Save, after one answer that looked like a person's. */
const LONG_PAUSE_MS = 10_000
/** Nobody reads a question and answers it sooner. */
const ASKED_MS = 400
/** Once an app is known to ask, only an answer as quick as a read's says no. */
const SAME_MS = 100
/** An answer this quick may be a slow connection's as well as a person's. */
const UNSURE_MS = 1_200
/** The same for a person who has just chosen Save and expects the question. */
const UNSURE_AGAIN_MS = 800
/** Longer than typing takes to save where nobody is asked. */
const SLOW_MS = 2_000
/** How long the person has to answer one. */
const ANSWER_MS = 5 * 60_000

// What a Doc's connection says, by its first bytes (yjs-manager.ts).
const SYNC = 0
const AWARENESS = 1
const INTENT = 43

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
  return randomUUID().replaceAll("-", "")
}

/**
 * Whether the app asks the person before every change; null while that isn't
 * known. Learned each time, as an app can change it: of a change and a read
 * sent together, only the read comes back while the person is asked. Where
 * typing saves by itself, one slow answer alone doesn't end that.
 */
let asks: boolean | null = guestSpace ? false : null
/** One slow answer may still be the connection's: a refusal or a second isn't. */
let certain = false
const watchers = new Set<() => void>()
const changed = () => watchers.forEach((watcher) => watcher())

/**
 * Typing whose page is gone before it was saved: declined, or the connection
 * was. Only the panel has it, until a Save sends it over a new connection.
 */
const left = new Map<string, Uint8Array[]>()

/** Whether typing waits for the person to save it, or is being saved. */
export function typingState(): "none" | "waiting" | "saving" {
  const typed = asks
    ? [...sockets.values()].filter((socket) => socket.typed)
    : []
  if (typed.some((socket) => socket.sending)) return "saving"
  return typed.length + left.size > 0 ? "waiting" : "none"
}

export function watchTyping(watcher: () => void): () => void {
  watchers.add(watcher)
  return () => watchers.delete(watcher)
}

/** Saves it, and answers whether all of it was. */
export async function saveTyping(): Promise<boolean> {
  const typed = [...sockets.values()].filter(
    (socket) => socket.typed && socket.readyState !== 0
  )
  const again = [...left].map(([url, frames]) => {
    left.delete(url)
    const socket = new PanelSocket(new URL(url), frames)
    return new Promise((resolve) => (socket.onclose = resolve))
  })
  changed()
  await Promise.all([...typed.map((socket) => socket.save()), ...again])
  return left.size === 0 && typed.every((socket) => !socket.typed)
}

const pauseFor = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Sends typing. "kept" when the person didn't let it through, "lost" when the
 * connection is gone and the next one brings it again.
 */
async function sendTyping(args: object): Promise<"sent" | "kept" | "lost"> {
  const before = asks
  const sentAt = Date.now()
  const send = () =>
    callPanel<{ accepted: boolean }>(
      TOOLS.type,
      args,
      before === false ? undefined : ANSWER_MS
    ).then(
      ({ accepted }) => (accepted ? "sent" : "lost"),
      () => "refused" as const
    )
  let answered = false
  const change = send()
    // Sent again after a failure: applying a change twice changes nothing.
    .then((answer) =>
      answer === "refused" && before === false ? send() : answer
    )
    .finally(() => (answered = true))
  if (guestSpace) {
    const answer = await change
    return answer === "refused" ? "lost" : answer
  }
  let read = false
  const waiting = async () => {
    // Where the app didn't ask, only a slow answer raises the question again.
    if (before === false) await pauseFor(SLOW_MS)
    if (answered) return change
    const asked = Date.now()
    read = await callPanel(TOOLS.load, {
      path: "/api/system/deployment",
    }).then(
      () => true,
      () => false
    )
    // Without the read there is nothing to tell from.
    if (!read) return change
    // Some apps make one call after the other, in either order.
    await pauseFor(
      before ? SAME_MS : Math.max(ASKED_MS, 2 * (Date.now() - asked))
    )
    return "waiting" as const
  }
  const wait = waiting()
  const first = await Promise.race([change, wait])
  if (first !== "refused") asks = first === "waiting"
  else {
    // Refused at once: by the app, unless nothing gets through.
    await wait
    if (read) asks = true
  }
  changed()
  const answer = await change
  if (answer === "refused") {
    certain = true
    return asks ? "kept" : "lost"
  }
  // Maybe only slow: the next pause in the typing tells.
  const unsure = before ? UNSURE_AGAIN_MS : UNSURE_MS
  if (asks && (before === false || Date.now() - sentAt < unsure)) asks = null
  certain = before === true
  return answer
}

/** A frame too large to share a call: its parts go ahead (requests.ts). */
const isLarge = (frame: Uint8Array) =>
  callBytes(frame.length) > CALL_BYTES / 2

const written = async (frame: Uint8Array) =>
  isLarge(frame) ? AHEAD + (await sendAhead(frame)) : toBase64(frame)

/** The change in a frame that carries one, without its own heading. */
function updateIn(frame: Uint8Array): Uint8Array | null {
  if (frame[0] !== SYNC || (frame[1] !== 1 && frame[1] !== 2)) return null
  let at = 2
  while (frame[at]! >= 0x80) at++
  return frame.subarray(at + 1)
}

/** Everything typed as one change, so the person is asked about it once. */
async function together(frames: Uint8Array[]): Promise<Uint8Array[]> {
  const updates = frames.map(updateIn).filter((update) => update !== null)
  const rest = frames.filter(
    (frame, at) =>
      !updateIn(frame) &&
      (frame[0] !== INTENT || frames.findIndex(([kind]) => kind === INTENT) === at)
  )
  if (updates.length < 2) return frames
  // The Doc's editor has it already.
  const { mergeUpdates } = await import("yjs")
  const update = mergeUpdates(updates)
  const heading = [SYNC, 2]
  let length = update.length
  for (; length >= 0x80; length = Math.floor(length / 0x80))
    heading.push((length % 0x80) | 0x80)
  const frame = new Uint8Array(heading.length + 1 + update.length)
  frame.set([...heading, length])
  frame.set(update, heading.length + 1)
  return [...rest, frame]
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
      if (guestSpace) {
        endGuestAccess()
        break
      }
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
  #frames: Uint8Array[] = []
  #sending: Promise<void> | null = null
  #pause: ReturnType<typeof setTimeout> | undefined
  /** Whether the person's own typing is among what hasn't been sent. */
  typed = false
  /** Its page is gone, so what isn't saved is the panel's to keep. */
  #leaving = false

  /** With frames, only to send what a page left behind. */
  constructor(url: URL, frames: Uint8Array[] = []) {
    super()
    if (frames.length > 0) {
      this.#frames = frames
      this.typed = this.#leaving = true
      this.onopen = () => this.close()
    }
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
    clearTimeout(this.#pause)
    sockets.delete(this.#id)
    this.#leaveBehind()
    changed()
    if (code !== 1000) this.#emit(new Event("error"))
    this.#emit(new CloseEvent("close", { code, reason, wasClean: code === 1000 }))
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    if (this.readyState !== 1 || typeof data === "string") return
    const frame = (
      ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data)
    ).slice()
    const [kind, step] = frame
    // Who is here, which Worktable doesn't use, and an answer with nothing in
    // it. An app would ask the person about each.
    if (kind === AWARENESS) return
    if (kind === SYNC && step === 1 && frame.length === 5) return
    if (kind === SYNC && step === 0) return void this.#ask(frame)
    this.#frames.push(frame)
    if (kind === INTENT) this.typed = true
    if (asks === false) void this.save()
    else this.#saveAtPause()
    changed()
  }

  /** Once it is closed, and no call is on its way that may still save it. */
  #leaveBehind(): void {
    if (this.readyState !== 3 || this.#sending) return
    if (!this.#leaving || !this.typed) return
    left.set(this.url, [...(left.get(this.url) ?? []), ...this.#frames])
    this.typed = false
  }

  /** Not where the app is sure to ask: that waits for the person's Save. */
  #saveAtPause(): void {
    clearTimeout(this.#pause)
    if (!this.typed || this.readyState !== 1 || (asks && certain)) return
    this.#pause = setTimeout(
      () => void this.save(),
      asks ? LONG_PAUSE_MS : FIRST_PAUSE_MS
    )
  }

  /** What has the Doc that this page doesn't: a question, not a change. */
  async #ask(frame: Uint8Array): Promise<void> {
    const query = new URLSearchParams({ session, socket: this.#id })
    const send = () =>
      callPanel<{ accepted: boolean }>(TOOLS.load, {
        path: `/panel/ask?${query}`,
        method: "POST",
        base64: toBase64(frame),
      })
    const answer = await send().catch(send).catch(() => null)
    if (!answer?.accepted) this.#lose()
  }

  #lose(): void {
    if (this.readyState === 3) return
    closing.push(this.#id)
    this.end(1006, "")
    relisten()
  }

  get sending(): boolean {
    return this.#sending !== null || this.readyState === 0
  }

  /** Sends what was typed so far; what is typed meanwhile, as `asks` says. */
  save(): Promise<void> {
    return (this.#sending ??= this.#flush())
  }

  /** In order: one call at a time, with all there is. */
  async #flush(): Promise<void> {
    clearTimeout(this.#pause)
    // Frames written in one go travel together.
    await Promise.resolve()
    if (asks !== false)
      this.#frames = [
        ...(await together(this.#frames.splice(0))),
        ...this.#frames,
      ]
    let left = this.#frames.length
    let unsent = false
    // Also while it closes: leaving a page mustn't lose its last words.
    while (this.#frames.length > 0 && this.readyState !== 3) {
      if (asks !== false && left <= 0) break
      const frames = this.#frames.splice(0, this.#fitting())
      left -= frames.length
      const sent = await Promise.all(frames.map(written)).then(
        (frames) => sendTyping({ session, socket: this.#id, frames }),
        () => (asks ? "kept" : "lost")
      )
      if (sent !== "sent") {
        unsent = true
        this.#frames.unshift(...frames)
        if (sent === "lost") this.#lose()
        break
      }
    }
    // Here, not after: a frame written meanwhile starts a new round.
    this.#sending = null
    this.typed =
      (unsent && this.typed) || this.#frames.some(([kind]) => kind === INTENT)
    this.#leaveBehind()
    this.#saveAtPause()
    changed()
  }

  /** How many of the waiting frames go in one call. */
  #fitting(): number {
    let bytes = 0
    const over = this.#frames.findIndex((frame, at) => {
      if (!isLarge(frame)) bytes += callBytes(frame.length)
      return at === 500 || (at > 0 && bytes > CALL_BYTES)
    })
    return over < 0 ? this.#frames.length : over
  }

  /** Before the page or the panel goes: what was typed, unless it is kept. */
  async sent(): Promise<void> {
    await this.#sending
    if (this.typed && !asks) await this.save()
  }

  /** The same, asking the person if it has to. */
  async #last(): Promise<void> {
    await this.sent()
    if (this.typed && this.#leaving) await this.save()
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState >= 2) return
    // The browser reports a close after the call that asked for it, and what
    // was typed before it still goes out.
    this.readyState = 2
    // Hidden, the page itself stays and sends it when it is back.
    this.#leaving ||= document.visibilityState !== "hidden"
    void this.#last().then(() => {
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
  if (!guestSpace) away = setTimeout(pause, AWAY_MS)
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
