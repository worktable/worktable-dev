import {
  memo,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { FlatList, Text, View } from "react-native"
import { renderPageScroll } from "./PageScroll"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Plus from "lucide-react-native/icons/plus"
import type { ThreadListItem } from "../../../packages/types/src/threads"
import { threadsInView } from "../../../packages/types/src/thread-updates"
import { preview } from "./model"
import type { Nav, Screen } from "./navigation"
import { usePref } from "./prefs"
import { summary, UnsentSheet } from "./Queued"
import { useOutgoing, type Job } from "./sending"
import {
  archiveList,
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
import { Busy, Failure, listStyle, Notice, Refresh } from "./states"
import { useScrollTop } from "./tabs"
import { Actions } from "./actions"
import { nextThreadDraft } from "./drafts"
import { RenameThread, useThreadActs } from "./ThreadActions"
import {
  Avatar,
  Chip,
  Dot,
  edge,
  Empty,
  FaceDivider,
  inset,
  Option,
  PressRow,
  RowLink,
  Sheet,
  SpaceIcon,
  WorktableTile,
  Time,
  Bar,
  Under,
  layout as s,
  useFit,
  useLarge,
  useColors,
} from "./ui"
import { Between } from "./edges"
import { Filter, Filters } from "./Filters"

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

/** What an agent is doing with this thread, in the words the thread has. */
function agentState(
  activity: ThreadListItem["activity"],
  thread: ThreadListItem
) {
  const member =
    activity &&
    thread.members.find(
      (m) => m.kind === "agent" && m.id === activity.participantId
    )
  if (!member) return {}
  if (["receiving", "working"].includes(activity.state))
    return { worker: member }
  if (activity.error?.code === "DELIVERY_RETIRED") return {}
  if (activity.state === "failed")
    return { trouble: { failed: true, text: member.name + " didn’t finish" } }
  return activity.state === "queued" && activity.attempts > 0
    ? { trouble: { failed: false, text: "Trying " + member.name + " again" } }
    : {}
}

/** Stands for the Worktable itself, which no Space is called. */
const everywhere = "*"
const placeOf = ({ location }: ThreadListItem) =>
  location.kind === "space" ? location.spaceId : everywhere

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
    offline = useContext(Offline),
    spaces = useSpaces()
  // Everyone else in it, agents first. Alone in it, this person.
  const others = thread.members
    .filter((m) => m.id !== workspace.person?.id)
    .sort((a, b) => Number(b.kind === "agent") - Number(a.kind === "agent"))
  const shown = (others.length ? others : thread.members).slice(0, 2)
  const space =
    thread.location.kind === "space" ? thread.location.spaceId : undefined
  const location = !scoped && spaces.rows.find((r) => r.spaceId === space)
  const { activity } = thread
  const last = useOutgoing(thread.id).at(-1)
  const { worker, trouble } = agentState(activity, thread)
  const large = useLarge()
  const fit = useFit()
  const when = (
    <>
      {waiting && <Dot />}
      <Time at={Date.parse(thread.updatedAt)} />
    </>
  )
  return (
    <PressRow
      onPress={() => open(thread)}
      onLongPress={menu && (() => menu(thread))}
      accessibilityLabel={[
        thread.title,
        waiting && "In Inbox",
        last && (last.state === "failed" ? "Not Sent" : "Sending"),
        location && location.title,
        worker
          ? worker.name + " is working"
          : (trouble?.text ?? preview(thread.lastMessage.excerpt)),
      ]
        .filter(Boolean)
        .join(", ")}
      style={[s.item, { minHeight: 68 }, large && s.tall]}
    >
      {shown.length > 1 ? (
        <View style={{ width: 36, height: 36 }}>
          {shown.map(({ id, name }, index) => (
            <View
              key={id}
              style={{
                position: "absolute",
                ...(index ? { right: -2, bottom: -2 } : { left: 0, top: 0 }),
                borderRadius: 14,
                borderWidth: index ? 2 : 0,
                borderColor: c.paper,
              }}
            >
              <Avatar size={24} name={name} id={id} {...look(id)} />
            </View>
          ))}
        </View>
      ) : (
        <Avatar
          name={shown[0]?.name || thread.title}
          id={shown[0]?.id}
          {...look(shown[0]?.id)}
        />
      )}
      <View style={[s.fill, { gap: 2 }]}>
        <View style={s.row}>
          <Text
            numberOfLines={large ? 2 : 1}
            maxFontSizeMultiplier={fit(thread.title, 16, inset.face + edge)}
            style={[s.label, s.fill, { color: c.ink }]}
          >
            {thread.title}
          </Text>
          {!large && when}
        </View>
        <View style={[s.row, { gap: 5 }]}>
          {location && !large && <SpaceIcon row={location} size={14} bare />}
          <Text
            numberOfLines={large ? 2 : 1}
            style={[
              s.detail,
              s.fill,
              {
                color:
                  last?.state === "failed" || (!last && trouble?.failed)
                    ? c.warning
                    : !last && (worker || thread.guestReviews)
                      ? c.focus
                      : c.muted,
              },
            ]}
          >
            {location && (
              <Text style={{ color: c.muted }}>{location.title} · </Text>
            )}
            {last
              ? (last.state === "failed"
                  ? "Not Sent: "
                  : offline
                    ? "Waiting to Send: "
                    : "Sending: ") + summary(last)
              : worker
                ? worker.name + " is working…"
                : trouble
                  ? trouble.text
                  : thread.guestReviews
                    ? "Guests need review"
                    : preview(thread.lastMessage.excerpt)}
          </Text>
        </View>
        {large && <Under>{when}</Under>}
      </View>
    </PressRow>
  )
})

/** Long-press on a thread in a list. */
export function useThreadMenu(archived = false) {
  const [picked, pick] = useState<ThreadListItem>()
  return {
    menu: pick,
    sheet: picked && (
      <ThreadMenu
        thread={picked}
        archived={archived}
        close={() => pick(undefined)}
      />
    ),
  }
}
function ThreadMenu({
  thread,
  archived,
  close,
}: {
  thread: ThreadListItem
  archived: boolean
  close: () => void
}) {
  const [naming, name] = useState(false)
  const t = target(thread)
  const place = useSpaces().rows.find((row) => row.spaceId === t.space)
  const actions = useThreadActs({
    t,
    kept: thread.lifetime?.state === "kept",
    archived,
    change: !place?.readOnly,
    rename: () => name(true),
  })
  return (
    <Sheet
      title={naming ? "Rename Thread" : thread.title}
      close={close}
      back={naming ? () => name(false) : undefined}
    >
      {naming ? (
        <RenameThread t={t} close={close} />
      ) : (
        <Actions of={actions} close={close} />
      )}
    </Sheet>
  )
}

const spaceOf = (job: Job) => {
  const id = /^spaces\/([^/]+)\//.exec(job.root)?.[1]
  return id && decodeURIComponent(id)
}

/** A new thread whose first message hasn't reached the server. */
function Unsent({ job, nav }: { job: Job; nav: Pick<Nav, "push"> }) {
  const c = useColors()
  const look = useLook()
  const [open, show] = useState(false)
  const failed = job.state === "failed"
  const offline = useContext(Offline)
  const space = spaceOf(job)
  const large = useLarge()
  const fit = useFit()
  const state = (
    <Text style={[s.small, { color: failed ? c.warning : c.muted }]}>
      {failed ? "Not Sent" : offline ? "Waiting" : "Sending…"}
    </Text>
  )
  return (
    <>
      <PressRow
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
        style={[s.item, { minHeight: 68 }, large && s.tall]}
      >
        <Avatar
          name={job.to?.name || "?"}
          id={job.to?.id}
          {...look(job.to?.id)}
        />
        <View style={[s.fill, { gap: 2 }]}>
          <View style={s.row}>
            <Text
              numberOfLines={large ? 2 : 1}
              maxFontSizeMultiplier={fit(summary(job), 16, inset.face + edge)}
              style={[s.label, s.fill, { color: c.ink }]}
            >
              {summary(job)}
            </Text>
            {!large && state}
          </View>
          {!!job.to && (
            <Text numberOfLines={1} style={[s.detail, { color: c.muted }]}>
              {job.to.name}
            </Text>
          )}
          {large && <Under>{state}</Under>}
        </View>
      </PressRow>
      {open && (
        <UnsentSheet
          job={job}
          path={nextThreadDraft}
          edited={() => nav.push("New", { space, to: job.to?.id })}
          close={() => show(false)}
        />
      )}
    </>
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
  const { workspace } = useSession()
  const offline = useContext(Offline)
  const [saved, remember] = usePref("threads")
  // Looked at now and then, so the list doesn't open on it again.
  const [archived, showArchived] = useState(false)
  const view: View_ = choose
    ? "people"
    : archived
      ? "archived"
      : (saved ?? "people")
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
  useScrollTop("Threads", list, !space && !choose)
  const seen = useMemo(
    () => threadsInView(q.data?.threads ?? [], view),
    [q.data, view]
  )
  /** Where these threads are: the Worktable itself, then its Spaces. */
  const places = useMemo(() => {
    const used = new Set(seen.map(placeOf))
    return [
      ...(used.has(everywhere)
        ? [
            {
              id: everywhere,
              title: workspace.name,
              icon: <WorktableTile size={15} />,
            },
          ]
        : []),
      ...spaces.rows
        .filter((row) => used.has(row.spaceId!))
        .map((row) => ({
          id: row.spaceId!,
          title: row.title,
          icon: <SpaceIcon row={row} size={15} bare />,
        })),
    ]
  }, [seen, spaces.rows, workspace.name])
  const chosen = space ?? (places.some(({ id }) => id === filter) ? filter : "")
  const shown = useMemo(
    () => (chosen ? seen.filter((t) => placeOf(t) === chosen) : seen),
    [seen, chosen]
  )
  const open = useCallback(
    (thread: ThreadListItem) =>
      choose
        ? choose(target(thread))
        : nav.push("Conversation", target(thread)),
    [choose, nav]
  )
  if (q.isError && !q.data)
    return (
      <Between>
        <Failure retry={() => void q.refetch()} />
      </Between>
    )
  return (
    <>
      <FlatList
        renderScrollComponent={renderPageScroll}
        ref={list}
        data={shown}
        ItemSeparatorComponent={FaceDivider}
        keyExtractor={(item) => item.id}
        refreshControl={<Refresh {...pull} />}
        contentContainerStyle={listStyle}
        ListHeaderComponent={
          <>
            {head}
            {!choose && (
              <Filters>
                <Filter
                  title={views.find(([key]) => key === view)![1]}
                  on={view !== "people"}
                  onPress={() => pick(true)}
                />
                {!space &&
                  places.length > 1 &&
                  places.map(({ id, title, icon }) => (
                    <Chip
                      key={id}
                      title={title}
                      on={chosen === id}
                      icon={icon}
                      onPress={() => setFilter(chosen === id ? "" : id)}
                    />
                  ))}
              </Filters>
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
              title={
                view === "archived"
                  ? "No archived threads"
                  : view === "agents"
                    ? "No threads between agents"
                    : "No threads yet"
              }
              icon={MessagesSquare}
              action={
                // What agents say to each other is out of view, not missing.
                view === "people" &&
                !choose &&
                threadsInView(q.data?.threads ?? [], "agents").some(
                  (t) => !chosen || placeOf(t) === chosen
                )
                  ? {
                      label: "Show Agents",
                      onPress: () => remember("agents"),
                    }
                  : undefined
              }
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
            <Option
              key={key}
              label={label}
              on={key === view}
              onPress={() => {
                pick(false)
                showArchived(key === "archived")
                if (key !== "archived") remember(key)
              }}
            />
          ))}
        </Sheet>
      )}
    </>
  )
}

/** Where a private note goes when someone uses it in a thread. */
export function Destination({ navigation, route }: Screen<"Destination">) {
  const { note } = route.params
  return (
    <>
      <Bar title="Use in a Thread" />
      <Threads
        nav={navigation}
        head={
          <RowLink
            icon={Plus}
            title="New Thread"
            onPress={() => navigation.replace("New", { note })}
          />
        }
        choose={(t) => navigation.replace("Conversation", { ...t, note })}
      />
    </>
  )
}
