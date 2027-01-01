// The pages' requests, made as tool calls. A panel has no address of its own
// to ask Worktable from, only the agent's connection, so `fetch` to this
// app's own paths goes through it. Any other address is left alone.

import { randomUUID } from "@/lib/client-id"
import { callPanel, loader } from "./host"
import {
  CALL_BYTES,
  fromBase64,
  toBase64,
  TOOLS,
  type PanelResponse,
} from "./wire"

/** Reads that carry a body; everything else that isn't a GET is a change. */
const READ_BY_POST =
  /\/(?:documents\/reference|docs\/resolve-references|records\/[^/]+\/(?:query|changes))$/

const realFetch = window.fetch.bind(window)
/** Changes still on their way, for when the app closes the panel. */
const saving = new Set<Promise<unknown>>()

/** A linked Worktable's device serves eight requests at once, for everyone. */
const LOADS_AT_ONCE = loader.start().guest ? 2 : 4
const LOAD_AGAIN_MS = [600, 2000]
let loads = 0
const queued: (() => void)[] = []

/** One read, in its turn, and asked again when it was turned away. */
async function load<T = PanelResponse>(
  request: object,
  ...signals: (AbortSignal | null | undefined)[]
): Promise<T> {
  if (loads >= LOADS_AT_ONCE)
    await new Promise<void>((resolve) => queued.push(resolve))
  else loads++
  try {
    for (let tried = 0; ; tried++) {
      // Nobody waits for it any more; the next one gets its turn.
      for (const signal of signals) signal?.throwIfAborted()
      try {
        return await callPanel<T>(TOOLS.load, request)
      } catch (error) {
        const wait = LOAD_AGAIN_MS[tried]
        if (wait === undefined) throw error
        await new Promise((resolve) => setTimeout(resolve, wait))
      }
    }
  } finally {
    const next = queued.shift()
    if (next) next()
    else loads--
  }
}

export function changesSaved(): Promise<unknown> {
  return Promise.allSettled([...saving])
}

/** This app's own path in `input`, or null for any other address. */
export function ownPath(input: string | URL): string | null {
  try {
    const url = new URL(input, window.location.href)
    return url.origin === window.location.origin &&
      /^\/(?:api|gateway|auth)\//.test(url.pathname)
      ? url.pathname + url.search
      : null
  } catch {
    return null
  }
}

const PART_BYTES = Math.floor(CALL_BYTES / 4) * 3

async function bodyOf(
  body: BodyInit | null | undefined
): Promise<{ body?: string; base64?: string }> {
  if (body === null || body === undefined) return {}
  if (typeof body === "string") return { body }
  return {
    base64: toBase64(new Uint8Array(await new Response(body).arrayBuffer())),
  }
}

const encode = (text: string) => new TextEncoder().encode(text)

/**
 * Sends the parts of what is too large for one call, before the change that
 * uses them, and answers what to call them there.
 */
export async function sendAhead(bytes: Uint8Array): Promise<string> {
  const upload = randomUUID()
  const count = Math.ceil(bytes.length / PART_BYTES)
  const kept = await Promise.all(
    Array.from({ length: count }, (_, part) =>
      load<{ accepted: boolean }>({
        path: `/panel/keep?upload=${upload}&part=${part}`,
        method: "POST",
        base64: toBase64(
          bytes.subarray(part * PART_BYTES, (part + 1) * PART_BYTES)
        ),
      })
    )
  )
  if (!kept.every(({ accepted }) => accepted))
    throw new TypeError("This is too large to send from here")
  return `${upload}/${count}`
}

async function save(
  path: string,
  method: string,
  headers: Record<string, string>,
  body: BodyInit | null | undefined
): Promise<Response> {
  // Read a phone photo into bytes once. Encoding the whole photo and then
  // decoding it again before dividing it up costs several copies on a phone.
  const file =
    loader.start().guest && body instanceof Blob && body.size > PART_BYTES
      ? body
      : null
  if (file && file.size > 32_400_000)
    return Response.json(
      { error: "Choose a file under 32 MB." },
      { status: 413 }
    )
  const sent = file ? {} : await bodyOf(body)
  // Written into the call, quotes and other letters take more room.
  const size =
    sent.base64?.length ?? encode(JSON.stringify(sent.body ?? "")).length
  const whole = !file && size <= CALL_BYTES
  const upload = whole
    ? undefined
    : await sendAhead(
        file
          ? new Uint8Array(await file.arrayBuffer())
          : sent.base64
            ? fromBase64(sent.base64)
            : encode(sent.body ?? "")
      )
  const answer = await callPanel<PanelResponse>(TOOLS.save, {
    path,
    method,
    headers: upload ? { ...headers, "x-panel-upload": upload } : headers,
    ...(whole ? sent : {}),
  })
  return responseOf(answer, [answer])
}

function responseOf(answer: PanelResponse, bodies: PanelResponse[]): Response {
  const empty = [101, 204, 205, 304].includes(answer.status)
  const body = empty
    ? null
    : answer.text !== undefined
      ? answer.text
      : new Blob(bodies.map((part) => fromBase64(part.base64 ?? "")))
  return new Response(body, {
    // A panel has no sign-in page to go to; the pages treat it as refused.
    status: answer.status === 401 ? 403 : answer.status,
    headers: answer.headers,
  })
}

/** As long as the pages trust the same answer (documents-queries.ts). */
const FRESH_MS = 10_000

/**
 * What the first page needs came with the panel, for one use each. A chat
 * opened again later brings the same answers, about a page that may have
 * changed since: those are asked for anew.
 */
function answered(path: string): PanelResponse | undefined {
  const { answers, at = 0 } = loader.start()
  if (Math.abs(Date.now() - at) > FRESH_MS) return undefined
  // On a team the page adds who may read it; the agent's sign-in says that here.
  const asked = answers?.[path] ? path : path.replace(/&a=[^&]*$/, "")
  const answer = answers?.[asked]
  if (answer) {
    delete answers[asked]
    ahead = true
  }
  return answer
}

let ahead = false
/** Whether a page opened with answers from before it was listening. */
export function openedAhead(): boolean {
  return ahead
}

async function ask(
  path: string,
  method: string,
  headers: Record<string, string>,
  body: BodyInit | null | undefined,
  signal?: AbortSignal | null
): Promise<Response> {
  const read =
    method === "GET" ||
    (method === "POST" && READ_BY_POST.test(path.split("?")[0]!))
  if (!read) {
    const change = save(path, method, headers, body)
    saving.add(change)
    try {
      return await change
    } finally {
      saving.delete(change)
    }
  }
  const request = { path, method, headers, ...(await bodyOf(body)) }
  const first = answered(path) ?? (await load<PanelResponse>(request, signal))
  // A large file comes in parts, all of one version of it.
  const stop = new AbortController()
  const rest = Array.from(
    { length: (first.parts ?? 1) - 1 },
    async (_, at) => {
      const next = await load({ ...request, part: at + 1 }, signal, stop.signal)
      if (next.whole !== first.whole)
        throw new TypeError("The file changed while it was loading")
      return next
    }
  )
  try {
    return responseOf(first, [first, ...(await Promise.all(rest))])
  } catch (error) {
    // The parts still waiting for their turn give it up.
    stop.abort()
    throw error
  }
}

function untilAborted<T>(work: Promise<T>, signal?: AbortSignal | null): Promise<T> {
  if (!signal) return work
  return new Promise((resolve, reject) => {
    const stop = () => reject(signal.reason)
    if (signal.aborted) return stop()
    signal.addEventListener("abort", stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop))
  })
}

export function installRequests(): void {
  window.fetch = async (input, init) => {
    const request = input instanceof Request ? input : null
    const path = ownPath(request ? request.url : (input as string | URL))
    if (path === null) return realFetch(input, init)
    if (!path.startsWith("/api/")) return new Response(null, { status: 404 })
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase()
    const headers = Object.fromEntries(
      new Headers(init?.headers ?? request?.headers).entries()
    )
    const body =
      init?.body ?? (request && method !== "GET" ? await request.blob() : null)
    const signal = init?.signal ?? request?.signal
    const response = await untilAborted(
      ask(path, method, headers, body, signal),
      signal
    )
    return path === "/api/system/deployment" ? forPanel(response) : response
  }
}

/** Tips, sharing and the viewers that need an address stay in Worktable. */
async function forPanel(response: Response): Promise<Response> {
  if (!response.ok) return response
  const deployment = (await response.json()) as {
    capabilities: Record<string, unknown>
  }
  Object.assign(deployment.capabilities, {
    help: false,
    pdfViewer: false,
    mediaPlayer: false,
    documentSharing: false,
    shareLinks: false,
    ...(loader.start().guest
      ? { sharedThreads: false, largeFileUploads: false }
      : {}),
  })
  return Response.json(deployment)
}
