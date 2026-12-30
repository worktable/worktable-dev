import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { AppState, Platform } from "react-native"
import {
  QueryCache,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query"
import { randomUUID } from "expo-crypto"
import type {
  Thread,
  ThreadActivity,
  ThreadHeldTurn,
  ThreadListItem,
  ThreadLocation,
  ThreadOpenAsk,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import {
  noteThreadChatEvent,
  withLiveChat,
} from "../../../packages/types/src/thread-chat"
import {
  withListActivity,
  withThreadActivity,
  withThreadPayload,
} from "../../../packages/types/src/thread-updates"
import { device, RequestError } from "./device"
import { flushHeld } from "./held"
import {
  base,
  homeFeed,
  refresh,
  scopeOf,
  sharedFiles,
  threadList,
  threadLists,
  workIn,
  type Workspace,
} from "./routes"
import { seenStore } from "./seen"
import { sendingFor, SendingContext, type Sending } from "./sending"
import {
  Known,
  Live,
  Offline,
  SeenContext,
  SessionContext,
  threadRoute,
  useRead,
  useSession,
  type Connection,
} from "./session"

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
/** Someone did something, so Activity has a new line when it is looked at. */
const activityMoved = (cache: QueryClient) =>
  void cache.invalidateQueries({
    predicate: ({ queryKey }) => String(queryKey[0]).startsWith("activity?"),
    refetchType: "none",
  })
/** Whatever is on screen reads again; the rest does when it's opened. */
const readAgain = (cache: QueryClient) =>
  void cache.invalidateQueries({
    // A file never changes, and reading it again would close it.
    predicate: ({ queryKey }) =>
      queryKey[1] !== "file" &&
      !/^(?:notes$|search\?)/.test(String(queryKey[0])),
  })
function apply(cache: QueryClient, sending: Sending, change: Change) {
  const { type, threadId } = change
  if (type === "participants_update") {
    for (const { queryKey } of cache.getQueryCache().getAll())
      if (String(queryKey[0]).endsWith("threads/participants"))
        void cache.invalidateQueries({ queryKey, exact: true })
    refresh(cache, "workspace")
  } else if (type === "spaces_changed") refresh(cache, "spaces", homeFeed)
  else if (type === "work_changed" && change.spaceId) {
    // Whatever shows it reads it again; the rest does when it's opened.
    activityMoved(cache)
    for (const path of workIn(change.spaceId))
      void cache.invalidateQueries({
        queryKey: [path],
        exact: true,
        refetchType: "none",
      })
  } else if (type === "navigation_changed") refresh(cache, "workspace")
  else if (type === "visitor_comments_changed" || type === "pending_changed") {
    refresh(cache, "pending")
    if (type === "visitor_comments_changed")
      void cache.invalidateQueries({
        predicate: ({ queryKey }) =>
          String(queryKey[0]).includes("/visitor-comments?"),
      })
  }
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
      else {
        refresh(cache, ...threadLists, "pending")
        activityMoved(cache)
      }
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
  // A team's server asks who the app was opened for.
  const member = workspace.teamContext?.memberId ?? ""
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
      void device.listen("", "", "").catch(() => {})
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
      void device.listen(origin, id, member).catch(() => {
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
        if (missed) readAgain(cache)
        missed = false
        sending.outbox.wake()
      } else if (change?.type === "team_access")
        // Someone or something joined, left or can do more or less. Whoever is
        // no longer in the team finds out from the read being refused.
        readAgain(cache)
      else if (
        change?.type === "error" &&
        change.error === "Credential revoked"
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
  }, [origin, member, cache, sending])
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
    <SessionContext.Provider value={connection}>
      <SeenContext.Provider value={seen}>
        <SendingContext.Provider value={sending}>
          <QueryClientProvider client={client}>
            <Stream expire={expire} changed={changed} sending={sending}>
              {children}
            </Stream>
          </QueryClientProvider>
        </SendingContext.Provider>
      </SeenContext.Provider>
    </SessionContext.Provider>
  )
}
