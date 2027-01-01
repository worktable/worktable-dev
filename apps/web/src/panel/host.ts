// The chat app around the panel, through the loader that started this code
// (packages/mcp-router/src/panel-page.ts). Only what the loader provides is
// used here: hosts keep an old loader for a long time.

import type { PanelResponse } from "./wire"

export interface PanelStart {
  guest?: { space: { id: string; name: string }; owner: string }
  worktable?: string
  /** The page to open, as a path in Worktable. */
  href: string
  /** Where a page opens in Worktable itself, with OPEN_MARKER for its path. */
  open: string
  /** This Worktable's name. */
  name?: string
  /** What the first page asks for, already answered. */
  answers?: Record<string, PanelResponse>
  /** When they were answered. */
  at?: number
}

interface Insets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface HostContext {
  theme?: "light" | "dark"
  displayMode?: "inline" | "fullscreen" | "pip"
  availableDisplayModes?: string[]
  /** How far the app's own bars and message box reach over the panel. */
  safeAreaInsets?: Partial<Insets>
}

/** ChatGPT says some of it here, in its own way. */
interface OpenAiGlobals {
  safeArea?: { insets?: Partial<Insets> }
}
const SIDES = ["top", "right", "bottom", "left"] as const

/** The edges the app covers, as the pages' styles read them. */
function applyInsets(): void {
  const { openai } = window as unknown as { openai?: OpenAiGlobals }
  const said = loader.context().safeAreaInsets
  const own = openai?.safeArea?.insets
  for (const side of SIDES) {
    const inset = Math.max(Number(said?.[side]) || 0, Number(own?.[side]) || 0)
    document.documentElement.style.setProperty(
      `--host-inset-${side}`,
      loader.start().guest
        ? `max(${inset}px, env(safe-area-inset-${side}, 0px))`
        : `${inset}px`
    )
  }
}

export function followInsets(): void {
  applyInsets()
  loader.on("ui/notifications/host-context-changed", applyInsets)
  window.addEventListener("openai:set_globals", applyInsets)
}

interface Loader {
  request<T>(method: string, params?: object): Promise<T>
  notify(method: string, params?: object): void
  /** Answers how to stop listening. */
  on(method: string, handler: (params: never) => unknown): () => void
  /** One module of the page code, or one the Worktable adds to it. */
  part(name: string): Promise<Record<string, unknown>>
  call(name: string, args: object): Promise<{ meta: unknown }>
  context(): HostContext
  host(): {
    hostInfo?: { name?: string }
    hostCapabilities?: Record<string, unknown> & {
      worktable?: { space?: boolean }
    }
  } | null
  start(): PanelStart
  ready(): void
}

export const loader = (window as unknown as { WorktablePanel: Loader })
  .WorktablePanel

const OPEN_MARKER = "/__page__"

/** The address of a page in Worktable itself. */
export function worktableUrl(path: string): string {
  const { open } = loader.start()
  const encoded = encodeURIComponent(OPEN_MARKER)
  return open.includes(encoded)
    ? open.replace(encoded, encodeURIComponent(path))
    : open.replace(OPEN_MARKER, path)
}

export function openOutside(url: string): void {
  void loader.request("ui/open-link", { url }).catch(() => {
    // An app that doesn't open links leaves the panel as it is.
  })
}

/** No call is held this long, so one still open was lost on the way. */
const LOST_AFTER_MS = 60_000

export async function callPanel<T>(
  name: string,
  args: object,
  lostAfter = LOST_AFTER_MS
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const lost = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new TypeError("Worktable didn’t answer")),
      lostAfter
    )
  })
  try {
    const { meta } = await Promise.race([loader.call(name, args), lost])
    if ((meta as { status?: number })?.status === 410) endGuestAccess()
    return meta as T
  } catch (error) {
    // Older loaders only pass on the Cloud error's message.
    if (
      (error as { status?: number })?.status === 410 ||
      (error instanceof Error &&
        /^This Space is no longer shared( with you)?\.$/.test(error.message))
    )
      endGuestAccess()
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/** The app's own name, for what the panel says about it. */
export function hostName(): string {
  const name = loader.host()?.hostInfo?.name ?? ""
  if (/chatgpt|openai/i.test(name)) return "ChatGPT"
  if (/claude/i.test(name)) return "Claude"
  return "Chat"
}

/** Whether the app takes what the person points at into the conversation. */
export function canAddToChat(): boolean {
  return Boolean(loader.host()?.hostCapabilities?.["updateModelContext"])
}

/**
 * Give the conversation what the person is looking at. The agent reads it
 * with the person's next message; nothing is sent by itself.
 */
export async function addToChat(input: {
  title: string
  path: string
  quote?: string
}): Promise<void> {
  const text = [
    `The person is looking at ${JSON.stringify(input.title)} in Worktable: ${worktableUrl(input.path)}`,
    ...(input.quote
      ? ["They added this part of it to the conversation:", input.quote]
      : []),
  ].join("\n\n")
  await loader.request("ui/update-model-context", {
    content: [{ type: "text", text }],
  })
}

let ended = false
export function endGuestAccess() {
  if (!loader.start().guest || ended) return
  ended = true
  window.dispatchEvent(new Event("worktable:ended"))
  loader.notify("worktable/ended", {})
}
