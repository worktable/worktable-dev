import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react"
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native"
import { Alert } from "./alert"
import { useQueryClient } from "@tanstack/react-query"
import { useIsFocused } from "@react-navigation/native"
import { setStringAsync } from "expo-clipboard"
import { randomUUID } from "expo-crypto"
import { selectionAsync } from "expo-haptics"
import ArrowDown from "lucide-react-native/icons/arrow-down"
import AtSign from "lucide-react-native/icons/at-sign"
import Copy from "lucide-react-native/icons/copy"
import More from "lucide-react-native/icons/ellipsis"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Pencil from "lucide-react-native/icons/pencil"
import Quote from "lucide-react-native/icons/quote"
import Reply from "lucide-react-native/icons/reply"
import RotateCw from "lucide-react-native/icons/rotate-cw"
import TextSelect from "lucide-react-native/icons/text-select"
import Trash from "lucide-react-native/icons/trash-2"
import Undo from "lucide-react-native/icons/undo-2"
import X from "lucide-react-native/icons/x"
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
import { withReaction } from "../../../packages/types/src/reactions"
import { markdownPlainText } from "../../../packages/types/src/markdown"
import { useFollow, type Screen } from "./navigation"
import {
  base,
  detail,
  Live,
  Offline,
  refresh,
  threadLists,
  usePeople,
  usePlace,
  useRead,
  useSeenReplies,
  useSession,
} from "./session"
import { preview, threadPath } from "./model"
import { request } from "./device"
import { Failure } from "./states"
import {
  Action,
  Avatar,
  Choice,
  Empty,
  FullScreen,
  Sheet,
  Top,
  layout as s,
  useColors,
  RowLink,
  useKeyboard,
} from "./ui"
import {
  clock,
  dayLabel,
  Working,
  MessageRow,
  OutgoingRow,
  type MessageActions,
} from "./Message"
import { QuoteSource } from "./RichMessage"
import { inPlace, SelectWords, type WordSelection } from "./SelectWords"
import { Composer } from "./Composer"
import { Docked } from "./Docked"
import { KeyboardRoom } from "./KeyboardRoom"
import { useClosed, useQuestions } from "./questions"
import {
  messageQuestion,
  questionMessage,
} from "../../../packages/types/src/thread-questions"
import { newThreadDraft } from "./drafts"
import type { Draft } from "./message"
import { useEditJob } from "./Queued"
import { dropFiles, held, useOutgoing, useSending, type Job } from "./sending"
import { ThreadSheet } from "./ThreadSheet"
import { WorktableView } from "./WorktableView"

type Row = { key: string; at: number; author?: string } & (
  | { message: ThreadMessage; job?: undefined }
  | { job: Job; message?: undefined }
)
const quickReactions = ["👍", "❤️", "😂", "🎉", "👀", "✅"]

// Keep the draft and the selected message in the same timeline. Changing
// passages never rewrites the original message or submits an intermediate reply.
function Comment({
  name,
  quote,
  close,
  save,
}: {
  name: string
  quote: string
  close: () => void
  save: (text: string) => void
}) {
  const [text, set] = useState("")
  const c = useColors()
  // With its words already chosen, what's left is to write.
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  useKeyboard(field, inPlace)
  // Back closes this and keeps what was written, as a draft does.
  const back = useRef(() => {})
  back.current = () => (text.trim() && quote ? save(text.trim()) : close())
  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      back.current()
      return true
    })
    return () => listener.remove()
  }, [])
  return (
    <View
      style={{
        marginHorizontal: 12,
        marginBottom: 10,
        borderRadius: 22,
        padding: 10,
        backgroundColor: c.raised,
        borderColor: c.edge,
        borderWidth: 1,
      }}
    >
      <View style={s.row}>
        <View
          style={[
            s.fill,
            { paddingLeft: 10, borderLeftWidth: 2, borderColor: c.focus },
          ]}
        >
          <QuoteSource name={name} />
          <Text numberOfLines={2} style={[s.detail, { color: c.reading }]}>
            {quote}
          </Text>
        </View>
        <Action compact icon={X} label="Cancel Comment" onPress={close} />
      </View>
      <View style={s.row}>
        <TextInput
          ref={field}
          multiline
          selectionColor={c.focus}
          value={text}
          onChangeText={set}
          placeholder="Add a comment…"
          placeholderTextColor={c.muted}
          accessibilityLabel="Comment"
          style={[
            s.fill,
            s.body,
            {
              color: c.ink,
              paddingHorizontal: 8,
              minHeight: 44,
              maxHeight: 140,
            },
          ]}
        />
        <Action
          label="Add"
          disabled={!text.trim() || !quote}
          onPress={() => save(text.trim())}
        />
      </View>
    </View>
  )
}
function SelectText({ text, close }: { text: string; close: () => void }) {
  const c = useColors()
  return (
    <FullScreen close={close}>
      <Top title="Select Text" back={close} />
      <ScrollView contentContainerStyle={{ padding: 18 }}>
        <Text
          selectable
          selectionColor={c.focus + "55"}
          style={[s.label, { lineHeight: 25, color: c.reading }]}
        >
          {text}
        </Text>
      </ScrollView>
    </FullScreen>
  )
}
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
  | { kind: "details" }
  | { kind: "message"; message: ThreadMessage }
  | { kind: "assign"; message: ThreadMessage }
  | { kind: "failure"; message: ThreadMessage; activity: ThreadActivity }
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
    { outbox, rowKey, arrived } = useSending()
  const focused = useIsFocused()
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
    | { comment: Draft["comments"][number] }
    | { edit: Partial<Draft> }
  >()
  const [menu, setMenu] = useState<Menu>()
  const [comment, annotate] = useState<{
    message: ThreadMessage
    quote: string
  }>()
  const words = useRef<WordSelection>(null)
  const [plain, showPlain] = useState<string>()
  const [away, setAway] = useState(false)
  const [below, setBelow] = useState(false)
  const follow = useFollow(nav)
  const editJob = useEditJob()
  const list = useRef<FlatList<Row>>(null)
  const hidden = useRef(0)
  /** Puts a message halfway up what the keyboard leaves in sight. */
  const jump = (index: number, animated: boolean) =>
    list.current?.scrollToIndex({
      index,
      animated,
      viewPosition: 0.55,
      viewOffset: -0.55 * hidden.current,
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
  async function react(m: ThreadMessage, emoji: string) {
    setMenu(undefined)
    if (!viewer) return
    void selectionAsync().catch(() => {})
    const remove = !!m.reactions?.some(
      (r) => r.by === viewer && r.emoji === emoji
    )
    const me = {
      id: viewer,
      kind: "human" as const,
      name:
        thread?.members.find((member) => member.id === viewer)?.name ?? "You",
    }
    // Shown as it's pressed. The server's copy of the thread follows.
    cache.setQueryData<ThreadReadResult>(
      [path],
      (read) =>
        read && {
          ...read,
          messages: read.messages.map((item) =>
            item.id === m.id
              ? {
                  ...item,
                  reactions: withReaction(
                    item.reactions,
                    me,
                    emoji,
                    remove,
                    new Date().toISOString()
                  ),
                }
              : item
          ),
        }
    )
    try {
      await request(
        origin,
        path + "/messages/" + m.id + "/reactions",
        "POST",
        { emoji, remove },
        workspace.contentEpoch
      )
    } catch {
      refresh(cache, path)
      Alert.alert("Couldn’t update the reaction.")
    }
  }
  async function settle(
    m: ThreadMessage,
    activity: ThreadActivity,
    action: "retry" | "withdraw"
  ) {
    setMenu(undefined)
    try {
      await request(
        origin,
        path + "/messages/" + m.id + "/" + action,
        "POST",
        { identityId: activity.identityId },
        workspace.contentEpoch
      )
    } catch {
      Alert.alert(
        action === "retry"
          ? "Couldn’t try this again."
          : "Couldn’t withdraw this."
      )
    }
    refresh(cache, path, "pending", ...threadLists)
  }
  async function assign(m: ThreadMessage, identityId: string | null) {
    setMenu(undefined)
    try {
      await request(
        origin,
        path + "/messages/" + m.id + "/assignment",
        "PUT",
        { identityId },
        workspace.contentEpoch
      )
    } catch {
      Alert.alert("Couldn’t change who replies.")
    }
    refresh(cache, path, "pending", ...threadLists)
  }
  // Rows keep one object of actions, so only a row that changed draws again.
  const current = useRef({} as MessageActions)
  current.current = {
    menu: (message) => {
      Keyboard.dismiss()
      void selectionAsync().catch(() => {})
      setMenu({ kind: "message", message })
    },
    reply,
    react: (message, emoji) => void react(message, emoji),
    jump: (id) => {
      mark(undefined)
      select(id)
    },
    follow,
    failure: (message, activity) =>
      setMenu({ kind: "failure", message, activity }),
    quote: (quote) => annotate((now) => now && { ...now, quote }),
    details: () => setMenu({ kind: "details" }),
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
    quote: (...args) => current.current.quote(...args),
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
  const sub = others.map((m) => m.name).join(", ")
  const heading = (
    <Top
      title={thread?.title || t.title}
      sub={
        offline
          ? "Waiting for connection"
          : sub && sub !== thread?.title
            ? sub
            : undefined
      }
      onPress={read && (() => setMenu({ kind: "details" }))}
      back={() => nav.goBack()}
      right={
        read && (
          <Action
            icon={More}
            compact
            label="Thread Options"
            onPress={() => setMenu({ kind: "details" })}
          />
        )
      }
    />
  )
  const gone =
    q.isError &&
    "status" in q.error &&
    [403, 404].includes(Number(q.error.status))
  if (gone || (q.isError && !read && !rows.length))
    return (
      <>
        {heading}
        {gone ? (
          <Empty icon={MessagesSquare} title="This thread isn’t available" />
        ) : (
          <Failure
            title="Couldn’t open this thread"
            retry={() => void q.refetch()}
          />
        )}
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
        selecting={!inPlace && comment?.message.id === m.id}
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
          hidden={hidden}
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
                      annotate((now) => now && { message, quote: text })
                  }}
                  comment={({ id, text }) => {
                    const message = messageOf(id)
                    if (message) annotate({ message, quote: text })
                  }}
                  more={(id) => {
                    const message = messageOf(id)
                    if (message) actions.menu(message)
                  }}
                >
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
                    onScroll={({ nativeEvent }) => {
                      setAway(nativeEvent.contentOffset.y > 500)
                      setBelow(nativeEvent.contentOffset.y > 4)
                      place(nativeEvent.contentOffset.y < 60)
                    }}
                    // The list keeps its place as it grows, except for what was
                    // just sent from here.
                    onContentSizeChange={() => {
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
                      paddingBottom: 16,
                      paddingTop: 16,
                    }}
                    ListFooterComponent={
                      read?.hasOlder ? (
                        <View style={{ height: 48, justifyContent: "center" }}>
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
                </SelectWords>
                {/* What goes on below fades out above the composer. */}
                {below && (
                  <View
                    pointerEvents="none"
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      bottom: 0,
                      height: 32,
                      experimental_backgroundImage: `linear-gradient(to bottom, ${c.chat}00, ${c.chat})`,
                    }}
                  />
                )}
                {away && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Jump to Latest"
                    onPress={() =>
                      list.current?.scrollToOffset({
                        offset: 0,
                        animated: true,
                      })
                    }
                    style={({ pressed }) => ({
                      position: "absolute",
                      alignSelf: "center",
                      bottom: 10,
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      alignItems: "center",
                      justifyContent: "center",
                      backgroundColor: pressed ? c.press : c.raised,
                      borderWidth: 1,
                      borderColor: c.edge,
                      elevation: 3,
                    })}
                  >
                    <ArrowDown size={20} color={c.ink} />
                  </Pressable>
                )}
              </View>
            )
          }
          bar={
            comment ? (
              <Comment
                name={nameOf(comment.message)}
                quote={comment.quote}
                close={() => annotate(undefined)}
                save={(text) => {
                  Keyboard.dismiss()
                  act({
                    comment: {
                      key: randomUUID(),
                      messageId: comment.message.id,
                      author: nameOf(comment.message),
                      quote: comment.quote,
                      text,
                    },
                  })
                  annotate(undefined)
                }}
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
                  sent={() => {
                    sending.current = Date.now()
                    list.current?.scrollToOffset({ offset: 0, animated: false })
                  }}
                />
              </>
            )
          }
        />
      </View>
      {menu?.kind === "details" && read && (
        <ThreadSheet
          t={t}
          path={path}
          read={read}
          look={look}
          working={working}
          failed={progress.failed}
          close={() => setMenu(undefined)}
          search={() => {
            setMenu(undefined)
            nav.push("Search", { thread: t })
          }}
          jump={actions.jump}
          follow={follow}
        />
      )}
      {menu?.kind === "failure" && (
        <Sheet title="Didn’t finish" close={() => setMenu(undefined)}>
          <Text
            style={[s.body, s.inset, { color: c.reading, marginBottom: 8 }]}
          >
            {menu.activity.error?.code === "REMOTE_EXECUTION_UNCONFIRMED"
              ? "No reply received. Check the agent before trying again."
              : menu.activity.error?.message ||
                "The agent didn’t receive this message."}
          </Text>
          {read?.canRename && menu.activity.identityId && (
            <>
              <Choice
                icon={RotateCw}
                label="Retry"
                onPress={() =>
                  void settle(menu.message, menu.activity, "retry")
                }
              />
              <Choice
                icon={Undo}
                label="Withdraw"
                onPress={() =>
                  void settle(menu.message, menu.activity, "withdraw")
                }
              />
            </>
          )}
        </Sheet>
      )}
      {unsent && (
        <Sheet
          title={unsent.state === "failed" ? "Not sent" : "Sending"}
          close={() => setMenu(undefined)}
        >
          {!!unsent.error && (
            <Text
              style={[s.body, s.inset, { color: c.muted, marginBottom: 6 }]}
            >
              {unsent.error}
            </Text>
          )}
          <Choice
            icon={RotateCw}
            label="Try Again"
            onPress={() => {
              setMenu(undefined)
              outbox.retry(unsent.key)
            }}
          />
          {!unsent.tried && !unsent.answers && unsent.state !== "sending" && (
            <Choice
              icon={Pencil}
              label="Edit"
              onPress={() => {
                setMenu(undefined)
                const place = starting ? base(t.space) + "/new" : path
                if (!editJob(unsent, place)) return
                if (!starting) act({ edit: {} })
                else nav.replace("New", { space: t.space, to: unsent.to?.id })
              }}
            />
          )}
          {unsent.state !== "sending" && (
            <Choice
              icon={Trash}
              danger
              label="Delete"
              onPress={() => {
                setMenu(undefined)
                outbox.remove(unsent.key)
                dropFiles(unsent.draft.files)
                if (starting) nav.goBack()
              }}
            />
          )}
        </Sheet>
      )}
      {menu?.kind === "assign" && (
        <Sheet title="Assign" close={() => setMenu(undefined)}>
          {[
            ...(identities ?? []).filter(
              (i) => i.status === "active" && i.default
            ),
          ].map((identity) => (
            <RowLink
              key={identity.id}
              title={identity.name}
              leading={
                <Avatar
                  name={identity.name}
                  id={identity.memberId}
                  {...look(identity.memberId)}
                />
              }
              onPress={() => void assign(menu.message, identity.id)}
            />
          ))}
          <Choice
            icon={X}
            label="No One"
            onPress={() => void assign(menu.message, null)}
          />
        </Sheet>
      )}
      {chosen && (
        <Sheet
          title={
            (chosen.authorMemberId === viewer ? "You" : nameOf(chosen)) +
            "  ·  " +
            dayLabel(chosen.createdAt) +
            ", " +
            clock(chosen.createdAt)
          }
          close={() => setMenu(undefined)}
        >
          <View
            style={[
              s.row,
              s.inset,
              { justifyContent: "space-between", gap: 2 },
            ]}
          >
            {quickReactions.map((emoji) => {
              const own = chosen.reactions?.some(
                (r) => r.by === viewer && r.emoji === emoji
              )
              return (
                <Pressable
                  key={emoji}
                  accessibilityRole="button"
                  accessibilityState={{ selected: own }}
                  style={[
                    s.target,
                    { borderRadius: 22 },
                    own && { backgroundColor: c.focus + "1c" },
                  ]}
                  onPress={() => void react(chosen, emoji)}
                >
                  <Text style={{ fontSize: 24 }}>{emoji}</Text>
                </Pressable>
              )
            })}
          </View>
          <Choice icon={Reply} label="Reply" onPress={() => reply(chosen)} />
          {!inPlace && (
            <Choice
              icon={Quote}
              label="Quote and Comment"
              onPress={() => {
                annotate({
                  message: chosen,
                  quote: markdownPlainText(chosen.body),
                })
                setMenu(undefined)
                const index = rows.findIndex(
                  (row) => row.message?.id === chosen.id
                )
                if (index >= 0) requestAnimationFrame(() => jump(index, true))
              }}
            />
          )}
          {(thread?.members.length ?? 0) > 2 && (
            <Choice
              icon={AtSign}
              label="Assign"
              onPress={() => setMenu({ kind: "assign", message: chosen })}
            />
          )}
          <Choice
            icon={Copy}
            label="Copy"
            onPress={() => {
              void setStringAsync(markdownPlainText(chosen.body))
              setMenu(undefined)
            }}
          />
          <Choice
            icon={TextSelect}
            label="Select Text"
            onPress={() => {
              if (inPlace) void words.current?.select(chosen.id)
              else showPlain(markdownPlainText(chosen.body))
              setMenu(undefined)
            }}
          />
        </Sheet>
      )}
      {plain !== undefined && (
        <SelectText text={plain} close={() => showPlain(undefined)} />
      )}
    </>
  )
}
