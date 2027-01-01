import { guestSpace } from "./guest-space"
import { resolveDocLinkTarget } from "@worktable/types"

function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/")
}

/** A page's own address in the app, which says its Space. */
const PAGE = /^\/spaces\/[^/]+\/(?:documents|docs|widgets|records)\//

/**
 * Project an authored doc link to its browser destination without changing the
 * authored value. External URLs, fragment-only links and a page's own address
 * pass through intact.
 */
export function renderDocLinkHref(
  spaceId: string,
  fromDocPath: string,
  authoredHref: string
): string {
  if (
    PAGE.test(authoredHref) ||
    (guestSpace && authoredHref.startsWith("/spaces/"))
  )
    return authoredHref
  const resolved = resolveDocLinkTarget(fromDocPath, authoredHref)
  if (!resolved) return authoredHref

  return `/spaces/${encodeURIComponent(spaceId)}/documents/${encodePath(resolved.docPath)}${resolved.suffix}`
}

/**
 * The page a rendered link opens in this tab, as a path. Null for what the
 * browser opens itself: attachments, fragments and other sites.
 */
export function linkedDocument(href: string): string | null {
  if (href.startsWith("#")) return null
  const url = new URL(href, window.location.href)
  return url.origin === window.location.origin && PAGE.test(url.pathname)
    ? url.pathname + url.search + url.hash
    : null
}
