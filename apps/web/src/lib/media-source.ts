import {
  MediaVersionSchema,
  MediaMomentSchema,
  type MediaVersion,
} from "@worktable/types"
import { fileSourceUrl, type SourceFile } from "./file-source-url"
import { authenticatedFetch } from "./http"
import { browserTeamMemberId } from "./team-context"

export type MediaSource =
  | { file: SourceFile; kept?: MediaVersion }
  | { attachment: string; name: string }

export function mediaName(source: MediaSource) {
  return "file" in source ? source.file.path.split("/").at(-1)! : source.name
}

function playbackUrl(source: MediaSource) {
  const url = new URL(
    "attachment" in source
      ? source.attachment
      : fileSourceUrl(source.file.spaceId, source.file.path),
    location.href
  )
  if (url.origin !== location.origin) return null
  url.pathname += "/playback"
  const member = browserTeamMemberId()
  if (member) url.searchParams.set("member", member)
  return url
}

export function pinnedUrl(source: MediaSource) {
  const url = playbackUrl(source)
  if (!url) return null
  if ("file" in source) {
    if (source.kept) {
      for (const [key, value] of Object.entries(source.kept))
        url.searchParams.set(key, value)
    } else if (source.file.version && !source.file.at) {
      url.searchParams.set("pin", source.file.version)
    } else {
      return null
    }
  }
  return url.href
}

export class PlaybackUnavailable extends Error {}

export async function resolvePlayback(
  file: SourceFile,
  signal?: AbortSignal
): Promise<{ file: SourceFile; kept?: MediaVersion }> {
  const url = playbackUrl({ file })
  if (!url) throw new PlaybackUnavailable()
  url.pathname += "/source"
  if (file.at) url.searchParams.set("at", file.at)
  else if (file.version) url.searchParams.set("pin", file.version)
  const response = await authenticatedFetch(url, { signal })
  if ([401, 403, 404, 409].includes(response.status))
    throw new PlaybackUnavailable()
  if (!response.ok) throw new Error("Recording unavailable")
  const result = await response.json()
  if (file.at || file.version)
    return { file, kept: MediaVersionSchema.parse(result.version) }
  if (typeof result.pin !== "string" || !result.pin)
    throw new Error("Recording unavailable")
  return { file: { ...file, version: result.pin } }
}

export function momentFromSearch(search: string) {
  const query = new URLSearchParams(search)
  if (!query.has("media")) return null
  const ms = query.get("tMs")
  if (query.get("media") !== "1" || !ms || !/^\d+$/.test(ms)) return "invalid"
  const result = MediaMomentSchema.safeParse({
    v: 1,
    atMs: Number(ms),
    fileId: query.get("fileId"),
    generation: query.get("generation"),
    hash: query.get("hash"),
  })
  return result.success ? result.data : "invalid"
}

export function mediaTime(seconds: number) {
  const total = Math.floor(seconds)
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  return [hours || null, minutes, total % 60]
    .filter((n) => n !== null)
    .map((n, i) => String(n).padStart(i ? 2 : 1, "0"))
    .join(":")
}
