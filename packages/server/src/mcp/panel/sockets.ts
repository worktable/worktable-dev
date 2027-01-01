// ============================================================
// Live connections for the panel
// ============================================================
//
// The pages keep two sockets open in the web app: one that says what changed
// in a Space, one that carries a Doc's typing. A panel can open neither, only
// call tools, so each panel has a session here that stands in for both. The
// panel holds one listen call at a time; whatever the sockets would have sent
// answers it. What it answers stays until the next call says it arrived, so a
// lost answer loses nothing.

import { onWorkspaceDrain, isWorkspaceDraining, isWorkspaceRequestAdmissionOpen } from "../../workspace-request-lifecycle.ts"
import { currentAnalyticsContext } from "../../analytics.ts"
import { logDocument, logError } from "../../debug-log.ts"
import {
  docRoomRefusal,
  realtimeAccess,
  realtimePolicy,
  realtimeWorktableThreads,
} from "../../realtime-policy.ts"
import { hasScope, type TokenIdentity } from "../../token-store.ts"
import { wsManager } from "../../ws.ts"
import { yjsManager } from "../../yjs-manager.ts"
import { guestIdOf, guestSpace, onSpaceShareChange } from "../../space-share-store.ts"
import { isGuestPage } from "../../written-in-app.ts"
import type { PanelPerson } from "./person.ts"

/** How long a listen call is held: well inside every app's and proxy's limit. */
export const LISTEN_HOLD_MS = 25_000
/** A session whose panel stopped listening ends after this. */
const SESSION_IDLE_MS = 90_000
const MAX_SESSIONS = 500
const MAX_SOCKETS = 6
/** Unread frames kept before the panel has to start over. */
const MAX_WAITING_BYTES = 16 * 1024 * 1024
/** Typing arrives as many small frames; they are answered together. */
const GATHER_MS = 25

export type PanelFrame =
  | { socket: string; type: "open" }
  | { socket: string; type: "close"; code: number; reason: string }
  | { socket: string; type: "text"; data: string }
  | { socket: string; type: "bytes"; data: string }

interface Socket {
  id: string
  doc: { spaceId: string; docPath: string } | null
  client: SocketClient
  closed: boolean
}

type SocketClient = Parameters<typeof wsManager.subscribe>[0] &
  Parameters<typeof yjsManager.handleConnection>[0]

interface Session {
  key: string
  /** Renewed by every call, so the sockets follow the agent's sign-in. */
  identity: TokenIdentity
  /** What the agent could do when the sockets opened, which fixed their reads. */
  scopes: string
  app: string | null
  sockets: Map<string, Socket>
  waiting: { seq: number; bytes: number; frame: PanelFrame }[]
  seq: number
  bytes: number
  wake: (() => void) | null
  /** Ends the listen call being held, when a newer one takes over. */
  release: (() => void) | null
  idle: ReturnType<typeof setTimeout> | null
}

const sessions = new Map<string, Session>()

function sessionKey(person: PanelPerson, session: string): string {
  return `${person.identity.through!.principal.id}\0${session}`
}

const scopesOf = (person: PanelPerson) =>
  [...person.identity.scopes].sort().join(" ")

/** The panel's session, ended first when the agent's access has changed. */
function currentSession(person: PanelPerson, id: string): Session | undefined {
  const session = sessions.get(sessionKey(person, id))
  if (session && session.scopes !== scopesOf(person)) {
    end(session)
    return undefined
  }
  return session
}

function push(session: Session, frame: PanelFrame): void {
  const bytes = "data" in frame ? frame.data.length : 64
  session.waiting.push({ seq: ++session.seq, bytes, frame })
  session.bytes += bytes
  if (session.bytes > MAX_WAITING_BYTES) end(session)
  session.wake?.()
}

function closeSocket(
  session: Session,
  socket: Socket,
  notice: { code: number; reason: string } | null
): void {
  if (socket.closed) return
  socket.closed = true
  session.sockets.delete(socket.id)
  if (socket.doc)
    yjsManager.handleDisconnect(
      socket.client,
      socket.doc.spaceId,
      socket.doc.docPath
    )
  else wsManager.unsubscribe(socket.client)
  if (notice) push(session, { socket: socket.id, type: "close", ...notice })
}

function end(session: Session): void {
  if (session.idle) clearTimeout(session.idle)
  sessions.delete(session.key)
  for (const socket of [...session.sockets.values()])
    closeSocket(session, socket, null)
  session.release?.()
  session.wake?.()
}

/** Whether this person has Worktable's pages open beside a chat, or as a guest. */
export function hasPanelOpen(principalId: string): boolean {
  return [...sessions.keys()].some((key) => key.startsWith(`${principalId}\0`))
}

/** Ends every panel's sockets, when the server stops or its content is replaced. */
export function endPanelSessions(): void {
  for (const session of [...sessions.values()]) end(session)
}

// A guest who is taken out, or whose Space stops being shared, hears nothing
// more: the call they listen with ends now.
onSpaceShareChange(() => {
  for (const session of [...sessions.values()]) {
    const guest = guestIdOf(session.identity)
    if (guest !== null && guestSpace(guest) === null) end(session)
  }
})

async function openSocket(
  session: Session,
  id: string,
  address: string
): Promise<void> {
  if (session.sockets.has(id)) return
  const refuse = (reason: string) =>
    push(session, { socket: id, type: "close", code: 1008, reason })
  if (session.sockets.size >= MAX_SOCKETS) return refuse("Too many connections")
  let url: URL
  let parts: string[]
  try {
    url = new URL(address, "http://panel.worktable.invalid")
    parts = url.pathname.split("/").slice(1).map(decodeURIComponent)
  } catch {
    return refuse("Unknown address")
  }
  const { identity } = session
  const [kind, spaceId = "", ...path] = parts
  const doc =
    kind === "yjs" ? { spaceId, docPath: path.join("/") } : null
  if (!doc && kind !== "ws") return refuse("Unknown address")
  const access = realtimeAccess(identity)
  const socket: Socket = { id, doc, closed: false, client: null! }
  const data = {
    // Left out, so nothing meant for one person's own screens arrives.
    identity: undefined,
    // Asked again for every frame, with the identity of the latest call.
    canAccess: (space?: string, edit?: boolean) =>
      realtimePolicy(session.identity)(space, edit),
    canAccessWorktableThreads: () =>
      realtimeWorktableThreads(session.identity)(),
    actorId: identity.principal.id,
    actorName: identity.principal.displayName,
    ...(session.app ? { actorApp: session.app } : {}),
    spaceId: doc?.spaceId ?? url.searchParams.get("spaceId") ?? "",
    ...access,
    // In a chat app the panel shows pages, not threads.
    canReadThreads: isGuestPage(identity) && access.canReadThreads,
  }
  socket.client = {
    data,
    send(message: string | ArrayBuffer | Uint8Array) {
      if (socket.closed) return
      push(
        session,
        typeof message === "string"
          ? { socket: id, type: "text", data: message }
          : {
              socket: id,
              type: "bytes",
              data: Buffer.from(message as Uint8Array).toString("base64"),
            }
      )
    },
    close() {
      closeSocket(session, socket, { code: 1000, reason: "" })
    },
  }
  if (!doc) {
    if (!data.spaceId || !access.canReadAny || !data.canAccess(data.spaceId))
      return refuse("Forbidden")
    session.sockets.set(id, socket)
    push(session, { socket: id, type: "open" })
    wsManager.subscribe(socket.client, data.spaceId)
    socket.client.send(
      JSON.stringify({ type: "subscribed", spaceId: data.spaceId })
    )
    return
  }
  if (!doc.spaceId || !doc.docPath) return refuse("Unknown address")
  if (!isWorkspaceRequestAdmissionOpen()) return refuse("Try again shortly")
  // Taken before the checks below read the disk, so typing sent meanwhile
  // finds its socket.
  session.sockets.set(id, socket)
  const refusal = await docRoomRefusal(
    identity,
    doc.spaceId,
    doc.docPath,
    url.searchParams
  )
  if (socket.closed) return
  if (refusal) {
    socket.closed = true
    session.sockets.delete(id)
    return refuse(refusal.message)
  }
  push(session, { socket: id, type: "open" })
  try {
    await yjsManager.handleConnection(
      socket.client,
      doc.spaceId,
      doc.docPath,
      {
        baseVersionId: url.searchParams.get("baseVersionId") ?? undefined,
        baseContentHash: url.searchParams.get("baseContentHash") ?? undefined,
      },
      currentAnalyticsContext()
    )
  } catch (error) {
    console.warn(
      `[panel] refusing room ${logDocument(doc.spaceId, doc.docPath)}: ${logError(error)}`
    )
    closeSocket(session, socket, { code: 1011, reason: "Couldn't open the Doc" })
  }
}

export interface ListenInput {
  session: string
  /** The last frame number that arrived; null when the panel starts. */
  ack: number | null
  open?: { socket: string; address: string }[]
  close?: string[]
}

export type ListenAnswer =
  | { frames: PanelFrame[]; seq: number }
  /** The session is gone: the panel closes its sockets and opens new ones. */
  | { ended: true }

export async function listenForPanel(
  person: PanelPerson,
  input: ListenInput,
  options: { signal?: AbortSignal; holdMs?: number } = {}
): Promise<ListenAnswer> {
  const key = sessionKey(person, input.session)
  let session = currentSession(person, input.session)
  if (!session) {
    if (input.ack !== null || sessions.size >= MAX_SESSIONS)
      return { ended: true }
    session = {
      key,
      identity: person.identity,
      scopes: scopesOf(person),
      app: person.app,
      sockets: new Map(),
      waiting: [],
      seq: 0,
      bytes: 0,
      wake: null,
      release: null,
      idle: null,
    }
    sessions.set(key, session)
  }
  const current = session
  current.identity = person.identity
  if (current.idle) clearTimeout(current.idle)
  current.idle = null
  // The newest call listens; the one before it answers now.
  current.release?.()
  const ack = input.ack ?? 0
  while (current.waiting[0] && current.waiting[0].seq <= ack)
    current.bytes -= current.waiting.shift()!.bytes
  for (const id of input.close ?? []) {
    const socket = current.sockets.get(id)
    if (socket) closeSocket(current, socket, null)
  }

  let released = false
  let finish!: () => void
  const finished = new Promise<void>((resolve) => (finish = resolve))
  const release = () => {
    released = true
    finish()
  }
  current.release = release
  // Not awaited: a Doc's room can take a moment, and what it says is a frame.
  for (const { socket, address } of input.open ?? [])
    void openSocket(current, socket, address).catch((error) => {
      console.error("[panel] could not open a connection:", logError(error))
      push(current, {
        socket,
        type: "close",
        code: 1011,
        reason: "Couldn't connect",
      })
    })

  if (current.waiting.length === 0 && !released) {
    const timer = setTimeout(finish, options.holdMs ?? LISTEN_HOLD_MS)
    const offDrain = onWorkspaceDrain(finish)
    options.signal?.addEventListener("abort", finish, { once: true })
    current.wake = finish
    if (!isWorkspaceDraining() && !options.signal?.aborted) await finished
    clearTimeout(timer)
    offDrain()
    options.signal?.removeEventListener("abort", finish)
    if (current.wake === finish) current.wake = null
    if (!released && current.waiting.length > 0)
      await new Promise((resolve) => setTimeout(resolve, GATHER_MS))
  }
  if (sessions.get(key) !== current) return { ended: true }
  // A call that was taken over leaves what it had for the newer one.
  if (released) return { frames: [], seq: ack }
  current.release = null
  current.idle = setTimeout(() => end(current), SESSION_IDLE_MS)
  current.idle.unref?.()
  return {
    frames: current.waiting.map(({ frame }) => frame),
    seq: current.seq,
  }
}

/**
 * What the person typed, for a Doc's room. False when the panel's connection
 * is gone: it reconnects and sends its changes again then.
 */
export function typeFromPanel(
  person: PanelPerson,
  input: { session: string; socket: string; frames: Uint8Array[] }
): boolean {
  const session = currentSession(person, input.session)
  const socket = session?.sockets.get(input.socket)
  if (!session || !socket?.doc) return false
  session.identity = person.identity
  if (
    !hasScope(person.identity.scopes, "docs:write") ||
    !realtimePolicy(person.identity)(socket.doc.spaceId, true)
  ) {
    closeSocket(session, socket, { code: 1008, reason: "Forbidden" })
    return false
  }
  for (const frame of input.frames) {
    if (socket.closed) return false
    try {
      yjsManager.handleMessage(
        socket.client,
        socket.doc.spaceId,
        socket.doc.docPath,
        new Uint8Array(frame)
      )
    } catch (error) {
      console.warn("[panel] refused a frame:", logError(error))
      closeSocket(session, socket, { code: 1003, reason: "Unreadable" })
      return false
    }
  }
  return !socket.closed
}

/**
 * What a Doc's room has that the panel doesn't. Only that question: anything
 * else a connection says could change the Doc, and is typing.
 */
export function askFromPanel(
  person: PanelPerson,
  input: { session: string; socket: string; frame: Uint8Array }
): boolean {
  const [kind, step] = input.frame
  return (
    kind === 0 &&
    step === 0 &&
    typeFromPanel(person, { ...input, frames: [input.frame] })
  )
}

export function panelSessionCountForTests(): number {
  return sessions.size
}
