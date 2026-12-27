import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { AppState, Platform } from "react-native"
import {
  QueryClient,
  QueryClientProvider,
  QueryCache,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import { randomUUID } from "expo-crypto"
import { watchPlaceMark } from "../../web/src/lib/thread-place-mark"
import type {
  Thread,
  ThreadActivity,
  ThreadHeldTurn,
  ThreadListItem,
  ThreadLocation,
  ThreadOpenAsk,
  ThreadReadResult,
  ParticipantRef,
} from "../../../packages/types/src/threads"
import {
  noteThreadChatEvent,
  withLiveChat,
} from "../../../packages/types/src/thread-chat"
import {
  continueThread,
  withListActivity,
  withThreadActivity,
  withThreadPayload,
} from "../../../packages/types/src/thread-updates"
import { device, request, RequestError } from "./device"
import { flushHeld } from "./held"
import { homeSections, pending, type Row } from "./model"
import { useClosed } from "./questions"
import {
  base,
  refresh,
  scopeOf,
  sharedFiles,
  threadList,
  threadLists,
  type Conversation,
  type Workspace,
  homeFeed,
} from "./routes"
import { seenStore, type Seen } from "./seen"
import { sendingFor, SendingContext, type Sending } from "./sending"
export * from "./routes"

export type Participant = ParticipantRef & {
  defaultIdentityId: string
  platform?: string
  icon?: string
}
export type Item =
  { kind: "thread"; value: Conversation } | { kind: "web"; path: string }
type Connection = { origin: string; workspace: Workspace }
const Context = createContext<Connection>({
  origin: "",
  workspace: { id: "", name: "Worktable" },
})
const SeenContext = createContext<Seen | undefined>(undefined)
export const useSession = () => useContext(Context)
const Known = createContext<Connection | undefined>(undefined)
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
const threadRoute = /(?:^|\/)threads\/thr_[\w-]+$/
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
/**
 * Read again when someone comes back to a screen the stream says nothing
 * about, unless it was read moments ago.
 */
export function useFresh(route: string, shown: boolean) {
  const cache = useQueryClient()
  useEffect(() => {
    const read = () => {
      const state = cache.getQueryState([route])
      if (
        shown &&
        state?.fetchStatus === "idle" &&
        AppState.currentState === "active" &&
        Date.now() - state.dataUpdatedAt > 20000
      )
        refresh(cache, route)
    }
    read()
    const app = AppState.addEventListener("change", read)
    return () => app.remove()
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
export function useSpaces() {
  const q = useRead<{ spaces: unknown[] }>("spaces")
  const rows = useMemo(
    () => (q.data ? homeSections(q.data, { runs: [] })[1]!.rows : []),
    [q.data]
  )
  return { ...q, rows }
}
export function usePending() {
  const q = useRead<{ items: unknown[]; total: number }>("pending")
  const closed = useClosed()
  const all = useMemo(() => (q.data ? pending(q.data) : []), [q.data])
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

type Change = {
  type?: string
  error?: string
  threadId?: string
  spaceId?: string
  location?: ThreadLocation
  data?: unknown
  turns?: ThreadHeldTurn[]
  turnsVersion?: number
  openAsks?: ThreadOpenAsk[]
}
function apply(cache: QueryClient, sending: Sending, change: Change) {
  const { type, threadId } = change
  if (type === "participants_update") {
    for (const { queryKey } of cache.getQueryCache().getAll())
      if (String(queryKey[0]).endsWith("threads/participants"))
        void cache.invalidateQueries({ queryKey, exact: true })
    refresh(cache, "workspace")
  } else if (type === "spaces_changed") refresh(cache, "spaces", homeFeed)
  else if (type === "navigation_changed") refresh(cache, "workspace")
  else if (type === "visitor_comments_changed" || type === "pending_changed")
    refresh(cache, "pending")
  if (!type?.startsWith("thread_") || threadId?.startsWith("ann_")) return
  if (!threadId) {
    // Something changed for every thread, the ones read before included.
    if (type === "thread_update")
      for (const { queryKey } of cache.getQueryCache().getAll())
        if (threadRoute.test(String(queryKey[0])))
          void cache.invalidateQueries({ queryKey, exact: true })
    if (type !== "thread_places") refresh(cache, ...threadLists, "pending")
    return
  }
  const space =
    change.location?.kind === "space" ? change.location.spaceId : change.spaceId
  const location: ThreadLocation = space
    ? { kind: "space", spaceId: space }
    : { kind: "worktable" }
  const path = base(space) + "/" + threadId
  const patch = (change: (read: ThreadReadResult) => ThreadReadResult) =>
    cache.setQueryData<ThreadReadResult>([path], (read) =>
      read ? change(read) : read
    )
  // Who has read it, who is working in it and what it still waits on.
  if (noteThreadChatEvent(location, { ...change, type, threadId }))
    patch((read) => withLiveChat(location, read))
  switch (type) {
    case "thread_update":
      // Each change comes twice: with the thread for whoever has it open, then
      // without, for the lists.
      if (change.data)
        patch((read) => withThreadPayload(read, change.data as Thread))
      else refresh(cache, ...threadLists, "pending")
      refresh(cache, sharedFiles(path))
      sending.outbox.changed(threadId)
      break
    case "thread_activity": {
      const activity = change.data as ThreadActivity | undefined
      if (!activity?.messageId) {
        refresh(cache, ...threadLists, path)
        break
      }
      patch((read) => withThreadActivity(read, activity))
      const messages = cache.getQueryData<ThreadReadResult>([path])?.thread
        .messages
      cache.setQueryData<{ threads: ThreadListItem[] }>(
        [threadList],
        (list) =>
          list && {
            ...list,
            threads: withListActivity(
              list.threads,
              location,
              threadId,
              activity,
              messages
            ),
          }
      )
      if (activity.state !== "working" && activity.state !== "receiving")
        refresh(cache, "pending")
      break
    }
    case "thread_guests_changed":
      patch((read) => ({ ...read, hasGuests: true }))
      refresh(cache, ...threadLists, "pending", path)
      break
    case "thread_deleted":
      refresh(cache, ...threadLists, "pending", path)
  }
}

function Stream({
  children,
  sending,
  expire,
  changed,
}: {
  children: ReactNode
  sending: Sending
  expire: () => void
  changed: (workspace: Workspace) => void
}) {
  const { origin, workspace } = useSession()
  const cache = useQueryClient()
  const [live, setLive] = useState(false)
  const [offline, setOffline] = useState(false)
  const calls = useRef({ expire, changed })
  calls.current = { expire, changed }
  useEffect(() => {
    if (!origin) return
    let id = "",
      stopped = false,
      attempts = 0,
      missed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // A connection that never opens doesn't always say so.
    let patience: ReturnType<typeof setTimeout> | undefined
    function disconnect() {
      clearTimeout(timer)
      clearTimeout(patience)
      id = ""
      setLive(false)
      void device.listen("", "").catch(() => {})
    }
    function failed() {
      if (!id || stopped) return
      clearTimeout(patience)
      id = ""
      setLive(false)
      setOffline(true)
      missed = true
      timer = setTimeout(start, Math.min(30000, 1000 * 2 ** attempts++))
    }
    function start() {
      clearTimeout(timer)
      if (stopped || id || AppState.currentState === "background") return
      const expected = (id = randomUUID())
      patience = setTimeout(() => {
        if (id === expected) setOffline(true)
      }, 6000)
      void device.listen(origin, id).catch(() => {
        if (id === expected) failed()
      })
    }
    function again() {
      attempts = 0
      start()
      sending.outbox.wake()
    }
    const changes = device.addListener("change", (event) => {
      if (stopped || !id || event.id !== id) return
      if (!event.data) return failed()
      let change: Change
      try {
        change = JSON.parse(event.data)
      } catch {
        return
      }
      if (change?.type === "subscribed") {
        clearTimeout(patience)
        attempts = 0
        setLive(true)
        setOffline(false)
        // Whatever is on screen reads again; the rest does when it's opened.
        if (missed)
          void cache.invalidateQueries({
            predicate: ({ queryKey }) =>
              !/^(?:notes$|search\?)/.test(String(queryKey[0])),
          })
        missed = false
        sending.outbox.wake()
      } else if (
        change?.type === "team_access" ||
        (change?.type === "error" && change.error === "Credential revoked")
      )
        calls.current.expire()
      else apply(cache, sending, change)
    })
    const network = device.addListener("network", ({ online }) => {
      if (online && !id) again()
    })
    function restoreAlerts() {
      if (Platform.OS === "android" && Number(Platform.Version) >= 26)
        void device
          .alerts(origin, scopeOf(workspace), "restore")
          .catch(() => {})
    }
    if (AppState.currentState === "active") restoreAlerts()
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        missed = true
        sending.outbox.hurry()
        disconnect()
      }
      if (state === "active") {
        again()
        restoreAlerts()
      }
    })
    // A message that got through says the server is back before a retry does.
    const arrived = sending.arrived(() => {
      if (!id) again()
    })
    start()
    sending.outbox.wake()
    return () => {
      stopped = true
      arrived()
      app.remove()
      changes.remove()
      network.remove()
      disconnect()
    }
  }, [origin, cache, sending])
  const check = useRead<Workspace>("workspace", !!origin)
  useEffect(() => {
    if (!check.data || check.data === workspace) return
    // Another Worktable at this address is not the one someone signed in to.
    if (check.data.id !== workspace.id) calls.current.expire()
    else calls.current.changed(check.data)
  }, [check.data])
  const known = useMemo(
    () => ({ origin, workspace: check.data ?? workspace }),
    [origin, check.data, workspace]
  )
  return (
    <Live.Provider value={live}>
      <Offline.Provider value={offline && !live}>
        <Known.Provider value={known}>{children}</Known.Provider>
      </Offline.Provider>
    </Live.Provider>
  )
}

export function Session({
  connection,
  children,
  expire,
  changed,
}: {
  connection: Connection
  children: ReactNode
  expire: () => void
  changed: (workspace: Workspace) => void
}) {
  const [{ client, seen, sending }] = useState(() => {
    const { origin, workspace } = connection
    const queryCache = new QueryCache({
      onError: (e) => {
        if (e instanceof RequestError && e.message === "signIn") expire()
      },
    })
    const client = new QueryClient({
      queryCache,
      defaultOptions: {
        queries: {
          staleTime: Infinity,
          // The stream and Android both say when to try again.
          retry: false,
          networkMode: "always",
          gcTime: 1000 * 60 * 30,
        },
      },
    })
    const scope = origin + scopeOf(workspace)
    return {
      client,
      seen: origin ? seenStore(scope) : undefined,
      sending: sendingFor(origin, workspace, scope, client),
    }
  })
  useEffect(() => {
    if (!seen) return
    const stop = seen.watch(client)
    const app = AppState.addEventListener("change", (state) => {
      if (state === "background") seen.flush()
    })
    const timer = setTimeout(() => {
      seen.tidy()
      sending.tidy()
    }, 5000)
    return () => {
      clearTimeout(timer)
      app.remove()
      stop()
      seen.flush()
    }
  }, [seen, sending, client])
  useEffect(
    () => () => {
      flushHeld()
      sending.outbox.close()
      client.clear()
    },
    [client, sending]
  )
  return (
    <Context.Provider value={connection}>
      <SeenContext.Provider value={seen}>
        <SendingContext.Provider value={sending}>
          <QueryClientProvider client={client}>
            <Stream expire={expire} changed={changed} sending={sending}>
              {children}
            </Stream>
          </QueryClientProvider>
        </SendingContext.Provider>
      </SeenContext.Provider>
    </Context.Provider>
  )
}
