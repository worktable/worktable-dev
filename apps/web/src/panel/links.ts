// Where a link in the panel goes: a page the panel shows opens in it,
// anything else opens outside, a Worktable page in Worktable itself.

import type { AnyRouter } from "@tanstack/react-router"
import { toast } from "@worktable/ui/components/sonner"
import { guestSpace } from "@/lib/guest-space"
import { documentReferenceHref } from "@worktable/types"
import { sourceFileOf } from "@/lib/file-source-url"
import { handleLeavingPage } from "@/lib/leave-page"
import { openOutside, worktableUrl } from "./host"

const PANEL_PAGES =
  /^\/(?:$|spaces\/[^/]+(?:\/?$|\/(?:documents|docs|widgets|records)\/))/

export function isPanelPage(path: string): boolean {
  const pathname = path.split(/[?#]/)[0]!
  if (!guestSpace) return PANEL_PAGES.test(pathname)
  if (pathname === "/") return true
  const home = "/spaces/" + encodeURIComponent(guestSpace.space.id)
  return (
    pathname.startsWith(home) &&
    /^\/(?:$|(?:threads|folders)(?:\/|$)|(?:documents|docs|widgets|records)\/)/.test(
      pathname.slice(home.length) || "/"
    )
  )
}

/** A link's address, relative to the page the panel shows rather than to the
 * chat app's own. */
function address(router: AnyRouter, href: string): URL {
  return new URL(href, new URL(current(router), window.location.origin))
}

/** A page's path in Worktable, from any address that opens it. */
function worktablePath(url: URL): string | null {
  const path = url.pathname + url.search + url.hash
  if (guestSpace) {
    const shared = new URL(worktableUrl("/"))
    if (url.origin === shared.origin || url.origin === window.location.origin) {
      if (shared.hash && url.pathname === shared.pathname)
        return url.hash.slice(1) || "/"
      if (url.pathname.startsWith("/spaces/") && isPanelPage(path)) return path
    }
  }
  if (url.origin === window.location.origin) return path
  // Docs also link to pages by their full address.
  const home = worktableUrl("/")
  return !home.includes("?") && url.href.startsWith(home)
    ? url.href.slice(home.length - 1)
    : null
}

/** As much of a file as one answer carries to a guest (GUEST_PART_BYTES on the server). */
const RANGE_BYTES = 2_700_000

/**
 * A whole file, a range after another: a phone's video is too large for one
 * answer, and the pages keep their other request free meanwhile.
 */
async function wholeFile(path: string): Promise<Blob> {
  const ranges: Blob[] = []
  let etag: string | null = null
  for (let from = 0, size = 1; from < size; from += RANGE_BYTES) {
    const response = await fetch(path, {
      headers: { range: `bytes=${from}-${from + RANGE_BYTES - 1}` },
    })
    // An empty file has no range to give.
    if (from === 0 && response.status === 416) break
    if (!response.ok) throw new Error()
    etag ??= response.headers.get("etag")
    if (response.headers.get("etag") !== etag)
      throw new Error("The file changed while it was loading")
    size = Number(response.headers.get("content-range")?.split("/")[1] ?? 0)
    ranges.push(await response.blob())
  }
  return new Blob(ranges, { type: ranges[0]?.type ?? "" })
}

async function download(path: string, name: string) {
  try {
    const link = document.createElement("a")
    link.href = URL.createObjectURL(await wholeFile(path))
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  } catch {
    toast.error("Couldn’t download this file. Try again.")
  }
}

function open(router: AnyRouter, href: string, name?: string): void {
  const url = address(router, href)
  const path = worktablePath(url)
  if (
    guestSpace &&
    path?.startsWith("/api/spaces/") &&
    (name || url.searchParams.has("download"))
  ) {
    void download(
      path,
      name || sourceFileOf(path)?.path.split("/").pop() || "File"
    )
  } else if (path === null) openOutside(url.href)
  else if (isPanelPage(path)) router.history.push(path)
  else if (guestSpace) openOutside(url.href)
  else
    openOutside(
      worktableUrl(/^\/api\//.test(path) ? filePage(router, path) : path)
    )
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
      openOutside(
        guestSpace
          ? address(router, nextLocation.href).href
          : worktableUrl(nextLocation.href)
      )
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
    if (
      !href ||
      href.startsWith("#") ||
      /^(?:blob|data|javascript):/i.test(href)
    )
      return
    event.preventDefault()
    open(router, href, link.download)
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
  handleLeavingPage(
    (url) => {
      // Loading the app again is how a browser tab recovers from a Worktable
      // that was replaced or a person who changed. The panel can't.
      if (guestSpace && url === "/") open(router, url)
      else if (/^\/(?:$|login)/.test(url)) ended()
      else open(router, url)
    },
    () => router.state.location.pathname
  )
}
