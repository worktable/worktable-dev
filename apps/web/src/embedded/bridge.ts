// What the page and the mobile app say to each other. The app treats every
// message as a hint, and only this page has the nonce that marks one as its
// own: an HTML Doc runs in a sandboxed frame, which can't read this window.

import type { EmbeddedStart } from "@/lib/embedded"

/** One of the page's own actions, for the app's bar or its menu. */
export interface EmbeddedAction {
  id: string
  label: string
  /** A Lucide icon's name. */
  icon?: string
  /** A few characters about it, such as how many comments are open. */
  detail?: string
  prominent?: boolean
  disabled?: boolean
  checked?: boolean
  danger?: boolean
}

export interface EmbeddedHeader {
  /** Left out until it is known: the app may have the name already. */
  title?: string
  subtitle?: string
  status?: string
  /** A document's format, for the icon it is remembered by. */
  format?: string
  actions: EmbeddedAction[]
}

type Message =
  | ({ type: "header" } & EmbeddedHeader)
  | { type: "overlay"; open: boolean; dims: boolean }
  | { type: "navigate"; path: string; title?: string }
  | { type: "replace"; path: string }
  | { type: "close" }
  | { type: "print" }
  | { type: "download"; path: string; name: string }
  | { type: "download"; name: string; mime: string; data: string }

export type EmbeddedEvent =
  | { type: "action"; id: string }
  | { type: "back" }
  | { type: "theme"; mode: "light" | "dark" }

type Dispatch = (event: EmbeddedEvent) => void

const page = window as Window & {
  __worktableApp?: EmbeddedStart
  ReactNativeWebView?: { postMessage: (message: string) => void }
  worktableApp?: { waiting?: EmbeddedEvent[]; dispatch: Dispatch }
}

const nonce = page.__worktableApp?.nonce

/**
 * Whether the app listens. When it doesn't, the page still shows without the
 * web app around it, and its links work as a browser's do.
 */
export function connected(): boolean {
  return typeof nonce === "string" && page.ReactNativeWebView !== undefined
}

export function send(message: Message): void {
  if (!connected()) return
  page.ReactNativeWebView!.postMessage(
    JSON.stringify({ worktable: 1, nonce, ...message })
  )
}

/** Answer the app, starting with what it asked while the page loaded. */
export function receive(dispatch: Dispatch): void {
  const waiting = page.worktableApp?.waiting ?? []
  page.worktableApp = { dispatch }
  for (const event of waiting) dispatch(event)
}
