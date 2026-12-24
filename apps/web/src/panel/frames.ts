// An HTML Doc's page, written into its frame instead of loaded from an
// address, and still behaving as it does in Worktable.

import { panelFonts, type PanelFont } from "./fonts"

const FONTS_MESSAGE = "worktable.panel.fonts"

/**
 * Runs in the frame before the page's own code, which finds what it would at
 * an address of its own: a "#" part it can read and change, links to its own
 * sections, and Worktable's fonts, which the frame may not load itself.
 */
function frameSetup(hash: string, message: string): void {
  const own = "about:srcdoc"
  for (const name of ["pushState", "replaceState"] as const) {
    const real = history[name]
    history[name] = (state, title, url) => {
      const to = url === null || url === undefined ? null : String(url)
      const here = location.pathname + location.search
      real.call(
        history,
        state,
        title,
        to === null
          ? undefined
          : to.startsWith("#")
            ? own + to
            : to === "" || to === here
              ? own
              : to
      )
    }
  }
  if (hash) history.replaceState(null, "", hash)
  window.addEventListener("click", (event) => {
    if (event.defaultPrevented || event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const link = (event.target as Element | null)?.closest?.('a[href^="#"]')
    if (!link) return
    event.preventDefault()
    location.hash = link.getAttribute("href")!
  })

  const { parent } = window
  window.addEventListener("message", (event) => {
    if (event.source !== parent || event.data?.type !== message) return
    event.stopImmediatePropagation()
    for (const { family, weight, bytes } of event.data.fonts as PanelFont[])
      document.fonts.add(new FontFace(family, bytes, { weight }))
  })
  parent.postMessage({ type: message }, "*")
  document.currentScript?.remove()
}

const inScript = (value: string) =>
  JSON.stringify(value).replaceAll("<", "\\u003c")

const inAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;")

/** The page as it goes in the frame, with the policy it was served under. */
export function framePage(html: string, policy: string, hash: string): string {
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html)?.[0] ?? ""
  // A policy inside a page can't say these; the frame's own `sandbox` does.
  const kept = policy
    .split(";")
    .map((rule) => rule.trim())
    .filter((rule) => rule && !/^(?:sandbox|frame-ancestors|report)\b/.test(rule))
    .join("; ")
  const setup = `<script>(${frameSetup.toString().replaceAll("</", "<\\/")})(${inScript(
    hash
  )},${inScript(FONTS_MESSAGE)})</script>`
  // Left in, each would fail to load, one script's fonts after another's.
  // Text beyond the fonts the panel gives it shows in the device's own.
  const body = html
    .slice(doctype.length)
    .replace(/<link rel="preload" as="font"[^>]*>/g, "")
    .replace(/@font-face\{[^}]*\/worktable-preview\/fonts\/[^}]*\}/g, "")
  return `${doctype}${setup}<meta http-equiv="Content-Security-Policy" content="${inAttribute(
    kept
  )}">${body}`
}

/** Gives each frame that asks the fonts the panel itself uses. */
export function serveFrameFonts(): void {
  window.addEventListener("message", (event) => {
    if (event.data?.type !== FONTS_MESSAGE || !event.source) return
    const frame = event.source as Window
    void panelFonts().then((fonts) =>
      frame.postMessage({ type: FONTS_MESSAGE, fonts }, "*")
    )
  })
}
