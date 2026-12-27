import { Directory, File, Paths } from "expo-file-system"
import { savedOrigin } from "./device"
import type { QueryClient } from "@tanstack/react-query"
import type { ThreadReadResult } from "../../../packages/types/src/threads"

// What this phone last saw of a Worktable, so a screen has something to show
// before the server answers and when it can't. Never the source of a decision:
// everything read from here is asked for again as soon as it's on screen.
const root = new Directory(Paths.document, "seen-v1")
const kept =
  /^(?:workspace|home\?\S+|spaces|pending|threads\?archived=exclude|(?:spaces\/[^/]+\/)?threads\/(?:participants|thr_[\w-]+)|spaces\/[^/]+(?:\/(?:documents|records))?)$/
const threadLimit = 80
const messageLimit = 60

// Names files only. The whole key is stored inside and compared.
export function digest(text: string) {
  let a = 0xdeadbeef,
    b = 0x41c6ce57
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  a =
    Math.imul(a ^ (a >>> 16), 2246822507) ^
    Math.imul(b ^ (b >>> 13), 3266489909)
  b =
    Math.imul(b ^ (b >>> 16), 2246822507) ^
    Math.imul(a ^ (a >>> 13), 3266489909)
  return (
    (b >>> 0).toString(16).padStart(8, "0") +
    (a >>> 0).toString(16).padStart(8, "0")
  )
}

function shorten(value: unknown) {
  const read = value as ThreadReadResult
  if (!Array.isArray(read?.messages) || read.messages.length <= messageLimit)
    return value
  const messages = read.messages.slice(-messageLimit)
  return {
    ...read,
    messages,
    thread: { ...read.thread, messages },
    oldestCursor: messages[0]!.sequence,
    hasOlder: true,
  }
}

export function seenStore(scope: string) {
  const folder = new Directory(root, digest(scope))
  const waiting = new Map<string, unknown>()
  let timer: ReturnType<typeof setTimeout> | undefined
  const file = (key: string) => new File(folder, digest(key) + ".json")
  function flush() {
    clearTimeout(timer)
    timer = undefined
    // Nothing is written back once the Worktable is forgotten.
    if (!waiting.size || !savedOrigin()) return
    try {
      if (!folder.exists)
        folder.create({ intermediates: true, idempotent: true })
      for (const [key, data] of waiting)
        file(key).writeSync(JSON.stringify({ key, data: shorten(data) }))
    } catch {
      // A full disk costs the saved copy, not the screen.
    }
    waiting.clear()
  }
  return {
    read<T>(key: string): T | undefined {
      if (!kept.test(key)) return
      try {
        const saved = file(key)
        if (!saved.exists) return
        const value = JSON.parse(saved.textSync()) as { key: string; data: T }
        return value.key === key ? value.data : undefined
      } catch {
        return
      }
    },
    /** Keep a copy of each answer as it arrives. */
    watch(client: QueryClient) {
      return client.getQueryCache().subscribe((event) => {
        const key = String(event.query.queryKey[0])
        if (
          event.type !== "updated" ||
          event.action.type !== "success" ||
          !kept.test(key)
        )
          return
        waiting.set(key, event.query.state.data)
        timer ??= setTimeout(flush, 1500)
      })
    },
    flush,
    remove(key: string) {
      waiting.delete(key)
      try {
        if (file(key).exists) file(key).delete()
      } catch {}
    },
    /** Drop other accounts' copies and the threads opened longest ago. */
    tidy() {
      try {
        if (!root.exists) return
        for (const item of root.list())
          if (item instanceof Directory && item.name !== folder.name)
            item.delete()
        if (!folder.exists) return
        const files = folder
          .list()
          .filter((item) => item instanceof File)
          .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0))
        for (const old of files.slice(threadLimit)) old.delete()
      } catch {}
    },
  }
}
export type Seen = ReturnType<typeof seenStore>
