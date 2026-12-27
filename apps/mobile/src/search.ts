import { useState, useEffect } from "react"
import { type Conversation, useRead } from "./session"
export type Hit = {
  type: "doc" | "record" | "thread"
  spaceId?: string
  path?: string
  collectionId?: string
  recordId?: string
  title: string
  excerpt?: string
  format?: { id: string }
  messageId?: string
  threadId?: string
  author?: string
}
export function useSearch(
  query: string,
  opts: {
    space?: string
    thread?: Conversation
    threads?: boolean
    docs?: boolean
  }
) {
  const [text, set] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => set(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])
  const where = opts.thread?.space || opts.space
  const path =
    "search?query=" +
    encodeURIComponent(text) +
    "&documentMode=common&maxResults=40" +
    (opts.thread ? "&threadId=" + encodeURIComponent(opts.thread.id) : "") +
    (where ? "&spaceId=" + encodeURIComponent(where) : "") +
    (opts.threads || opts.thread
      ? "&kinds=thread"
      : opts.docs
        ? "&kinds=doc"
        : "")
  const result = useRead<{
    results: Hit[]
    indexing?: boolean
    /** Words found in place of misspelled ones. */
    corrected?: string[]
  }>(path, !!text)
  return { ...result, waiting: text !== query.trim() || result.isFetching }
}
