// Where the page may go by itself, and what it asks the app to open instead.

import type { AnyRouter } from "@tanstack/react-router"
import type { QueryClient } from "@tanstack/react-query"
import { documentOpenHint } from "@/lib/document-rows"
import { handleLeavingPage } from "@/lib/leave-page"
import { RUNTIME_BASE_PATH } from "@/lib/runtime-path"
import { connected, send } from "./bridge"
import { closeOverlays } from "./overlays"
import { addressKind, fileNameOf, moveFor } from "./rules"

/** While what is open here closes behind the page the app opened. */
let leaving = false
/** Once the page said it is finished, whatever else it does by itself. */
let closed = false

/** The document that an address of this Worktable's leads to. */
export function documentAt(
  pathname: string
): { spaceId: string; path: string } | undefined {
  const [, spaceId, path] =
    /^\/spaces\/([^/]+)\/documents\/(.+)$/.exec(
      pathname.slice(RUNTIME_BASE_PATH.length)
    ) ?? []
  if (!spaceId || !path) return
  try {
    return {
      spaceId: decodeURIComponent(spaceId),
      path: decodeURIComponent(path),
    }
  } catch {
    return
  }
}

/** What the tab already calls the document at this path. */
function titleOf(client: QueryClient, pathname: string): string | undefined {
  const doc = documentAt(pathname)
  return doc && documentOpenHint(client, doc.spaceId, doc.path)?.title
}

function openPage(client: QueryClient, path: string): void {
  const { pathname } = new URL(path, window.location.origin)
  const title = titleOf(client, pathname)
  send({ type: "navigate", path, ...(title ? { title } : {}) })
  // What was open here would still be open when the person comes back. What
  // the page's address holds, such as an open record, stays, so the closing
  // moves nothing.
  leaving = true
  try {
    closeOverlays()
  } finally {
    leaving = false
  }
}

/** Hand a file to the app: by its address, or whole when it has none. */
async function download(url: URL, name: string): Promise<void> {
  if (url.origin === window.location.origin && url.protocol !== "blob:") {
    send({ type: "download", path: url.pathname + url.search, name })
    return
  }
  const blob = await (await fetch(url)).blob()
  const reader = new FileReader()
  reader.onload = () =>
    send({
      type: "download",
      name,
      mime: blob.type || "application/octet-stream",
      data: String(reader.result).split(",")[1] ?? "",
    })
  reader.readAsDataURL(blob)
}

const generated = (url: URL) =>
  url.protocol === "blob:" || url.protocol === "data:"

export function takeNavigation(router: AnyRouter, client: QueryClient): void {
  /** Take an address to the app; false leaves it to the browser. */
  const open = (
    href: string,
    name?: string | null,
    replace = false
  ): boolean => {
    if (!connected()) return false
    let url: URL
    try {
      url = new URL(href, window.location.href)
    } catch {
      return false
    }
    if (generated(url)) {
      if (name === undefined || name === null) return false
      void download(url, name || "download").catch(() => {})
      return true
    }
    const kind = addressKind(url, window.location.origin, RUNTIME_BASE_PATH)
    if (
      kind === "file" ||
      (typeof name === "string" && url.origin === window.location.origin)
    ) {
      void download(url, name || fileNameOf(url))
      return true
    }
    if (kind !== "page") return false
    // The router decides what stays here, such as an anchor on this page.
    void router.navigate({
      href:
        url.pathname.slice(RUNTIME_BASE_PATH.length) + url.search + url.hash,
      // A page that gives way to Home, because its Worktable or its place is
      // gone, closes.
      replace,
    })
    return true
  }

  const commit = router.commitLocation
  router.commitLocation = (next) => {
    if (!connected()) return commit(next)
    if (leaving || closed) return Promise.resolve()
    const move = moveFor(
      router.latestLocation.pathname,
      next.pathname,
      next.replace === true
    )
    if (move === "here") {
      // The app's Back leaves the page, so its views leave no steps behind.
      return commit({ ...next, replace: true })
    }
    if (move === "navigate") {
      openPage(client, next.publicHref)
      return Promise.resolve()
    }
    if (move === "close") {
      closed = true
      send({ type: "close" })
      return Promise.resolve()
    }
    send({ type: "replace", path: next.publicHref })
    return commit(next)
  }

  // Links the router doesn't draw: in a Doc's text, a comment or a message.
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return
    const link = (event.target as Element | null)?.closest?.("a[href]")
    // The editor opens the links in what it edits, with window.open.
    if (!(link instanceof HTMLAnchorElement) || link.isContentEditable) return
    if (open(link.href, link.getAttribute("download"))) event.preventDefault()
  })
  // Exports press a link that is never on the page, so nothing above hears it.
  const press = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () {
    const name = this.isConnected ? null : this.getAttribute("download")
    if (name === null || !open(this.href, name)) press.call(this)
  }
  const openWindow = window.open.bind(window)
  window.open = (url, ...rest) =>
    url && open(String(url)) ? null : openWindow(url, ...rest)
  handleLeavingPage(
    (url, replace) => {
      if (open(url, null, replace)) return
      if (replace) window.location.replace(url)
      else window.location.assign(url)
    },
    () => window.location.pathname
  )
}
