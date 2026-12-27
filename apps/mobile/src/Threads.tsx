import {
  memo,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native"
import { Alert } from "./alert"
import Check from "lucide-react-native/icons/check"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Pencil from "lucide-react-native/icons/pencil"
import Plus from "lucide-react-native/icons/plus"
import SearchIcon from "lucide-react-native/icons/search"
import Send from "lucide-react-native/icons/send"
import SquarePen from "lucide-react-native/icons/square-pen"
import Trash from "lucide-react-native/icons/trash-2"
import type { ThreadListItem } from "../../../packages/types/src/threads"
import { threadsInView } from "../../../packages/types/src/thread-updates"
import { preview } from "./model"
import type { Nav, Screen } from "./navigation"
import { usePref } from "./prefs"
import { summary, useEditJob } from "./Queued"
import { dropFiles, useOutgoing, useSending, type Job } from "./sending"
import {
  archiveList,
  base,
  Offline,
  threadList,
  usePending,
  usePeople,
  usePull,
  useRead,
  useSession,
  useSpaces,
  type Conversation,
} from "./session"
import { Busy, Failure, listStyle, Notice, RowBody } from "./states"
import { useScrollTop } from "./tabs"
import { RenameThread, ThreadChoices } from "./ThreadActions"
import {
  Action,
  Avatar,
  Choice,
  Empty,
  RowLink,
  Sheet,
  SpaceIcon,
  Time,
  Top,
  layout as s,
  useColors,
} from "./ui"
import { font } from "./theme"

const views = [
  ["people", "People"],
  ["agents", "Agents"],
  ["all", "All"],
  ["archived", "Archived"],
] as const
type View_ = (typeof views)[number][0]

export function target(item: ThreadListItem): Conversation {
  return {
    id: item.id,
    title: item.title,
    space: item.location.kind === "space" ? item.location.spaceId : undefined,
  }
}

/** How someone looks now: the picture and mark their agent goes by. */
export function useLook() {
  const people = usePeople()
  return (id?: string) => {
    const who =
      people.data?.presentations?.[id ?? ""] ??
      people.data?.participants.find((p) => p.id === id)
    return { platform: who?.platform, icon: who?.icon }
  }
}

export const ThreadLink = memo(function ThreadLink({
  scoped = false,
  thread,
  waiting,
  open,
  menu,
}: {
  scoped?: boolean
  waiting: boolean
  thread: ThreadListItem
  open: (thread: ThreadListItem) => void
  menu?: (thread: ThreadListItem) => void
}) {
  const c = useColors(),
    { workspace } = useSession(),
    look = useLook(),
    spaces = useSpaces()
  const other =
    thread.members.find((m) => m.kind === "agent") ??
    thread.members.find((m) => m.id !== workspace.person?.id) ??
    thread.members[0]
  const space =
    thread.location.kind === "space" ? thread.location.spaceId : undefined
  const location = !scoped && spaces.rows.find((r) => r.spaceId === space)
  const { activity } = thread
  const last = useOutgoing(thread.id).at(-1)
  const worker =
    activity && ["receiving", "working"].includes(activity.state)
      ? thread.members.find(
          (m) => m.kind === "agent" && m.id === activity.participantId
        )
      : undefined
  return (
    <Pressable
      onPress={() => open(thread)}
      onLongPress={menu && (() => menu(thread))}
      accessibilityRole="button"
      accessibilityLabel={[
        thread.title,
        waiting && "In Inbox",
        last && (last.state === "failed" ? "Not Sent" : "Sending"),
        location && location.title,
        worker
          ? worker.name + " is working"
          : preview(thread.lastMessage.excerpt),
      ]
        .filter(Boolean)
        .join(", ")}
      style={({ pressed }) => [
        s.row,
        s.inset,
        { gap: 12, backgroundColor: pressed ? c.field : undefined },
      ]}
    >
      <Avatar
        name={other?.name || thread.title}
        id={other?.id}
        {...look(other?.id)}
      />
      <RowBody>
        <View style={s.row}>
          <Text numberOfLines={1} style={[s.title, s.fill, { color: c.ink }]}>
            {thread.title}
          </Text>
          {waiting && (
            <View
              style={{
                width: 8,
                height: 8,
                backgroundColor: c.focus,
                borderRadius: 4,
              }}
            />
          )}
          <Time at={Date.parse(thread.updatedAt)} />
        </View>
        <View style={[s.row, { gap: 5 }]}>
          {location && <SpaceIcon row={location} size={14} bare />}
          <Text
            numberOfLines={1}
            style={[
              s.detail,
              s.fill,
              {
                fontSize: 14,
                lineHeight: 20,
                color:
                  last?.state === "failed"
                    ? c.warning
                    : !last && (worker || thread.guestReviews)
                      ? c.focus
                      : c.muted,
              },
            ]}
          >
            {location && (
              <Text
                style={{ color: c.recognition(space!, location.color).ink }}
              >
                {location.title} ·{" "}
              </Text>
            )}
            {last
              ? (last.state === "failed" ? "Not Sent: " : "Sending: ") +
                summary(last)
              : worker
                ? worker.name + " is working…"
                : thread.guestReviews
                  ? "Guests need review"
                  : preview(thread.lastMessage.excerpt)}
          </Text>
        </View>
      </RowBody>
    </Pressable>
  )
})

/** Long-press on a thread in a list. */
export function useThreadMenu(archived = false) {
  const [picked, pick] = useState<ThreadListItem>()
  const [renaming, rename] = useState<ThreadListItem>()
  const close = () => pick(undefined)
  return {
    menu: pick,
    sheet: renaming ? (
      <RenameThread t={target(renaming)} close={() => rename(undefined)} />
    ) : picked ? (
      <Sheet title={picked.title} close={close}>
        <ThreadChoices
          t={target(picked)}
          kept={picked.lifetime?.state === "kept"}
          archived={archived}
          rename={() => {
            close()
            rename(picked)
          }}
          close={close}
        />
      </Sheet>
    ) : null,
  }
}

const spaceOf = (job: Job) => {
  const id = /^spaces\/([^/]+)\//.exec(job.root)?.[1]
  return id && decodeURIComponent(id)
}

/** A new thread whose first message hasn't reached the server. */
function Unsent({ job, nav }: { job: Job; nav: Pick<Nav, "push"> }) {
  const c = useColors()
  const look = useLook()
  const { outbox } = useSending()
  const edit = useEditJob()
  const [open, show] = useState(false)
  const failed = job.state === "failed"
  const space = spaceOf(job)
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() =>
          failed
            ? show(true)
            : nav.push("Conversation", {
                id: "",
                job: job.key,
                title: job.to?.name ?? "New Thread",
                space,
              })
        }
        style={({ pressed }) => [
          s.row,
          s.inset,
          { gap: 12, backgroundColor: pressed ? c.field : undefined },
        ]}
      >
        <Avatar
          name={job.to?.name || "?"}
          id={job.to?.id}
          {...look(job.to?.id)}
        />
        <RowBody>
          <View style={s.row}>
            <Text numberOfLines={1} style={[s.title, s.fill, { color: c.ink }]}>
              {summary(job)}
            </Text>
            <Text
              style={[
                s.caption,
                { fontSize: 12, color: failed ? c.warning : c.muted },
              ]}
            >
              {failed ? "Not Sent" : "Sending…"}
            </Text>
          </View>
          {!!job.to && (
            <Text numberOfLines={1} style={[s.caption, { color: c.muted }]}>
              {job.to.name}
            </Text>
          )}
        </RowBody>
      </Pressable>
      {open && (
        <Sheet title={summary(job)} close={() => show(false)}>
          {!!job.error && (
            <Text
              style={[s.detail, s.inset, { color: c.muted, marginBottom: 6 }]}
            >
              {job.error}
            </Text>
          )}
          <Choice
            icon={Send}
            label="Send Again"
            onPress={() => {
              show(false)
              outbox.retry(job.key)
            }}
          />
          {!job.tried && (
            <Choice
              icon={Pencil}
              label="Edit"
              onPress={() => {
                show(false)
                if (edit(job, base(space) + "/new"))
                  nav.push("New", { space, to: job.to?.id })
              }}
            />
          )}
          <Choice
            danger
            icon={Trash}
            label="Delete"
            onPress={() => {
              show(false)
              Alert.alert("Delete this message?", undefined, [
                { text: "Cancel", style: "cancel" },
                {
                  text: "Delete",
                  style: "destructive",
                  onPress: () => {
                    outbox.remove(job.key)
                    dropFiles(job.draft.files)
                  },
                },
              ])
            }}
          />
        </Sheet>
      )}
    </>
  )
}

function Chip({
  title,
  on,
  icon,
  onPress,
  trailing,
}: {
  title: string
  on: boolean
  icon?: ReactNode
  onPress: () => void
  trailing?: ReactNode
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={{ minHeight: 48, justifyContent: "center" }}
      onPress={onPress}
    >
      <View
        style={[
          s.row,
          {
            gap: 6,
            paddingHorizontal: 12,
            minHeight: 34,
            borderRadius: 17,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: on ? c.focus + "40" : c.line,
            backgroundColor: on ? c.focus + "18" : undefined,
          },
        ]}
      >
        {icon}
        <Text
          style={[
            s.caption,
            {
              fontFamily: font.medium,
              fontSize: 14,
              color: on ? c.focus : c.muted,
            },
          ]}
        >
          {title}
        </Text>
        {trailing}
      </View>
    </Pressable>
  )
}

/** Every thread, or one Space's, with the ways to narrow them. */
export function Threads({
  nav,
  space,
  choose,
  head,
}: {
  nav: Pick<Nav, "push">
  /** Only this Space's. */
  space?: string
  /** Picking a thread for something, not browsing them. */
  choose?: (thread: Conversation) => void
  head?: ReactNode
}) {
  const c = useColors()
  const offline = useContext(Offline)
  const [saved, remember] = usePref("threads")
  const view: View_ = choose ? "people" : (saved ?? "people")
  const archived = view === "archived"
  const q = useRead<{ threads: ThreadListItem[] }>(
    archived ? archiveList : threadList
  )
  const pull = usePull(q)
  const [filter, setFilter] = useState(space ?? "")
  const [picking, pick] = useState(false)
  const spaces = useSpaces()
  const unsent = useOutgoing(undefined)
  const pending = usePending()
  const waiting = useMemo(
    () => new Set(pending.rows.map((row) => row.threadId)),
    [pending.rows]
  )
  const { menu, sheet } = useThreadMenu(archived)
  const list = useRef<FlatList<ThreadListItem>>(null)
  useScrollTop("Threads", list)
  const seen = useMemo(
    () => threadsInView(q.data?.threads ?? [], view),
    [q.data, view]
  )
  const places = useMemo(() => {
    const used = new Set(
      seen.map((t) => t.location.kind === "space" && t.location.spaceId)
    )
    return spaces.rows.filter((row) => used.has(row.spaceId!))
  }, [seen, spaces.rows])
  const chosen =
    space ?? (places.some((row) => row.spaceId === filter) ? filter : "")
  const shown = useMemo(
    () =>
      chosen
        ? seen.filter(
            (t) => t.location.kind === "space" && t.location.spaceId === chosen
          )
        : seen,
    [seen, chosen]
  )
  const open = useCallback(
    (thread: ThreadListItem) =>
      choose
        ? choose(target(thread))
        : nav.push("Conversation", target(thread)),
    [choose, nav]
  )
  if (q.isError && !q.data) return <Failure retry={() => void q.refetch()} />
  return (
    <>
      <FlatList
        ref={list}
        data={shown}
        keyExtractor={(item) => item.id}
        {...pull}
        contentContainerStyle={listStyle}
        ListHeaderComponent={
          <>
            {head}
            {!choose && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={[s.row, s.inset, { gap: 6 }]}
              >
                <Chip
                  title={views.find(([key]) => key === view)![1]}
                  on
                  onPress={() => pick(true)}
                  trailing={<ChevronDown size={14} color={c.focus} />}
                />
                {!space &&
                  places.length > 1 &&
                  places.map((row) => (
                    <Chip
                      key={row.spaceId}
                      title={row.title}
                      on={chosen === row.spaceId}
                      icon={<SpaceIcon row={row} size={15} bare />}
                      onPress={() =>
                        setFilter(
                          chosen === row.spaceId ? "" : (row.spaceId ?? "")
                        )
                      }
                    />
                  ))}
              </ScrollView>
            )}
            {offline && <Notice>Offline</Notice>}
            {!archived &&
              !choose &&
              unsent
                .filter((job) => !chosen || spaceOf(job) === chosen)
                .map((job) => <Unsent key={job.key} job={job} nav={nav} />)}
          </>
        }
        ListEmptyComponent={
          q.isPending ? (
            <Busy round />
          ) : (
            <Empty
              title={archived ? "No archived threads" : "No threads yet"}
              icon={MessagesSquare}
            />
          )
        }
        renderItem={({ item }) => (
          <ThreadLink
            waiting={waiting.has(item.id)}
            thread={item}
            scoped={!!space}
            open={open}
            menu={choose ? undefined : menu}
          />
        )}
      />
      {sheet}
      {picking && (
        <Sheet title="Show" close={() => pick(false)}>
          {views.map(([key, label]) => (
            <RowLink
              key={key}
              title={label}
              leading={
                <View style={{ width: 24 }}>
                  {key === view && <Check size={20} color={c.focus} />}
                </View>
              }
              trailing={false}
              onPress={() => {
                pick(false)
                remember(key)
              }}
            />
          ))}
        </Sheet>
      )}
    </>
  )
}

/** One Space's threads, on their own screen. */
export function SpaceThreads({
  route,
  navigation: nav,
}: Screen<"SpaceThreads">) {
  const { row } = route.params
  return (
    <>
      <Top
        title="Threads"
        sub={row.title}
        leading={<SpaceIcon row={row} />}
        back={() => nav.goBack()}
        right={
          <>
            <Action
              compact
              icon={SearchIcon}
              label="Search Threads"
              onPress={() =>
                nav.push("Search", { space: row.spaceId, threads: true })
              }
            />
            <Action
              compact
              icon={SquarePen}
              label="New Thread"
              onPress={() => nav.push("New", { space: row.spaceId })}
            />
          </>
        }
      />
      <Threads nav={nav} space={row.spaceId} />
    </>
  )
}

/** Where a private note goes when someone uses it in a thread. */
export function Destination({ navigation, route }: Screen<"Destination">) {
  const { note } = route.params
  return (
    <>
      <Top title="Use in a Thread" back={() => navigation.goBack()} />
      <Threads
        nav={navigation}
        head={
          <RowLink
            icon={Plus}
            title="New Thread"
            trailing={<ChevronRight size={16} />}
            onPress={() => navigation.replace("New", { note })}
          />
        }
        choose={(t) => navigation.replace("Conversation", { ...t, note })}
      />
    </>
  )
}
