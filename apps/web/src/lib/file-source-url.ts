// A Space file's URL and back. Apart from the rest of file embeds, so the
// image Full screen control can share it without moving them out of the
// Doc renderer's chunk.

import { BASE_URL } from "./http"

/**
 * A file's bytes in a Space. Naming its version, its content hash or the
 * stamp a Doc's page gives, lets the browser keep that content for good;
 * `download` asks for a download, even of an image.
 */
export function fileSourceUrl(
  spaceId: string,
  path: string,
  version: string | null = null,
  options: { download?: boolean; at?: string } = {}
): string {
  return `${BASE_URL}/api/spaces/${encodeURIComponent(spaceId)}/documents/file?path=${encodeURIComponent(path)}${version ? `&v=${encodeURIComponent(version)}` : ""}${options.download ? "&download=1" : ""}${options.at ? `&at=${encodeURIComponent(options.at)}` : ""}`
}

// The reverse, read back from a URL fileSourceUrl wrote: Docs read it for
// the file an image shows and for the PDF a card stands for.
/** A Space's file, as a URL from fileSourceUrl names it. */
export interface SourceFile {
  spaceId: string
  path: string
  version: string | null
  at?: string
}

/**
 * The Space file a fileSourceUrl URL loads, or null for any other URL, such
 * as an image a Doc embeds from the web.
 */
export function sourceFileOf(url: string): SourceFile | null {
  const page = globalThis.location?.href ?? "http://localhost/"
  let source: URL
  let spaces: URL
  try {
    source = new URL(url, page)
    spaces = new URL(`${BASE_URL}/api/spaces/`, page)
  } catch {
    return null
  }
  if (
    source.origin !== spaces.origin ||
    !source.pathname.startsWith(spaces.pathname)
  )
    return null
  const spaceId = /^([^/]+)\/documents\/file$/.exec(
    source.pathname.slice(spaces.pathname.length)
  )?.[1]
  const path = source.searchParams.get("path")
  if (!spaceId || !path) return null
  const at = source.searchParams.get("at")
  try {
    return {
      spaceId: decodeURIComponent(spaceId),
      path,
      version: source.searchParams.get("v"),
      ...(at ? { at } : {}),
    }
  } catch {
    // A Doc can embed any URL, including one that isn't validly encoded.
    return null
  }
}
