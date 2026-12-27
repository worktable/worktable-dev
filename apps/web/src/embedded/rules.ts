/** What to do with a move the router is about to make. */
export type Move =
  /** The same page: its view, filter, anchor or open record. */
  | "here"
  /** Another page, which the app opens. */
  | "navigate"
  /** The page itself has a new address. */
  | "replace"
  /** The page is gone, and its place says where it was. */
  | "close"

const parts = (path: string) =>
  path
    .split("/")
    .filter(Boolean)
    .map((part) => {
      try {
        return decodeURIComponent(part)
      } catch {
        return part
      }
    })

/**
 * A page that replaces itself with another address moved there. One that
 * replaces itself with the place it was in, a Space, a collection or Home,
 * was deleted or archived: the app is already showing what was before it.
 */
export function moveFor(from: string, to: string, replace: boolean): Move {
  const here = parts(from)
  const there = parts(to)
  const within = there.every((part, index) => here[index] === part)
  if (within && here.length === there.length) return "here"
  if (!replace) return "navigate"
  // A Doc can move to a path that is also its folder's.
  const documentPath = there[0] === "spaces" && there[2] === "documents"
  return within && !documentPath ? "close" : "replace"
}

const PAGES =
  /^\/(?:$|(?:spaces|threads|library|recent|activity|settings|connect)(?:\/|$))/

/** What an address leads to: a page, a file to save, or neither. */
export function addressKind(
  url: URL,
  origin: string,
  basePath: string
): "page" | "file" | null {
  if (url.origin !== origin) return null
  const inside =
    basePath === "" ||
    url.pathname === basePath ||
    url.pathname.startsWith(`${basePath}/`)
  const path = inside ? url.pathname.slice(basePath.length) || "/" : null
  if (path === null) return null
  if (PAGES.test(path)) return "page"
  return path.startsWith("/api/") ? "file" : null
}

/** A file's name, for an address whose link doesn't say it. */
export function fileNameOf(url: URL): string {
  const path = url.searchParams.get("path") ?? url.pathname
  return parts(path).at(-1) ?? "download"
}

/** An icon's Lucide name, from the name its component carries. */
export function iconName(icon: { displayName?: string }): string | undefined {
  return icon.displayName
    ?.replace(/([A-Z])([A-Z][a-z])/g, "$1-$2")
    .replace(/([a-z\d])([A-Z])/g, "$1-$2")
    .replace(/(?<!\d)([a-z])(\d)/gi, "$1-$2")
    .toLowerCase()
}
