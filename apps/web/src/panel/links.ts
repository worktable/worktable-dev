// Where a link in the panel goes: a page the panel shows opens in it,
// anything else opens outside, a Worktable page in Worktable itself.

import type { AnyRouter } from "@tanstack/react-router"
import { documentReferenceHref } from "@worktable/types"
import { sourceFileOf } from "@/lib/file-source-url"
import { handleLeavingPage } from "@/lib/leave-page"
import { openOutside, worktableUrl } from "./host"

const PANEL_PAGES =
  /^\/(?:$|spaces\/[^/]+(?:\/?$|\/(?:documents|docs|widgets|records)\/))/

export function isPanelPage(path: string): boolean {
  return PANEL_PAGES.test(path.split(/[?#]/)[0]!)
}

/** A link's address, relative to the page the panel shows rather than to the
 * chat app's own. */
function address(router: AnyRouter, href: string): URL {
  return new URL(href, new URL(current(router), window.location.origin))
}

/** A page's path in Worktable, from any address that opens it. */
function worktablePath(url: URL): string | null {
  const path = url.pathname + url.search + url.hash
  if (url.origin === window.location.origin) return path
  // Docs also link to pages by their full address.
  const home = worktableUrl("/")
  return !home.includes("?") && url.href.startsWith(home)
    ? url.href.slice(home.length - 1)
    : null
}

function open(router: AnyRouter, href: string): void {
  const url = address(router, href)
  const path = worktablePath(url)
  if (path === null) openOutside(url.href)
  else if (isPanelPage(path)) router.history.push(path)
  else openOutside(worktableUrl(/^\/api\//.test(path) ? filePage(router, path) : path))
}

/** A file's own address opens nowhere outside, and a frame can't download:
 * the file's page in Worktable does both. */
function filePage(router: AnyRouter, address: string): string {
  const file = sourceFileOf(address)
  return file ? documentReferenceHref(file.spaceId, file.path) : current(router)
}

export function current(router: AnyRouter): string {
  return router.state.location.href
}

export function installLinks(router: AnyRouter, ended: () => void): void {
  router.history.block({
    enableBeforeUnload: false,
    blockerFn: ({
      nextLocation,
    }: {
      nextLocation: { pathname: string; href: string }
    }) => {
      if (isPanelPage(nextLocation.pathname)) return false
      openOutside(worktableUrl(nextLocation.href))
      return true
    },
  })
  const linkOf = (event: Event) =>
    (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]")
  let pressed: HTMLAnchorElement | null | undefined
  window.addEventListener("mouseup", (event) => (pressed = linkOf(event)), true)
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return
    const link = linkOf(event)
    // The editor opens the links in what it edits, with window.open.
    if (!link || link.isContentEditable) return
    const href = link.getAttribute("href")
    if (!href || href.startsWith("#") || /^(?:blob|data|javascript):/i.test(href))
      return
    event.preventDefault()
    open(router, href)
  })
  window.open = (url) => {
    // The editor passes a link's full address, read against the chat app's own.
    const href =
      pressed && pressed.href === String(url)
        ? pressed.getAttribute("href")
        : url
    if (href) open(router, String(href))
    return null
  }
  handleLeavingPage((url) => {
    // Loading the app again is how a browser tab recovers from a Worktable
    // that was replaced or a person who changed. The panel can't.
    if (/^\/(?:$|login)/.test(url)) ended()
    else open(router, url)
  }, () => router.state.location.pathname)
}
