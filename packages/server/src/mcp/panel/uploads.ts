// ============================================================
// Bodies too large for one call
// ============================================================
//
// Chat apps limit what a panel may send at once, so a photo comes in parts.
// They wait here, in memory, for the change that uses them: until that call,
// which an app may ask the person about, nothing of theirs is touched.

import type { PanelPerson } from "./person.ts"

/** Long enough for the person to answer their app. */
const KEPT_MS = 10 * 60_000
/** The largest body, as for reading (api.ts), and room for two. */
const MAX_BYTES = 32_400_000
const MAX_WAITING_BYTES = 2 * MAX_BYTES
/** More than the panel ever needs, so small parts can't pile up either. */
const MAX_PARTS = 256
const MAX_UPLOADS = 64

interface Upload {
  parts: Map<number, Buffer<ArrayBuffer>>
  bytes: number
  idle: ReturnType<typeof setTimeout>
}

const uploads = new Map<string, Upload>()

const uploadKey = (person: PanelPerson, id: string) =>
  `${person.identity.through!.principal.id}\0${id}`

function drop(key: string): void {
  clearTimeout(uploads.get(key)?.idle)
  uploads.delete(key)
}

/** Keeps one part; false when there is no room for it. */
export function keepPart(
  person: PanelPerson,
  id: string,
  part: number,
  base64: string
): boolean {
  if (!/^[\w-]{16,64}$/.test(id) || !Number.isInteger(part)) return false
  if (part < 0 || part >= MAX_PARTS) return false
  const key = uploadKey(person, id)
  if (!uploads.has(key) && uploads.size >= MAX_UPLOADS) return false
  const bytes = Buffer.from(base64, "base64")
  const upload = uploads.get(key) ?? { parts: new Map(), bytes: 0, idle: null! }
  // A part sent again after a lost answer takes the place of the first.
  const more = bytes.length - (upload.parts.get(part)?.length ?? 0)
  let waiting = more
  for (const { bytes } of uploads.values()) waiting += bytes
  if (upload.bytes + more > MAX_BYTES || waiting > MAX_WAITING_BYTES) {
    drop(key)
    return false
  }
  clearTimeout(upload.idle)
  upload.parts.set(part, bytes)
  upload.bytes += more
  upload.idle = setTimeout(() => drop(key), KEPT_MS)
  upload.idle.unref?.()
  uploads.set(key, upload)
  return true
}

/** The whole body, once; null when a part of it is missing. */
export function takeUpload(person: PanelPerson, name: string): Buffer<ArrayBuffer> | null {
  const [id = "", count] = name.split("/")
  const key = uploadKey(person, id)
  const upload = uploads.get(key)
  drop(key)
  if (!upload || upload.parts.size !== Number(count)) return null
  const parts = Array.from(upload.parts.keys(), (_, at) => upload.parts.get(at))
  return parts.every((part) => part !== undefined) ? Buffer.concat(parts) : null
}
