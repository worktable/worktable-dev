import { readFile } from "node:fs/promises"
import { onWorkspaceChange } from "./workspace-events.ts"
import { check } from "./thread-guest-store.ts"
import { StagingFile } from "./staged-file.ts"
import { threadUploadAdmission } from "./thread-files.ts"

// A guest's page sends its files a piece at a time, because the gateway
// carries only small requests. They wait here, on disk, until the message
// they are for is sent. A page that comes back after a dropped connection,
// or a server that restarted, is told how much arrived and goes on from there.

/** The most one piece holds. In base64 it fits the gateway's request limit. */
export const PIECE_BYTES = 3 * 1024 * 1024
/** The most one message's files come to. */
export const MESSAGE_FILE_BYTES = 25 * 1024 * 1024

interface Sending {
  files: Map<number, StagingFile>
  timer?: NodeJS.Timeout
}
/** By invitation and message, the one that last got a piece at the end. */
const sending = new Map<string, Sending>()
/** A guest may write in a few tabs at once. */
const MESSAGES = 3
const keyOf = (invite: string, message: string) => invite + ":" + message

async function forget(key: string) {
  const held = sending.get(key)
  if (!held) return
  sending.delete(key)
  clearTimeout(held.timer)
  await Promise.all([...held.files.values()].map((file) => file.discard()))
}

export const forgetGuestUploads = (invite: string, message: string) =>
  forget(keyOf(invite, message))

onWorkspaceChange((event) => {
  if (event.type === "workspaceReset")
    for (const key of [...sending.keys()]) void forget(key)
})

/**
 * Keep a piece of one of a message's files when it is the next one, and say
 * how much of the file is here. The caller holds the thread's lock.
 */
export async function keepGuestPiece(
  invite: string,
  message: string,
  index: number,
  from: number,
  bytes: Uint8Array
): Promise<number> {
  const key = keyOf(invite, message)
  const held: Sending = sending.get(key) ?? { files: new Map() }
  sending.delete(key)
  sending.set(key, held)
  clearTimeout(held.timer)
  held.timer = setTimeout(() => void forget(key), 30 * 60 * 1000)
  held.timer.unref()
  const messages = [...sending.keys()].filter((k) => k.startsWith(invite + ":"))
  for (const old of messages.slice(0, -MESSAGES)) await forget(old)
  let file = held.files.get(index)
  if (from !== (file?.byteLength ?? 0)) return file?.byteLength ?? 0
  let total = bytes.byteLength
  for (const other of held.files.values()) total += other.byteLength
  check(total <= MESSAGE_FILE_BYTES, "Attach up to 25 MB at a time.")
  if (!file) {
    file = await StagingFile.create(threadUploadAdmission("guest:" + invite))
    held.files.set(index, file)
  }
  try {
    await file.append(bytes)
  } catch (error) {
    // Part of the piece may be on disk. Start this file again.
    held.files.delete(index)
    await file.discard()
    throw error
  }
  return file.byteLength
}

/** A message's files, whole. They stay until the message is saved. */
export async function guestUploads(
  invite: string,
  message: string,
  sizes: number[]
): Promise<Buffer[]> {
  const held = sending.get(keyOf(invite, message))
  const files: Buffer[] = []
  for (const [index, size] of sizes.entries()) {
    const file = held?.files.get(index)
    check(
      (file?.byteLength ?? 0) === size,
      "The files didn’t arrive. Send your message again."
    )
    files.push(file ? await readFile(file.path) : Buffer.alloc(0))
  }
  return files
}
