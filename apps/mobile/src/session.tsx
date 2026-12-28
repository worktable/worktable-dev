import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { AppState } from "react-native"
import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query"
import { watchPlaceMark } from "../../web/src/lib/thread-place-mark"
import type {
  ThreadListItem,
  ThreadReadResult,
  ParticipantRef,
} from "../../../packages/types/src/threads"
import { continueThread } from "../../../packages/types/src/thread-updates"
import { request } from "./device"
import { pending, spaceRows, type Row, type Waiting } from "./model"
import { useClosed } from "./questions"
import {
  base,
  refresh,
  threadList,
  type Conversation,
  type Workspace,
} from "./routes"
import { type Seen } from "./seen"
export * from "./routes"

export type Participant = ParticipantRef & {
  defaultIdentityId: string
  platform?: string
  icon?: string
}
export type Item =
  { kind: "thread"; value: Conversation } | { kind: "web"; path: string }
export type Connection = { origin: string; workspace: Workspace }
export const SessionContext = createContext<Connection>({
  origin: "",
  workspace: { id: "", name: "Worktable" },
})
export const SeenContext = createContext<Seen | undefined>(undefined)
export const useSession = () => useContext(SessionContext)
export const Known = createContext<Connection | undefined>(undefined)
/** The Worktable as last read, for the names and pictures in it. */
export const useKnown = () => {
  const known = useContext(Known)
  const session = useSession()
  return known ?? session
}
// The newest message each thread was read up to. Reading is what tells the
// server someone has seen a reply, and one that arrived by itself wasn't read.
const readTo = new WeakMap<QueryClient, Map<string, number>>()
function reading(cache: QueryClient) {
  let map = readTo.get(cache)
  if (!map) readTo.set(cache, (map = new Map()))
  return map
}

/**
 * Marks how far this person has read, as the web app does: once the newest
 * message has been in view for a moment. Returns what to tell when it comes
 * into view or leaves it.
 */
export function usePlace(
  path: string,
  read: ThreadReadResult | undefined,
  shown: boolean
) {
  const { origin, workspace } = useSession()
  const newest = read?.messages.at(-1)?.sequence
  const place = read?.places?.find(
    (place) => place.memberId === read.viewerMemberId
  )?.sequence
  const due =
    shown &&
    !!(read?.places || read?.tellRead) &&
    newest !== undefined &&
    !read.hasNewer &&
    (place ?? 0) < newest
  const inView = useRef(true)
  const tell = useRef<(inView: boolean) => void>(undefined)
  const epoch = workspace.contentEpoch
  useEffect(() => {
    if (!due) return
    return watchPlaceMark(
      {
        visible: () => AppState.currentState === "active",
        onVisibilityChange: (listener) => {
          const app = AppState.addEventListener("change", listener)
          return () => app.remove()
        },
        observeNewest: (listener) => {
          tell.current = listener
          listener(inView.current)
          return () => {
            tell.current = undefined
          }
        },
      },
      () => request(origin, path + "/place", "PUT", { sequence: newest }, epoch)
    )
  }, [due, newest, origin, path, epoch])
  return useCallback((next: boolean) => {
    if (inView.current === next) return
    inView.current = next
    tell.current?.(next)
  }, [])
}

/** Say that the replies now on screen have been seen. */
export function useSeenReplies(
  route: string,
  read: ThreadReadResult | undefined,
  ready: boolean
) {
  const { origin } = useSession()
  const cache = useQueryClient()
  const last = read?.messages.findLast(
    (message) => message.authorMemberId !== read.viewerMemberId
  )?.sequence
  useEffect(() => {
    const seen = reading(cache)
    if (!ready || last === undefined || (seen.get(route) ?? -1) >= last) return
    const before = seen.get(route)
    seen.set(route, last)
    void request(origin, route + "?after=" + (last - 1)).then(
      () => refresh(cache, "pending"),
      () => {
        if (before === undefined) seen.delete(route)
        else seen.set(route, before)
      }
    )
  }, [cache, origin, route, last, ready])
}
export const threadRoute = /(?:^|\/)threads\/thr_[\w-]+$/
export function useRead<T>(route: string, enabled = true) {
  const { origin } = useSession()
  const seen = useContext(SeenContext)
  const cache = useQueryClient()
  return useQuery({
    queryKey: [route],
    queryFn: async () => {
      const read = await request<T>(origin, route)
      if (!threadRoute.test(route)) return read
      const last = (read as ThreadReadResult).messages.at(-1)
      if (last) reading(cache).set(route, last.sequence)
      // The stream can bring something newer while a slow read is on its way.
      const held = cache.getQueryData<ThreadReadResult>([route])
      if (
        held &&
        held.thread.revision > (read as ThreadReadResult).thread.revision
      )
        return held as T
      // Older messages someone scrolled up to stay when the thread is read again.
      return continueThread(
        read as ThreadReadResult,
        cache.getQueryData<ThreadReadResult>([route])
      ) as T
    },
    enabled: !!origin && enabled,
    // The stream says when something changes. What this phone saved earlier
    // counts as old from the start, so it shows at once and is read again.
    initialData: () => seen?.read<T>(route),
    initialDataUpdatedAt: 0,
    staleTime: (query) =>
      route.startsWith("search?")
        ? 15000
        : query.state.dataUpdatedAt
          ? Infinity
          : 0,
  })
}
/** At the soonest this long after the last read. An agent can save often. */
const between = 4000
/**
 * Keeps what is on screen up to date: read again when the server says it
 * changed, and when someone comes back to it after a while.
 */
export function useFresh(route: string, shown: boolean) {
  const cache = useQueryClient()
  useEffect(() => {
    if (!shown) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const state = () => cache.getQueryState([route])
    const read = () => {
      timer = undefined
      const now = state()
      if (
        now?.fetchStatus === "idle" &&
        AppState.currentState === "active" &&
        (now.isInvalidated || Date.now() - now.dataUpdatedAt > 20000)
      )
        refresh(cache, route)
    }
    read()
    const app = AppState.addEventListener("change", read)
    const stop = cache.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "invalidate" &&
        event.query.queryKey[0] === route
      )
        timer ??= setTimeout(
          read,
          Math.max(500, (state()?.dataUpdatedAt ?? 0) + between - Date.now())
        )
    })
    return () => {
      clearTimeout(timer)
      app.remove()
      stop()
    }
  }, [cache, route, shown])
}
/** A pull to refresh. Reading again on its own never shows a spinner. */
export function usePull(...reads: { refetch: () => Promise<unknown> }[]) {
  const [refreshing, set] = useState(false)
  return {
    refreshing,
    onRefresh: () => {
      set(true)
      void Promise.all(reads.map((read) => read.refetch())).finally(() =>
        set(false)
      )
    },
  }
}
/** What is made of an answer, once however many rows ask for it. */
function once<T extends object, R>(make: (value: T) => R[]) {
  const made = new WeakMap<T, R[]>()
  const none: R[] = []
  return (value: T | undefined) => {
    if (!value) return none
    let rows = made.get(value)
    if (!rows) made.set(value, (rows = make(value)))
    return rows
  }
}
const spacesIn = once<object, Row>((data) => spaceRows(data))
const pendingIn = once<object, Waiting>(pending)
export function useSpaces() {
  const q = useRead<{ spaces: unknown[] }>("spaces")
  const rows = spacesIn(q.data)
  return { ...q, rows }
}
export function usePending() {
  const q = useRead<{ items: unknown[]; total: number }>("pending")
  const closed = useClosed()
  const all = pendingIn(q.data)
  const rows = useMemo(
    () =>
      all.filter(
        (row) => !closed.has(row.id) && !closed.has(row.messageId ?? "")
      ),
    [all, closed]
  )
  const total = (q.data?.total ?? 0) - (all.length - rows.length)
  return { ...q, rows, total }
}
export function useThreads() {
  return useRead<{ threads: ThreadListItem[] }>(threadList)
}
export function usePeople(space?: string, enabled = true) {
  return useRead<{
    participants: Participant[]
    presentations?: Record<
      string,
      { icon?: string; platform?: string; name?: string }
    >
  }>(base(space) + "/participants", enabled)
}
export function fromRow(row: Row): Item {
  if (row.threadId && row.kind === "thread")
    return {
      kind: "thread",
      value: {
        id: row.threadId,
        title: row.title,
        space: row.spaceId,
        target: row.messageId,
      },
    }
  return { kind: "web", path: row.path }
}
/** Whether changes are arriving as they happen. */
export const Live = createContext(false)
/** Set once the server couldn't be reached, not while a connection opens. */
export const Offline = createContext(false)
