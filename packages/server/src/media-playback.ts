import type { Context } from "hono"
import { FILE_TYPES, fileTypeFor, type FileTypeId } from "@worktable/types"
import { filesEnabled } from "./files-enabled.ts"
import { viewerEnabled } from "./viewer-frames.ts"
import { isPersonWriter } from "./html-permission-authority.ts"
import {
  FileRevisionError,
  OpenFileRevision,
  type PinnedFile,
} from "./file-revision.ts"
import { serveFile } from "./file-response.ts"

// A native media request carries the session cookie, but can't set the
// browser's expected-member header. Bind every range to the opening tab.
export function denyPlayback(c: Context): Response | null {
  c.header("Cache-Control", "private, no-store")
  const identity = c.get("identity")
  if (!filesEnabled() || !viewerEnabled("media") || !isPersonWriter(identity))
    return c.body(null, 404)
  if (c.req.query("member") !== identity.team?.memberId)
    return playbackConflict(c, "MEMBER_CHANGED")
  return null
}

export function playbackConflict(
  c: Context,
  reason: "MEMBER_CHANGED" | "REVISION_CHANGED" | "SOURCE_UNAVAILABLE"
) {
  c.header("X-Worktable-Playback-Error", reason)
  return c.body(null, 409)
}

// Only a self-contained binary format may be offered to the browser.
// In particular, never turn a playlist or a text file into a media source.
function matchesFormat(type: FileTypeId, header: Uint8Array): boolean {
  const tag = (at: number, value: string) =>
    [...value].every((ch, i) => header[at + i] === ch.charCodeAt(0))
  switch (type) {
    case "mp3":
      return (
        tag(0, "ID3") || (header[0] === 0xff && (header[1]! & 0xe6) === 0xe2)
      )
    case "wav":
      return (tag(0, "RIFF") || tag(0, "RF64")) && tag(8, "WAVE")
    case "ogg":
      return tag(0, "OggS")
    case "flac":
      return tag(0, "fLaC")
    case "webm":
    case "mkv":
      return tag(0, "\x1a\x45\xdf\xa3")
    case "m4a":
    case "mov":
    case "mp4":
      return tag(4, "ftyp")
    default:
      return false
  }
}

export async function servePlayback(
  c: Context,
  source: {
    fileName: string
    pinned: PinnedFile
    validator?: string
  }
): Promise<Response> {
  const { fileName, pinned } = source
  const type = fileTypeFor(fileName)
  if (!type || FILE_TYPES[type].surfaces.page !== "media" || pinned.size < 12)
    return c.body(null, 415)
  try {
    const opened = await OpenFileRevision.open(pinned.path, pinned.revision)
    try {
      if (!matchesFormat(type, await opened.read(0, 12)))
        return c.body(null, 415)
    } finally {
      await opened.close()
    }
  } catch (error) {
    // An attachment may have been sent or removed between lookup and
    // the first read. Only a current Space file can offer a newer cut.
    if (error instanceof FileRevisionError)
      return playbackConflict(
        c,
        source.validator ? "SOURCE_UNAVAILABLE" : "REVISION_CHANGED"
      )
    throw error
  }
  return serveFile(
    c,
    {
      ...source,
      playback: {
        type: FILE_TYPES[type].mediaType,
        validator: "media-" + (source.validator ?? pinned.revision),
      },
    },
    { cacheForGood: false }
  )
}
