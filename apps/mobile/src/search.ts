import type { SkillLibraryRef } from "../../../packages/types/src/skills"
import { useEffect, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { HomeFeed } from "../../../packages/types/src/activity"
import type { Row } from "./model"
import {
  type Conversation,
  homeFeed,
  spaceFeed,
  useRead,
  useSpaces,
} from "./session"
import { docRow } from "./work"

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
  /** It, or its Space, was put away. */
  archived?: boolean
  /** A skill's Doc, which opens in the Library. */
  skill?: { id: string; library: SkillLibraryRef; libraryName?: string }
}
type Found = {
  results: Hit[]
  indexing?: boolean
  /** Words found in place of misspelled ones. */
  corrected?: string[]
}
/** What someone looks for, when not everything. */
export type Kind = "doc" | "html" | "drawing" | "file" | "record" | "thread"

export function useSearch(
  query: string,
  opts: {
    space?: string
    thread?: Conversation
    kind?: Kind | "linkable"
    /** Also what was put away, after the rest. */
    archived?: boolean
  }
) {
  const [text, set] = useState("")
  useEffect(() => {
    const timer = setTimeout(() => set(query.trim()), 250)
    return () => clearTimeout(timer)
  }, [query])
  const where = opts.thread?.space || opts.space
  const kind = opts.thread
    ? "thread"
    : opts.kind === "linkable"
      ? "doc,html,drawing,file"
      : opts.kind
  const path =
    "search?query=" +
    encodeURIComponent(text) +
    "&documentMode=common&maxResults=40" +
    (opts.archived ? "&includeArchived=true&archivedLast=true" : "") +
    (opts.thread ? "&threadId=" + encodeURIComponent(opts.thread.id) : "") +
    (where ? "&spaceId=" + encodeURIComponent(where) : "") +
    (kind ? "&kinds=" + kind : "")
  const result = useRead<Found>(path, !!text)
  // The server answers with what it has while it is still reading everything.
  const { refetch } = result
  const indexing = !!text && result.data?.indexing
  useEffect(() => {
    if (!indexing) return
    const timer = setInterval(() => void refetch(), 2000)
    return () => clearInterval(timer)
  }, [indexing, refetch])
  // What was found stays until there is something to put in its place, so the
  // list doesn't come and go with every letter.
  const last = useRef<Found>(undefined)
  if (!query.trim()) last.current = undefined
  else if (result.data) last.current = result.data
  return {
    ...result,
    data: result.data ?? last.current,
    waiting: text !== query.trim() || result.isFetching,
  }
}

/** The Docs that changed last, from what Home or the Space already read. */
export function useRecentDocs(space?: string) {
  const cache = useQueryClient()
  const spaces = useSpaces().rows
  return useMemo(() => {
    const feed =
      cache.getQueryData<HomeFeed>([space ? spaceFeed(space) : homeFeed]) ??
      cache.getQueryData<HomeFeed>([homeFeed])
    const found = new Map<string, Row>()
    for (const run of feed?.runs ?? []) {
      const place = spaces.find((row) => row.spaceId === run.spaceId)
      if (!place) continue
      for (const doc of run.docs) {
        const row = docRow(run.spaceId, doc, place.title)
        if (!found.has(row.path)) found.set(row.path, row)
      }
    }
    return [...found.values()].slice(0, 6)
  }, [cache, space, spaces])
}
