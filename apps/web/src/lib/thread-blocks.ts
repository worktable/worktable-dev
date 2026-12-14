import { useEffect, useSyncExternalStore } from "react"

/**
 * What a message adds to plain text: code, tables and the image Full screen
 * control, with the Doc controls' styles. A plain thread never loads them.
 */
type ThreadBlocks = typeof import("@/components/threads/thread-message-blocks")

let blocks: ThreadBlocks | undefined
let loading: Promise<ThreadBlocks | undefined> | undefined
const listeners = new Set<() => void>()

/** Resolves without them when they can't load; messages then stay plain. */
export function loadThreadBlocks(): Promise<ThreadBlocks | undefined> {
  loading ??= import("@/components/threads/thread-message-blocks").then(
    (module) => {
      blocks = module
      for (const listener of listeners) listener()
      return module
    },
    () => {
      loading = undefined
      return undefined
    }
  )
  return loading
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const current = () => blocks

/** The blocks once they're in, without asking for them. */
export function useLoadedThreadBlocks(): ThreadBlocks | undefined {
  return useSyncExternalStore(subscribe, current, current)
}

/** The blocks, asking for them if they aren't in yet. */
export function useThreadBlocks(): ThreadBlocks | undefined {
  const loaded = useLoadedThreadBlocks()
  useEffect(() => {
    if (!loaded) void loadThreadBlocks()
  }, [loaded])
  return loaded
}

const TABLE_DELIMITER = /^\|?[ \t]*:?-+:?[ \t]*\|/
const LIST_MARKER = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/

/** A line without the quote markers and list markers it opens with. */
function lineContent(line: string): string {
  let rest = line
  for (;;) {
    const trimmed = rest.trimStart()
    if (trimmed.startsWith(">")) rest = trimmed.slice(1)
    else {
      const marker = LIST_MARKER.exec(trimmed)
      if (!marker) return trimmed
      rest = trimmed.slice(marker[0].length)
    }
  }
}

/**
 * Whether Markdown has code or a table, which draw differently once the
 * blocks are in: a fence or a table's delimiter row, also inside quotes and
 * lists, or code indented after a blank line. Matching more only loads them.
 */
export function hasThreadBlocks(body: string): boolean {
  let blank = true
  for (const line of body.split("\n")) {
    if (blank && /^(?: {4}|\t)[ \t]*\S/.test(line)) return true
    const content = lineContent(line)
    if (
      content.startsWith("```") ||
      content.startsWith("~~~") ||
      TABLE_DELIMITER.test(content)
    )
      return true
    blank = line.trim() === ""
  }
  return false
}

/**
 * A read whose messages show code or a table resolves once the blocks are
 * in, so those messages draw whole rather than changing after they show.
 */
export async function withThreadBlocks<
  T extends { messages: { body: string }[] },
>(read: T): Promise<T> {
  if (!blocks && read.messages.some((message) => hasThreadBlocks(message.body)))
    await loadThreadBlocks()
  return read
}
