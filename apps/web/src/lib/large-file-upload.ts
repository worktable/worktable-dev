import {
  SPACE_FILE_PART_BYTES as PART_BYTES,
  SPACE_FILE_UPLOAD_MAX_BYTES,
} from "@worktable/types"
import { toast } from "@worktable/ui/components/sonner"
import { authenticatedFetch, HttpError } from "./http"

// Leave room inside the server's ten-minute idle window. Wake up as
// soon as the browser reconnects or the person cancels.
const RETRY_MS = 5 * 60_000

function waitForRetry(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(wake, delay)
    function wake() {
      clearTimeout(timer)
      window.removeEventListener("online", wake)
      signal.removeEventListener("abort", wake)
      resolve()
    }
    window.addEventListener("online", wake)
    signal.addEventListener("abort", wake)
  })
}

function refused(error: unknown) {
  return (
    error instanceof HttpError && ![408, 502, 503, 504].includes(error.status)
  )
}

// A lost acknowledgement (even for the final part) is safe to replay with
// the same upload id, offset and bytes. Never replay a write refusal.
async function sendPart(
  url: string,
  body: Blob,
  cancel: AbortSignal,
  reconnecting: () => void
) {
  // One deadline covers the request, its response body and any replays.
  // Never start a fresh five-minute wait for a stalled acknowledgement.
  const deadline = Date.now() + RETRY_MS
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(RETRY_MS)])
  for (let delay = 500; ; delay = Math.min(15_000, delay * 2)) {
    signal.throwIfAborted()
    if (Date.now() >= deadline)
      throw new DOMException("Upload timed out", "TimeoutError")
    try {
      const response = await authenticatedFetch(url, {
        method: "PUT",
        body,
        signal,
      })
      if (!response.ok) {
        const reason = await response.json().catch(() => null)
        throw new HttpError(response.status, reason, "Upload failed")
      }
      return (await response.json()) as { next: number; path?: string }
    } catch (error) {
      signal.throwIfAborted()
      if (refused(error)) throw error
      if (delay === 500) reconnecting()
      await waitForRetry(delay, signal)
    }
  }
}

export async function uploadLargeFile(endpoint: string, file: File) {
  if (file.size > SPACE_FILE_UPLOAD_MAX_BYTES) {
    const error = "Files can be up to 1 GiB."
    throw new HttpError(413, { code: "PAYLOAD_TOO_LARGE", error }, error)
  }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("")
  const url = `${endpoint}&upload=${id}&total=${file.size}`
  const controller = new AbortController()
  try {
    for (let offset = 0; offset < file.size; offset += PART_BYTES) {
      const end = Math.min(offset + PART_BYTES, file.size)
      const last = end === file.size
      const progress = (description: string) =>
        toast.loading(`Uploading ${file.name}`, {
          id,
          description,
          // Publication may already have happened once the last part is sent.
          action: last
            ? null
            : { label: "Cancel", onClick: () => controller.abort() },
        })
      progress(
        last
          ? "Saving…"
          : `${Math.floor((offset / file.size) * 100)}% · No version history above 64 MiB`
      )
      const part = await sendPart(
        `${url}&offset=${offset}`,
        file.slice(offset, end),
        controller.signal,
        () => progress("Connection interrupted. Retrying…")
      )
      if (part.next !== end) break
      if (last && typeof part.path === "string") return part.path
    }
    throw new Error("Missing upload acknowledgement")
  } catch (error) {
    // A lost response may still have a save in progress. Unreachable
    // clients and abandoned transfers expire on the server.
    if (controller.signal.aborted || refused(error))
      void authenticatedFetch(`${url}&cancel=1`, { method: "PUT" }).catch(
        () => {}
      )
    throw error
  } finally {
    toast.dismiss(id)
  }
}
