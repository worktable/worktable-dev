import { stamp } from "./dates"
import { useEffect, useRef, useState } from "react"
import { FlatList, Pressable, Text, View } from "react-native"
import { useIsFocused } from "@react-navigation/native"
import { useQueryClient } from "@tanstack/react-query"
import { impactAsync, ImpactFeedbackStyle } from "expo-haptics"
import Check from "lucide-react-native/icons/check"
import CircleAlert from "lucide-react-native/icons/circle-alert"
import CornerUpLeft from "lucide-react-native/icons/corner-up-left"
import FileText from "lucide-react-native/icons/file-text"
import InboxIcon from "lucide-react-native/icons/inbox"
import ListChecks from "lucide-react-native/icons/list-checks"
import MessageSquareText from "lucide-react-native/icons/message-square-text"
import Paperclip from "lucide-react-native/icons/paperclip"
import { answerText } from "../../../packages/types/src/thread-questions"
import { questionExtras, skillChanges } from "../../web/src/lib/inbox-words"
import { decidedText } from "../../web/src/lib/skill-review"
import { Between } from "./edges"
import { useLetGo } from "./Item"
import { pending as inWords, type Waiting } from "./model"
import { Presence } from "./motion"
import { open, type Nav } from "./navigation"
import { fromRow, refresh, usePending, usePull, useRead } from "./session"
import { Busy, Failure, listStyle, Refresh } from "./states"
import { SwipeTabs } from "./SwipeTabs"
import { renderPageScroll } from "./PageScroll"
import { useScrollTop } from "./tabs"
import {
  Avatar,
  Divider,
  edge,
  Empty,
  inset,
  layout as s,
  PressRow,
  radius,
  useColors,
  useFit,
  useLarge,
} from "./ui"

/** Long enough to see the check before the row folds away. */
const seen = 90
const folded = seen + 200

/** Who it is from, or what happened when nobody asked. */
export function ItemFace({ row }: { row: Waiting }) {
  const c = useColors()
  if (row.actor) return <Avatar name={row.actor} id={row.actorId} />
  const Icon = row.failed
    ? CircleAlert
    : row.kind === "comment"
      ? MessageSquareText
      : InboxIcon
  return (
    <View
      style={[
        s.center,
        {
          width: 36,
          height: 36,
          padding: 0,
          borderRadius: 18,
          backgroundColor: c.press,
        },
      ]}
    >
      <Icon size={18} color={row.failed ? c.warning : c.muted} />
    </View>
  )
}

/** Who and where, on one line above what it is about. */
function From({ row, place }: { row: Waiting; place?: string }) {
  const c = useColors()
  const large = useLarge()
  return (
    <View style={!large && [s.row, { gap: 6, alignItems: "baseline" }]}>
      <Text
        numberOfLines={1}
        style={[
          s.detail,
          { color: c.ink, flexShrink: 0 },
          !large && { maxWidth: "60%" },
        ]}
      >
        {row.who}
      </Text>
      {!(large && !place) && (
        <Text
          numberOfLines={large ? 2 : 1}
          style={[s.detail, !large && s.fill, { color: c.muted }]}
        >
          {place}
        </Text>
      )}
      {!!row.at && (
        <Text style={[s.small, { color: c.muted }]}>{stamp(row.at)}</Text>
      )}
    </View>
  )
}

/** One thing waiting: who it's from and where, then what they ask. */
function RequestRow({
  row,
  nav,
  card = false,
  line,
}: {
  row: Waiting
  nav: Pick<Nav, "push">
  /** In the card on Home. */
  card?: boolean
  /** A line above it, there only while the row is. */
  line: boolean
}) {
  const c = useColors()
  const letGo = useLetGo()
  const [leaving, leave] = useState(false)
  const set = row.question
  const extras = set && questionExtras(set)
  const about = row.tally ?? extras?.text
  const About =
    row.tally || extras?.kind === "questions"
      ? ListChecks
      : extras?.kind === "files"
        ? Paperclip
        : FileText
  const large = useLarge()
  const fit = useFit()
  // A question is answered or dismissed where it can be read whole.
  const done = !!row.doneId && !set && (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={"Done, " + row.asks}
      hitSlop={12}
      onPress={() => {
        if (leaving) return
        leave(true)
        void impactAsync(ImpactFeedbackStyle.Light)
        setTimeout(() => letGo(row), folded)
      }}
      style={({ pressed }) => [
        s.center,
        {
          width: 36,
          height: 36,
          padding: 0,
          borderRadius: radius.tile,
          borderWidth: 1,
          borderColor: leaving ? c.primary : c.edge,
          backgroundColor: leaving ? c.primary : pressed ? c.press : c.panel,
        },
      ]}
    >
      <Check size={17} color={leaving ? c.contrast : c.muted} />
    </Pressable>
  )
  return (
    <Presence open={!leaving} hold={seen}>
      {line && <Divider />}
      <PressRow
        // What is acted on somewhere else opens there.
        onPress={() =>
          row.here ? nav.push("Item", { id: row.id }) : open(nav, fromRow(row))
        }
        style={[
          s.row,
          {
            gap: 12,
            alignItems: "flex-start",
            paddingVertical: 13,
            paddingHorizontal: card ? 14 : edge,
          },
          // The words get the whole width, under the face.
          large && { flexDirection: "column", alignItems: "stretch", gap: 6 },
        ]}
      >
        {large ? (
          <View style={[s.row, { justifyContent: "space-between" }]}>
            <ItemFace row={row} />
            {done}
          </View>
        ) : (
          <ItemFace row={row} />
        )}
        <View style={!large && s.fill}>
          <From row={row} place={row.place} />
          <Text
            numberOfLines={large ? 4 : 2}
            maxFontSizeMultiplier={fit(row.asks, 16, 2 * edge + 30)}
            style={[s.label, { color: c.ink, marginTop: 1 }]}
          >
            {row.asks}
          </Text>
          {!!about && (
            <View style={[s.row, { gap: 6, marginTop: 2 }]}>
              <About size={14} color={c.muted} />
              <Text
                numberOfLines={1}
                style={[s.detail, s.fill, { color: c.muted }]}
              >
                {about}
              </Text>
            </View>
          )}
        </View>
        {!large && done}
      </PressRow>
    </Presence>
  )
}

const keyOf = (row: Waiting, index: number) => row.id || row.path + index

/** What needs someone, on Home and in a Space. */
export function RequestCard({
  rows,
  nav,
}: {
  rows: Waiting[]
  nav: Pick<Nav, "push">
}) {
  const c = useColors()
  return (
    <View
      style={{
        marginHorizontal: edge,
        marginTop: 4,
        overflow: "hidden",
        borderRadius: radius.card,
        borderWidth: 1,
        borderColor: c.panelEdge,
        backgroundColor: c.panel,
      }}
    >
      {rows.map((row, index) => (
        <RequestRow
          card
          key={keyOf(row, index)}
          row={row}
          nav={nav}
          line={index > 0}
        />
      ))}
    </View>
  )
}

function Pending({ nav, shown }: { nav: Nav; shown: boolean }) {
  const pending = usePending()
  const pull = usePull(pending)
  const list = useRef<FlatList<Waiting>>(null)
  useScrollTop("Inbox", list, shown)
  if (pending.isError && !pending.data)
    return (
      <Between>
        <Failure retry={() => void pending.refetch()} />
      </Between>
    )
  return (
    <FlatList
      renderScrollComponent={renderPageScroll}
      ref={list}
      data={pending.rows}
      refreshControl={<Refresh {...pull} />}
      keyExtractor={keyOf}
      contentContainerStyle={listStyle}
      renderItem={({ item, index }) => (
        <RequestRow row={item} nav={nav} line={index > 0} />
      )}
      ListEmptyComponent={
        pending.isPending ? (
          <Busy round />
        ) : (
          <Empty
            icon={Check}
            title="You’re all caught up"
            body="What needs you shows up here."
          />
        )
      }
    />
  )
}

const historyPath = "pending/history"
function History({ nav, shown }: { nav: Nav; shown: boolean }) {
  const cache = useQueryClient()
  const history = useRead<{ items: unknown[] }>(historyPath, shown)
  const pull = usePull(history)
  const list = useRef<FlatList<Waiting>>(null)
  useScrollTop("Inbox", list, shown)
  // What closed since it was read moved here from the other list.
  const { dataUpdatedAt } = usePending()
  const read = useRef(dataUpdatedAt)
  useEffect(() => {
    if (!shown || read.current === dataUpdatedAt) return
    read.current = dataUpdatedAt
    refresh(cache, historyPath)
  }, [cache, shown, dataUpdatedAt])
  if (history.isError && !history.data)
    return (
      <Between>
        <Failure retry={() => void history.refetch()} />
      </Between>
    )
  return (
    <FlatList
      renderScrollComponent={renderPageScroll}
      ref={list}
      data={history.data ? inWords(history.data) : []}
      refreshControl={<Refresh {...pull} />}
      keyExtractor={keyOf}
      contentContainerStyle={listStyle}
      ItemSeparatorComponent={Divider}
      renderItem={({ item }) => <HistoryRow row={item} nav={nav} />}
      ListEmptyComponent={
        history.isPending ? (
          <Busy round />
        ) : (
          <Empty
            icon={InboxIcon}
            title="Nothing here yet"
            body="What you answer stays here for 30 days."
          />
        )
      }
    />
  )
}

/** What an agent proposed, and what became of it. */
function decided({ item, asks }: Waiting) {
  if (item?.kind !== "skillProposal") return
  const changes = skillChanges(item)
  const approved = changes.filter((change) => change.approved).length
  return {
    title: asks,
    answer: decidedText(approved, changes.length - approved),
  }
}

/** What was asked, and what this person said. */
function HistoryRow({ row, nav }: { row: Waiting; nav: Nav }) {
  const c = useColors()
  const fit = useFit()
  const set = row.question
  const lines = set?.questions.map((question, index) => ({
    title: question.question,
    answer: answerText(question, set.answers?.[index]),
  })) ?? [decided(row) ?? { title: row.place, answer: "" }]
  return (
    <PressRow
      onPress={() => open(nav, fromRow(row))}
      style={[
        s.row,
        {
          gap: 12,
          alignItems: "flex-start",
          paddingVertical: 13,
          paddingHorizontal: edge,
        },
      ]}
    >
      <ItemFace row={row} />
      <View style={s.fill}>
        <From row={row} place={set || row.item ? row.place : undefined} />
        {lines.map(({ title, answer }, index) => (
          <View key={index} style={{ marginTop: index ? 6 : 1 }}>
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={
                title ? fit(title, 16, inset.face + edge) : undefined
              }
              style={[s.label, { color: c.ink }]}
            >
              {title}
            </Text>
            <View
              style={[s.row, { gap: 6, marginTop: 1, alignItems: "center" }]}
            >
              {!!answer && <CornerUpLeft size={13} color={c.muted} />}
              <Text
                numberOfLines={2}
                style={[s.detail, s.fill, { color: c.muted }]}
              >
                {answer || (row.answered ? "Answered" : "Closed")}
              </Text>
            </View>
          </View>
        ))}
      </View>
    </PressRow>
  )
}

export function Inbox({ nav }: { nav: Nav }) {
  const [tab, show] = useState<"pending" | "history">("pending")
  const focused = useIsFocused()
  return (
    <SwipeTabs
      label="Inbox"
      value={tab}
      onChange={show}
      rises
      tabs={[
        {
          value: "pending",
          label: "Pending",
          content: <Pending nav={nav} shown={focused && tab === "pending"} />,
        },
        {
          value: "history",
          label: "History",
          content: <History nav={nav} shown={focused && tab === "history"} />,
        },
      ]}
    />
  )
}
