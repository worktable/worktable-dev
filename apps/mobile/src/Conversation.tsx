import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Platform,
  Text,
  View,
} from "react-native"
import { growFrom } from "./anchor"
import { Alert } from "./alert"
import { useQueryClient } from "@tanstack/react-query"
import { useIsFocused } from "@react-navigation/native"
import { selectionAsync } from "expo-haptics"
import ArrowDown from "lucide-react-native/icons/arrow-down"
import SearchIcon from "lucide-react-native/icons/search"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import { directAgentIdentity } from "../../../packages/types/src/thread-compose"
import type {
  ThreadActivity,
  ThreadHeldTurn,
  ThreadMember,
  ThreadMessage,
  ThreadReadResult,
} from "../../../packages/types/src/threads"
import {
  failureCounts,
  nextTurnEnd,
  waitingAsks,
  withLiveChat,
  workingMembers,
} from "../../../packages/types/src/thread-chat"
import { continueThread } from "../../../packages/types/src/thread-updates"
import { markdownPlainText } from "../../../packages/types/src/markdown"
import { useFollow, type Screen } from "./navigation"
import {
  base,
  detail,
  Live,
  Offline,
  usePeople,
  usePlace,
  useRead,
  useSeenReplies,
  useSession,
} from "./session"
import { preview, threadPath } from "./model"
import { dayLabel } from "./dates"
import { request } from "./device"
import { Between, useEdges } from "./edges"
import { FloatingButton } from "./Glass"
import { Failure } from "./states"
import { Bar, Empty, layout as s, radius, useColors } from "./ui"
import {
  Working,
  MessageRow,
  OutgoingRow,
  type MessageActions,
} from "./Message"
import { SelectWords, type WordSelection } from "./SelectWords"
import { Composer } from "./Composer"
import { CommentBox, type Commenting } from "./Commenting"
import { Docked } from "./Docked"
import { FailureSheet, MessageSheet } from "./MessageSheet"
import { useThreadChanges } from "./thread-changes"
import { KeyboardRoom, usualBar } from "./KeyboardRoom"
import { NoBlur, ScrollFade } from "./PageScroll"
import { useClosed, useQuestions } from "./questions"
import { noteRecent } from "./recent"
import {
  messageQuestion,
  questionMessage,
} from "../../../packages/types/src/thread-questions"
import { newThreadDraft, nextThreadDraft } from "./drafts"
import type { Draft } from "./message"
import { UnsentSheet } from "./Queued"
import { held, useOutgoing, useSending, type Job } from "./sending"
import { ThreadSheet } from "./ThreadSheet"
import { WorktableView } from "./WorktableView"

type Row = { key: string; at: number; author?: string } & (
  | { message: ThreadMessage; job?: undefined }
  | { job: Job; message?: undefined }
)
/** Nothing at first: most threads are here before a spinner would be. */
function Opening() {
  const c = useColors()
  const [slow, set] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => set(true), 400)
    return () => clearTimeout(timer)
  }, [])
  return (
    <View style={[s.fill, s.center]}>
      {slow && <ActivityIndicator color={c.focus} />}
    </View>
  )
}

const none: ThreadHeldTurn[] = []
/** Who holds a turn now, counted again as each hold runs out. */
function useWorking(turns: ThreadHeldTurn[] | undefined) {
  const [now, setNow] = useState(() => Date.now())
  const end = nextTurnEnd(turns ?? none, now)
  useEffect(() => {
    if (end === undefined) return
    const timer = setTimeout(() => setNow(Date.now()), end - Date.now() + 50)
    return () => clearTimeout(timer)
  }, [end])
  return useMemo(() => turns && workingMembers(turns, now), [turns, now])
}

type Menu =
  | { kind: "details"; people?: boolean }
  | { kind: "message"; message: ThreadMessage }
  | { kind: "failure"; activity: ThreadActivity }
  | { kind: "unsent"; key: string }

export function ConversationView({
  route,
  navigation: nav,
}: Screen<"Conversation">) {
  const t = route.params,
    // No server id yet: its first message is still on its way.
    starting = !t.id,
    path = detail(t),
    c = useColors(),
    cache = useQueryClient(),
    { origin, workspace } = useSession(),
    { rowKey, arrived } = useSending()
  const focused = useIsFocused()
  const edges = useEdges()
  const [bar, setBar] = useState(usualBar)
  /** How much of the end of the list is behind what stands over it. */
  const behind = bar + edges.bottom
  // Reading a thread acknowledges replies. An inactive screen should become
  // stale but must not fetch while another view covers it.
  const q = useRead<ThreadReadResult>(path, focused && !starting),
    space = t.space,
    // Never behind what the stream already showed, whichever read came last.
    read = useMemo(
      () =>
        q.data &&
        withLiveChat(
          space ? { kind: "space", spaceId: space } : { kind: "worktable" },
          q.data
        ),
      [q.data, space]
    ),
    thread = read?.thread,
    people = usePeople(t.space),
    live = useContext(Live),
    offline = useContext(Offline)
  useSeenReplies(path, read, focused && !starting && !q.isFetching)
  const place = usePlace(path, read, focused && !starting && !q.isFetching)
  // What comes after the thread was first read here grows in, once each.
  const settled = useRef<{ newest: number; at: number; seen: Set<string> }>(
    undefined
  )
  if (!settled.current && (starting || (read && !q.isFetching)))
    settled.current = {
      newest: read?.messages.at(-1)?.sequence ?? 0,
      at: Date.now(),
      seen: new Set(),
    }
  const named = read?.thread.title
  useEffect(() => {
    if (!starting && named) noteRecent(threadPath(t.id, t.space), named)
  }, [starting, named, t.id, t.space])
  const jobs = useOutgoing(starting ? undefined : t.id)
  const outgoing = useMemo(
    () => jobs.filter((job) => !held(job) && (!starting || job.key === t.job)),
    [jobs, starting, t.job]
  )
  const [first, setFirst] = useState<ThreadMessage>()
  const [paging, setPaging] = useState(false)
  const [target, select] = useState(t.target)
  const [handled, mark] = useState<string>()
  /** The target the newest messages were read again for. */
  const newest = useRef<string>(undefined)
  const [intent, act] = useState<
    | { reply: NonNullable<Draft["reply"]>; answer?: string }
    | { edit: Partial<Draft> }
  >()
  const [menu, setMenu] = useState<Menu>()
  const [comment, annotate] = useState<Commenting>()
  const words = useRef<WordSelection>(null)
  const [away, setAway] = useState(false)
  const [below, setBelow] = useState(false)
  // Most threads go on above, and this is there before they are measured.
  const [above, setAbove] = useState(true)
  const follow = useFollow(nav)
  const list = useRef<FlatList<Row>>(null)
  // The list is inverted. Its top edge moves when the keyboard covers the
  // composer, even if the scroll offset hasn't changed.
  const bounds = useRef({ content: 0, height: 0, offset: 0, hidden: 0 })
  function measure(change: Partial<typeof bounds.current>) {
    const { content, height, offset, hidden } = Object.assign(
      bounds.current,
      change
    )
    if (height && content) setAbove(content - height + hidden - offset > 4)
  }
  /** Puts a message halfway up what the bars and the keyboard leave in sight. */
  const jump = (index: number, animated: boolean) =>
    list.current?.scrollToIndex({
      index,
      animated,
      viewPosition: 0.55,
      viewOffset: 0.45 * behind - 0.55 * (edges.top + bounds.current.hidden),
    })
  const sending = useRef(0)
  const [startedWith] = useState(
    () => jobs.find((job) => job.key === t.job)?.to?.name
  )
  const draftPath = starting ? newThreadDraft(base(t.space), t.job!) : path

  // The thread this screen was waiting for exists now.
  useEffect(() => {
    if (!starting) return
    return arrived(({ job, result }) => {
      if (job.key !== t.job) return
      setFirst(result.message)
      nav.setParams({ id: result.threadId, job: undefined })
    })
  }, [starting, t.job, arrived])

  // The oldest question still asked of this person stands above the message
  // box, not in the thread, until it's answered.
  const closed = useClosed()
  const asking = read?.messages.find(
    (m) =>
      messageQuestion(m) &&
      m.responseRequest?.status === "open" &&
      read.thread.identities.some(
        (i) =>
          i.id === m.responseRequest!.identityId &&
          i.memberId === read.viewerMemberId
      ) &&
      !closed.has(m.id) &&
      // Let go in the Inbox, where it is the thread's one row.
      !closed.has("thread:" + t.id)
  )
  const questions = useQuestions(
    asking && {
      space: t.space,
      thread: t.id,
      title: thread?.title,
      message: asking.id,
      asker:
        thread?.identities.find((i) => i.id === asking.authorIdentityId)
          ?.name ?? "your agent",
      set: messageQuestion(asking)!,
    }
  )
  const askingId = asking?.id
  const rows = useMemo(() => {
    const messages = (read?.messages ?? (first ? [first] : [])).flatMap((m) => {
      const set = messageQuestion(m)
      if (!set) return m
      return m.id === askingId
        ? []
        : { ...m, body: questionMessage(set, { choices: false }) }
    })
    // The server can show a message before it says that it was sent.
    const waiting = new Set(outgoing.map((job) => job.key))
    const all: Row[] = messages.map((message) => ({
      key: waiting.has(message.idempotencyKey)
        ? message.idempotencyKey
        : rowKey(message.id),
      at: Date.parse(message.createdAt),
      author: message.authorIdentityId,
      message,
    }))
    const shown = new Set(all.map((row) => row.key))
    for (const job of outgoing)
      if (!shown.has(job.key)) all.push({ key: job.key, at: job.at, job })
    return all.reverse()
  }, [read?.messages, first, outgoing, rowKey, askingId])

  // Shown now or not, a message is new only once.
  useEffect(() => {
    for (const row of rows) settled.current?.seen.add(row.key)
  }, [rows])

  const viewer = read?.viewerMemberId ?? workspace.person?.id,
    viewerIdentity = read?.viewerIdentityId
  const identities = thread?.identities
  const nameOf = (m: ThreadMessage) =>
    m.guestDelivery?.name ||
    identities?.find((i) => i.id === m.authorIdentityId)?.name ||
    thread?.members.find((p) => p.id === m.authorMemberId)?.name ||
    "Member"
  const look = useCallback(
    (id: string) =>
      people.data?.presentations?.[id] ??
      people.data?.participants.find((p) => p.id === id),
    [people.data]
  )
  const others = thread?.members.filter((m) => m.id !== viewer) ?? []
  const agent = thread
    ? directAgentIdentity(
        thread.members,
        thread.identities.filter((i) => i.status === "active"),
        people.data?.participants || [],
        viewer
      )
    : undefined
  // An agent works on what was asked of it. Its progress on anything answered
  // or handed to someone else since is over.
  const turns = useWorking(read?.turns)
  const progress = useMemo(() => {
    if (turns) {
      const waiting = waitingAsks(read?.openAsks)
      return {
        working: turns,
        failed: new Map(
          read?.activities.flatMap((activity) =>
            failureCounts(activity, waiting)
              ? [[activity.messageId, activity] as const]
              : []
          )
        ),
      }
    }
    // An older server says neither who holds a turn nor what is still asked.
    const open = new Map(
      read?.messages.flatMap((m) =>
        m.responseRequest?.status === "open"
          ? [[m.id, m.responseRequest.identityId] as const]
          : []
      )
    )
    const working = new Set<string>()
    const failed = new Map<string, ThreadActivity>()
    for (const activity of read?.activities ?? []) {
      const asked = open.get(activity.messageId)
      if (!asked || (activity.identityId && activity.identityId !== asked))
        continue
      if (activity.state === "working" || activity.state === "receiving")
        working.add(activity.participantId)
      else if (activity.state === "failed")
        failed.set(activity.messageId, activity)
    }
    return { working, failed }
  }, [turns, read?.messages, read?.activities, read?.openAsks])
  const agents = others.filter((m) => m.kind === "agent")
  const working = new Set(
    live ? agents.flatMap((m) => (progress.working.has(m.id) ? m.id : [])) : []
  )
  // Each member shows under the newest message they have read, unless they
  // wrote it. The person reading never sees themselves.
  const readers = useMemo(() => {
    const found = new Map<string, ThreadMember[]>()
    for (const { memberId, sequence } of read?.places ?? []) {
      const member = read!.thread.members.find((m) => m.id === memberId)
      const message = read!.messages.findLast((m) => m.sequence <= sequence)
      if (
        !member ||
        !message ||
        memberId === read!.viewerMemberId ||
        message.authorMemberId === memberId
      )
        continue
      found.set(message.id, [...(found.get(message.id) ?? []), member])
    }
    return found
  }, [read?.places, read?.messages, read?.thread.members])
  const names = useMemo(
    () => [...new Set(identities?.map((identity) => identity.name))],
    [identities]
  )

  const index = target
    ? rows.findIndex((row) => row.message?.id === target)
    : -1
  useEffect(() => {
    select(t.target)
    mark(undefined)
  }, [t.target, t.jump])
  useEffect(() => {
    if (!read || !target || handled === target) return
    // It's in view already, above the message box.
    if (target === askingId) return mark(target)
    if (index >= 0) {
      const timer = setTimeout(() => {
        jump(index, false)
        mark(target)
      }, 100)
      return () => clearTimeout(timer)
    }
    // A notification can be about a message this phone hasn't read yet. Only
    // what isn't among the newest is further back.
    if (newest.current !== target) {
      newest.current = target
      void q.refetch({ cancelRefetch: false })
    } else if (read.hasOlder && !paging && !q.isFetching) void earlier()
  }, [index, target, read, handled, paging, q.isFetching, askingId])
  useEffect(() => {
    if (!handled) return
    const timer = setTimeout(() => select(undefined), 2600)
    return () => clearTimeout(timer)
  }, [handled])
  async function earlier() {
    if (paging || !read?.hasOlder) return
    setPaging(true)
    try {
      const page = await request<ThreadReadResult>(
        origin,
        path + "?before=" + read.messages[0]!.sequence
      )
      cache.setQueryData<ThreadReadResult>(
        [path],
        (read) => read && continueThread(read, page)
      )
    } catch {
      mark(target)
      Alert.alert("Couldn’t load earlier messages.")
    } finally {
      setPaging(false)
    }
  }
  function reply(m: ThreadMessage, answer?: string) {
    if (comment) return
    setMenu(undefined)
    act({
      answer,
      reply: {
        id: m.id,
        name: m.authorMemberId === viewer ? "You" : nameOf(m),
        body: preview(m.body).slice(0, 140),
        responds:
          m.responseRequest?.status === "open" &&
          m.responseRequest.identityId === viewerIdentity,
      },
    })
  }
  const changes = useThreadChanges(t)
  const about = (message: ThreadMessage, quote: string): Commenting => ({
    messageId: message.id,
    author: nameOf(message),
    quote,
  })
  // Rows keep one object of actions, so only a row that changed draws again.
  const current = useRef({} as MessageActions)
  current.current = {
    menu: async (message) => {
      // A hold that selected words is not about the message.
      if (await words.current?.selected()) return
      Keyboard.dismiss()
      void selectionAsync().catch(() => {})
      setMenu({ kind: "message", message })
    },
    reply,
    react: (message, emoji) => {
      void selectionAsync().catch(() => {})
      changes.react(message.id, emoji)
    },
    jump: (id) => {
      mark(undefined)
      select(id)
    },
    follow,
    failure: (_, activity) => setMenu({ kind: "failure", activity }),
    details: () => setMenu({ kind: "details", people: true }),
    unsent: (job) => {
      Keyboard.dismiss()
      setMenu({ kind: "unsent", key: job.key })
    },
  }
  const [actions] = useState<MessageActions>(() => ({
    menu: (...args) => current.current.menu(...args),
    reply: (...args) => current.current.reply(...args),
    react: (...args) => current.current.react(...args),
    jump: (...args) => current.current.jump(...args),
    follow: (...args) => current.current.follow(...args),
    failure: (...args) => current.current.failure(...args),
    unsent: (...args) => current.current.unsent(...args),
    details: () => current.current.details(),
  }))

  if (
    read?.hasGuests ||
    thread?.guestAudience ||
    thread?.messages.some((m) => m.guestDelivery)
  ) {
    return (
      <WorktableView
        origin={origin}
        path={threadPath(t.id, t.space, t.target)}
        title={t.title}
      />
    )
  }
  const gone =
    q.isError &&
    "status" in q.error &&
    [403, 404].includes(Number(q.error.status))
  const lost = gone || (q.isError && !read && !rows.length)
  const heading = (
    <Bar
      color={c.chat}
      title={thread?.title || t.title}
      acts={[
        // There from the start, so that the name keeps its place.
        !starting &&
          !lost && {
            label: "Search This Thread",
            icon: SearchIcon,
            onPress: () => nav.push("Search", { thread: t }),
          },
      ]}
      menu={starting || lost ? undefined : () => setMenu({ kind: "details" })}
    />
  )
  if (lost)
    return (
      <>
        {heading}
        <Between style={{ backgroundColor: c.chat }}>
          {gone ? (
            <Empty icon={MessagesSquare} title="This thread isn’t available" />
          ) : (
            <Failure
              title="Couldn’t open this thread"
              retry={() => void q.refetch()}
            />
          )}
        </Between>
      </>
    )

  function render({ item: row, index: i }: { item: Row; index: number }) {
    const above = rows[i + 1]
    const day =
      !above ||
      new Date(row.at).toDateString() !== new Date(above.at).toDateString()
        ? dayLabel(row.at)
        : undefined
    const mine = (row: Row) =>
      !!row.job || row.message.authorMemberId === viewer
    const together = (a: Row | undefined, b: Row | undefined) =>
      !!a &&
      !!b &&
      b.at - a.at < 300000 &&
      new Date(a.at).toDateString() === new Date(b.at).toDateString() &&
      (a.author && b.author ? a.author === b.author : mine(a) && mine(b))
    const grouped = together(above, row)
    const known = settled.current
    const arrives =
      !!known &&
      !known.seen.has(row.key) &&
      (row.job ? row.at > known.at : row.message.sequence > known.newest)
    if (row.job)
      return (
        <OutgoingRow
          job={row.job}
          day={day}
          first={!above && !read?.hasOlder}
          grouped={grouped}
          arrives={arrives}
          names={names}
          offline={offline}
          path={path}
          actions={actions}
        />
      )
    const m = row.message
    const replyTo = m.inReplyTo
      ? read?.messages.find((item) => item.id === m.inReplyTo)
      : undefined
    const request = m.responseRequest
    const asks =
      request && !mine(row) && request.identityId === viewerIdentity
        ? request.status === "open"
          ? "open"
          : "answered"
        : undefined
    const failed = progress.failed.get(m.id)
    return (
      <MessageRow
        message={m}
        who={nameOf(m)}
        look={look(m.authorMemberId)}
        mine={mine(row)}
        day={day}
        first={!above && !read?.hasOlder}
        grouped={grouped}
        arrives={arrives}
        follows={!!m.inReplyTo && m.inReplyTo === above?.message?.id}
        readers={readers.get(m.id)}
        readerLook={look}
        names={names}
        replyTo={replyTo}
        replyName={
          replyTo &&
          (replyTo.authorMemberId === viewer ? "You" : nameOf(replyTo))
        }
        asks={asks}
        selected={
          asks === "answered" && request?.respondedBy
            ? read?.messages
                .find((item) => item.id === request.respondedBy)
                ?.body.trim()
            : undefined
        }
        failed={failed}
        failedName={
          failed &&
          (identities?.find((i) => i.id === failed.identityId)?.name ??
            others.find((o) => o.id === failed.participantId)?.name)
        }
        highlighted={target === m.id}
        commenting={!!comment}
        path={path}
        viewer={viewer}
        actions={actions}
      />
    )
  }
  const unsent =
    menu?.kind === "unsent"
      ? jobs.find((job) => job.key === menu.key)
      : undefined
  const chosen = menu?.kind === "message" ? menu.message : undefined
  const messageOf = (id: string) =>
    rows.find((row) => row.message?.id === id)?.message
  return (
    <>
      {heading}
      <View style={[s.fill, { backgroundColor: c.chat }]}>
        <KeyboardRoom
          onBar={setBar}
          onHiddenChange={(hidden) => measure({ hidden })}
          list={
            !rows.length && !questions ? (
              <Opening />
            ) : (
              <View style={s.fill}>
                <SelectWords
                  ref={words}
                  kept={!!comment}
                  change={({ id, text }) => {
                    const message = messageOf(id)
                    if (message)
                      annotate(
                        (now) => now && { ...now, ...about(message, text) }
                      )
                  }}
                  comment={({ id, text }) => {
                    const message = messageOf(id)
                    if (message) annotate(about(message, text))
                  }}
                  more={(id) => {
                    // The phone's own bar over the words, which is no view of ours.
                    growFrom(undefined)
                    const message = messageOf(id)
                    if (message) actions.menu(message)
                  }}
                >
                  <NoBlur style={s.fill}>
                    <FlatList
                      ref={list}
                      data={rows}
                      renderItem={render}
                      keyExtractor={(row) => row.key}
                      inverted
                      initialNumToRender={12}
                      maxToRenderPerBatch={8}
                      windowSize={11}
                      // Touching the thread or reading back leaves the keyboard open.
                      // An iPhone has no other way to put it away.
                      keyboardDismissMode={
                        Platform.OS === "ios" ? "interactive" : "none"
                      }
                      keyboardShouldPersistTaps={
                        Platform.OS === "ios" ? "handled" : "always"
                      }
                      scrollEventThrottle={64}
                      onLayout={({ nativeEvent }) =>
                        measure({ height: nativeEvent.layout.height })
                      }
                      onScroll={({ nativeEvent }) => {
                        measure({ offset: nativeEvent.contentOffset.y })
                        setAway(nativeEvent.contentOffset.y > 500)
                        setBelow(nativeEvent.contentOffset.y > 4)
                        place(nativeEvent.contentOffset.y < 60)
                      }}
                      // The list keeps its place as it grows, except for what was
                      // just sent from here.
                      onContentSizeChange={(_, content) => {
                        measure({ content })
                        if (Date.now() - sending.current < 1500)
                          list.current?.scrollToOffset({
                            offset: 0,
                            animated: true,
                          })
                      }}
                      onScrollToIndexFailed={({ index, averageItemLength }) => {
                        list.current?.scrollToOffset({
                          offset: index * averageItemLength,
                          animated: false,
                        })
                        setTimeout(() => mark(undefined), 250)
                      }}
                      // Earlier messages are there before someone reaches the end.
                      onEndReachedThreshold={1.5}
                      onEndReached={() => {
                        if (!target && !q.isError) void earlier()
                      }}
                      maintainVisibleContentPosition={{
                        minIndexForVisible: 0,
                        autoscrollToTopThreshold: 60,
                      }}
                      contentContainerStyle={{
                        flexGrow: 1,
                        justifyContent: "flex-end",
                        paddingHorizontal: 16,
                        // Upside down, like the rest of the list.
                        paddingBottom: 16 + edges.top,
                        paddingTop: 16 + behind,
                      }}
                      automaticallyAdjustsScrollIndicatorInsets={false}
                      contentInsetAdjustmentBehavior="never"
                      scrollIndicatorInsets={{ top: behind, bottom: edges.top }}
                      ListFooterComponent={
                        read?.hasOlder ? (
                          <View
                            style={{ height: 48, justifyContent: "center" }}
                          >
                            {paging && <ActivityIndicator color={c.muted} />}
                          </View>
                        ) : undefined
                      }
                      ListHeaderComponent={
                        <>
                          {agents.map((member) => (
                            <Working
                              key={member.id}
                              member={member}
                              look={look(member.id)}
                              open={working.has(member.id)}
                              answered={
                                rows[0]?.message?.authorMemberId === member.id
                              }
                              first={!rows.length}
                              onPress={actions.details}
                            />
                          ))}
                        </>
                      }
                    />
                  </NoBlur>
                </SelectWords>
                {below && (
                  <ScrollFade edge="bottom" color={c.chat} under={behind} />
                )}
                {away && (
                  <FloatingButton
                    icon={ArrowDown}
                    label="Jump to Latest"
                    onPress={() =>
                      list.current?.scrollToOffset({
                        offset: 0,
                        animated: true,
                      })
                    }
                    style={{
                      position: "absolute",
                      alignSelf: "center",
                      bottom: behind + 10,
                    }}
                  />
                )}
              </View>
            )
          }
          bar={
            comment ? (
              <CommentBox
                key={comment.key}
                about={comment}
                path={draftPath}
                close={() => annotate(undefined)}
              />
            ) : (
              <>
                {questions && (
                  <Docked
                    key={questions.message}
                    questions={questions}
                    path={draftPath}
                    follow={follow}
                  />
                )}
                <Composer
                  space={t.space}
                  asked={questions}
                  path={draftPath}
                  agent={agent}
                  startedWith={read ? undefined : startedWith}
                  read={read}
                  // Who a message asks depends on both.
                  waiting={!read || !people.data}
                  autoFocus={starting}
                  seed={t.note}
                  intent={intent}
                  clearIntent={() => act(undefined)}
                  comment={annotate}
                  sent={() => {
                    sending.current = Date.now()
                    list.current?.scrollToOffset({ offset: 0, animated: false })
                  }}
                />
              </>
            )
          }
        />
        {above && rows.length > 0 && (
          <ScrollFade color={c.chat} under={edges.top} />
        )}
        {offline && (
          <Text
            style={[
              s.small,
              {
                position: "absolute",
                top: edges.top + 6,
                alignSelf: "center",
                overflow: "hidden",
                paddingHorizontal: 12,
                paddingVertical: 6,
                borderRadius: radius.control,
                color: c.muted,
                backgroundColor: c.press,
              },
            ]}
          >
            Waiting for connection
          </Text>
        )}
      </View>
      {menu?.kind === "details" && read && (
        <ThreadSheet
          people={menu.people}
          t={t}
          path={path}
          read={read}
          look={look}
          working={working}
          failed={progress.failed}
          close={() => setMenu(undefined)}
          jump={actions.jump}
          follow={follow}
        />
      )}
      {menu?.kind === "failure" && (
        <FailureSheet
          activity={menu.activity}
          change={!!read?.canRename}
          changes={changes}
          close={() => setMenu(undefined)}
        />
      )}
      {unsent && (
        <UnsentSheet
          job={unsent}
          path={starting ? nextThreadDraft : path}
          edited={() => {
            if (starting)
              nav.replace("New", { space: t.space, to: unsent.to?.id })
            // The cursor goes where its words went.
            else act({ edit: {} })
          }}
          gone={starting ? () => nav.goBack() : undefined}
          close={() => setMenu(undefined)}
        />
      )}
      {chosen && read && (
        <MessageSheet
          message={chosen}
          who={chosen.authorMemberId === viewer ? "You" : nameOf(chosen)}
          read={read}
          look={look}
          changes={changes}
          reply={() => reply(chosen)}
          comment={() => {
            annotate(about(chosen, markdownPlainText(chosen.body).trim()))
            const index = rows.findIndex((row) => row.message?.id === chosen.id)
            if (index >= 0) requestAnimationFrame(() => jump(index, true))
          }}
          select={() => void words.current?.select(chosen.id)}
          close={() => setMenu(undefined)}
        />
      )}
    </>
  )
}
