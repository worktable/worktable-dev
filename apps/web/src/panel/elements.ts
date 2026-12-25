// Images and frames the pages show by Worktable's own address. The panel
// can't load an address, so each gets its bytes through `fetch` (requests.ts)
// and keeps reporting the address the page gave it.

import { framePage, serveFrameFonts } from "./frames"
import { appPicture } from "./pictures"
import { ownPath } from "./requests"
import { toBase64 } from "./wire"

type Loading = HTMLImageElement | HTMLIFrameElement

/** The address a page gave an element, in place of what it really shows. */
const given = new WeakMap<Element, string>()
/** Frames waiting for their page, whose own empty page has loaded. */
const waiting = new WeakSet<HTMLIFrameElement>()

const setAttribute = Element.prototype.setAttribute
const getAttribute = Element.prototype.getAttribute
const removeAttribute = Element.prototype.removeAttribute

const KEPT_IMAGES = 60
const images = new Map<string, Promise<string>>()

/** An image as a data address: some apps refuse every other kind. */
function imageData(path: string): Promise<string> {
  const picture = appPicture(path)
  if (picture) return picture()
  const kept = images.get(path)
  if (kept) return kept
  const loading = fetch(path).then(async (response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const type = response.headers.get("content-type") ?? ""
    return `data:${type};base64,${toBase64(new Uint8Array(await response.arrayBuffer()))}`
  })
  loading.catch(() => images.delete(path))
  images.set(path, loading)
  if (images.size > KEPT_IMAGES) images.delete(images.keys().next().value!)
  return loading
}

async function fill(element: Loading, address: string, path: string) {
  const current = () => given.get(element) === address
  try {
    if (element instanceof HTMLImageElement) {
      const data = await imageData(path)
      if (current()) setAttribute.call(element, "src", data)
      return
    }
    const response = await fetch(path)
    const page = await response.text()
    if (!current()) return
    // Never a page with this one's own reach: every frame of Worktable's
    // names its sandbox, and none of them the panel's origin.
    if (!element.hasAttribute("sandbox")) element.sandbox.value = ""
    if (element.sandbox.contains("allow-same-origin")) return
    waiting.delete(element)
    const { hash } = new URL(address, window.location.href)
    element.srcdoc = framePage(
      page,
      response.headers.get("content-security-policy") ?? "default-src 'none'",
      hash
    )
  } catch {
    if (!current()) return
    if (element instanceof HTMLIFrameElement) {
      waiting.delete(element)
      element.dispatchEvent(new Event("error"))
      // No picture at all: the browser says so itself, and shows its text.
    } else setAttribute.call(element, "src", "data:,")
  }
}

/** Take over an address of Worktable's own; false for any other. */
function take(element: Loading, address: string): boolean {
  const path = appPicture(address) ? address : ownPath(address)
  if (path === null) {
    if (given.delete(element)) {
      removeAttribute.call(element, "srcdoc")
      if (element instanceof HTMLIFrameElement) waiting.delete(element)
    }
    return false
  }
  if (given.get(element) === address) return true
  const first = !given.has(element)
  given.set(element, address)
  if (element instanceof HTMLIFrameElement) {
    if (first) waiting.add(element)
  } else removeAttribute.call(element, "src")
  void fill(element, address, path)
  return true
}

function patch(prototype: HTMLImageElement | HTMLIFrameElement): void {
  const src = Object.getOwnPropertyDescriptor(prototype, "src")!
  Object.defineProperty(prototype, "src", {
    ...src,
    get(this: Loading) {
      const address = given.get(this)
      return address === undefined
        ? src.get!.call(this)
        : new URL(address, window.location.href).href
    },
    set(this: Loading, value: string) {
      if (!take(this, String(value))) src.set!.call(this, value)
    },
  })
  Object.defineProperties(prototype, {
    setAttribute: {
      configurable: true,
      writable: true,
      value(this: Loading, name: string, value: string) {
        if (name.toLowerCase() === "src" && take(this, String(value))) return
        setAttribute.call(this, name, value)
      },
    },
    getAttribute: {
      configurable: true,
      writable: true,
      value(this: Loading, name: string) {
        return (
          (name.toLowerCase() === "src" ? given.get(this) : undefined) ??
          getAttribute.call(this, name)
        )
      },
    },
    removeAttribute: {
      configurable: true,
      writable: true,
      value(this: Loading, name: string) {
        if (name.toLowerCase() === "src") given.delete(this)
        removeAttribute.call(this, name)
      },
    },
  })
}

export function installElements(): void {
  serveFrameFonts()
  patch(HTMLImageElement.prototype)
  patch(HTMLIFrameElement.prototype)
  const shown = Object.getOwnPropertyDescriptor(
    HTMLImageElement.prototype,
    "currentSrc"
  )!
  Object.defineProperty(HTMLImageElement.prototype, "currentSrc", {
    ...shown,
    get(this: HTMLImageElement) {
      return given.has(this) ? this.src : shown.get!.call(this)
    },
  })
  document.addEventListener(
    "load",
    (event) => {
      if (event.target instanceof HTMLIFrameElement && waiting.has(event.target))
        event.stopImmediatePropagation()
    },
    true
  )
}
