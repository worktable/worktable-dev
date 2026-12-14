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

// A code fence, or a table's delimiter row.
const BLOCK_SYNTAX = /^ {0,3}(?:```|~~~)|^ {0,3}\|? *:?-+:? *\|/m

/** Whether Markdown has code or a table, which draw differently once in. */
export function hasThreadBlocks(body: string): boolean {
  return BLOCK_SYNTAX.test(body)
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
