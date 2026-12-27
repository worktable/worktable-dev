import { useRef, useState } from "react"
import { FlatList, Pressable, Text, View } from "react-native"
import { useQueryClient } from "@tanstack/react-query"
import { impactAsync, ImpactFeedbackStyle } from "expo-haptics"
import Check from "lucide-react-native/icons/check"
import CircleAlert from "lucide-react-native/icons/circle-alert"
import InboxIcon from "lucide-react-native/icons/inbox"
import { Alert } from "./alert"
import { request } from "./device"
import type { Row } from "./model"
import { Presence } from "./motion"
import { open, type Nav } from "./navigation"
import {
  fromRow,
  refresh,
  threadLists,
  usePending,
  usePull,
  useSession,
  useSpaces,
} from "./session"
import { Busy, Failure, listStyle } from "./states"
import { useScrollTop } from "./tabs"
import {
  Avatar,
  Divider,
  edge,
  Empty,
  layout as s,
  PressRow,
  radius,
  stamp,
  useColors,
} from "./ui"

type Pending = { items: { id?: string }[]; total: number }

/** Long enough to see the check before the row folds away. */
const seen = 90
const folded = seen + 200

/** Lets a request go without answering it. */
function useDone(row: Row) {
  const { origin, workspace } = useSession()
  const cache = useQueryClient()
  const [leaving, leave] = useState(false)
  return {
    leaving,
    done: () => {
      if (leaving) return
      leave(true)
      void impactAsync(ImpactFeedbackStyle.Light)
      const gone = new Promise((resolve) => setTimeout(resolve, folded))
      void request(
        origin,
        "pending/done",
        "POST",
        { id: row.doneId },
        workspace.contentEpoch
      ).then(
        async () => {
          await gone
          cache.setQueryData<Pending>(["pending"], (held) => {
            if (!held?.items.some((item) => item.id === row.doneId)) return held
            return {
              ...held,
              items: held.items.filter((item) => item.id !== row.doneId),
              total: held.total - 1,
            }
          })
          refresh(cache, ...threadLists, "pending")
        },
        () => {
          leave(false)
          Alert.alert("Couldn’t mark this done")
        }
      )
    },
  }
}

/** One thing waiting: what it's about, who asked and where, and Done. */
function RequestRow({
  row,
  nav,
  card = false,
  scoped = false,
  line,
}: {
  row: Row
  nav: Pick<Nav, "push">
  /** In the card on Home, without the words that were said. */
  card?: boolean
  /** In a Space, which goes without saying. */
  scoped?: boolean
  /** A line above it, there only while the row is. */
  line: boolean
}) {
  const c = useColors()
  const { leaving, done } = useDone(row)
  const space = useSpaces().rows.find((r) => r.spaceId === row.spaceId)
  const Icon = row.what?.startsWith("No") ? CircleAlert : InboxIcon
  return (
    <Presence open={!leaving} hold={seen}>
      {line && <Divider />}
      <PressRow
        onPress={() => open(nav, fromRow(row))}
        style={[
          s.row,
          { gap: 12, paddingVertical: 13, paddingHorizontal: card ? 14 : edge },
        ]}
      >
        <View style={!card && { alignSelf: "flex-start" }}>
          {row.actor ? (
            <Avatar name={row.actor} id={row.actorId} />
          ) : (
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
              <Icon
                size={18}
                color={Icon === CircleAlert ? c.warning : c.muted}
              />
            </View>
          )}
        </View>
        <View style={s.fill}>
          <Text numberOfLines={2} style={[s.label, { color: c.ink }]}>
            {row.title}
          </Text>
          <Text
            numberOfLines={3}
            style={[s.detail, { color: c.muted, marginTop: 1 }]}
          >
            {[
              [row.actor, row.what].filter(Boolean).join(" "),
              !scoped && space?.title,
              // Kept whole when the line breaks.
              row.at && stamp(row.at).replace(/\s/g, "\u00a0"),
            ]
              .filter(Boolean)
              // The dot stays with what is before it when the line breaks.
              .join("\u00a0· ")}
          </Text>
          {!card && !!row.detail && (
            <Text
              numberOfLines={3}
              style={[s.body, { color: c.reading, marginTop: 6 }]}
            >
              {row.detail}
            </Text>
          )}
        </View>
        {!!row.doneId && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={"Done, " + row.title}
            hitSlop={8}
            onPress={done}
            style={({ pressed }) => [
              s.center,
              {
                width: 36,
                height: 36,
                padding: 0,
                borderRadius: radius.tile,
                borderWidth: 1,
                borderColor: leaving ? c.primary : c.edge,
                backgroundColor: leaving
                  ? c.primary
                  : pressed
                    ? c.press
                    : c.panel,
              },
              !card && { alignSelf: "flex-start" },
            ]}
          >
            <Check size={17} color={leaving ? c.contrast : c.muted} />
          </Pressable>
        )}
      </PressRow>
    </Presence>
  )
}

const keyOf = (row: Row, index: number) => row.doneId ?? row.path + index

/** What needs someone, on Home and in a Space. */
export function RequestCard({
  rows,
  nav,
  scoped,
}: {
  rows: Row[]
  nav: Pick<Nav, "push">
  scoped?: boolean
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
          scoped={scoped}
          line={index > 0}
        />
      ))}
    </View>
  )
}

export function Inbox({ nav }: { nav: Nav }) {
  const pending = usePending()
  const pull = usePull(pending)
  const list = useRef<FlatList<Row>>(null)
  useScrollTop("Inbox", list)
  if (pending.isError && !pending.data)
    return <Failure retry={() => void pending.refetch()} />
  return (
    <FlatList
      ref={list}
      data={pending.rows}
      {...pull}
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
