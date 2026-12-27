import { useRef } from "react"
import { FlatList, Pressable, Text, View } from "react-native"
import { Alert } from "./alert"
import { useQueryClient } from "@tanstack/react-query"
import Check from "lucide-react-native/icons/check"
import InboxIcon from "lucide-react-native/icons/inbox"
import { request } from "./device"
import type { Row } from "./model"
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
import { Busy, Failure, listStyle, RowBody } from "./states"
import { useScrollTop } from "./tabs"
import { useLook } from "./Threads"
import {
  Action,
  Avatar,
  Empty,
  SpaceIcon,
  Time,
  layout as s,
  useColors,
} from "./ui"
import { font } from "./theme"

type Pending = { items: { id?: string }[]; total: number }

export function RequestLink({
  row,
  nav,
  inbox = false,
}: {
  row: Row
  nav: Nav
  inbox?: boolean
}) {
  const { origin, workspace } = useSession()
  const cache = useQueryClient()
  const c = useColors()
  const look = useLook()
  const who = row.actor
  const space = useSpaces().rows.find((r) => r.spaceId === row.spaceId)
  async function done() {
    cache.setQueryData<Pending>(["pending"], (held) => {
      if (!held?.items.some((item) => item.id === row.doneId)) return held
      return {
        ...held,
        items: held.items.filter((item) => item.id !== row.doneId),
        total: held.total - 1,
      }
    })
    try {
      await request(
        origin,
        "pending/done",
        "POST",
        { id: row.doneId },
        workspace.contentEpoch
      )
    } catch {
      Alert.alert("Couldn’t mark this done")
    }
    refresh(cache, ...threadLists, "pending")
  }
  const detail =
    who && row.detail.startsWith(who + " · ")
      ? row.detail.slice(who.length + 3)
      : row.detail
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => open(nav, fromRow(row))}
      style={({ pressed }) => [
        s.row,
        s.inset,
        {
          gap: 12,
          alignItems: "flex-start",
          backgroundColor: pressed ? c.field : undefined,
        },
      ]}
    >
      <View style={{ paddingTop: 12 }}>
        {who ? (
          <Avatar
            name={who}
            id={row.actorId}
            {...look(row.actorId)}
            size={34}
          />
        ) : (
          <View
            style={[
              s.symbol,
              { width: 34, height: 34, backgroundColor: c.field },
            ]}
          >
            <InboxIcon size={19} color={c.muted} />
          </View>
        )}
      </View>
      <RowBody>
        <View style={[s.row, { gap: 6 }]}>
          <Text
            numberOfLines={1}
            style={[s.fill, s.caption, { color: c.muted }]}
          >
            {!!who && (
              <Text
                style={[s.label, { color: c.ink, fontFamily: font.strong }]}
              >
                {who + " · "}
              </Text>
            )}
            {row.title}
          </Text>
          {space && <SpaceIcon row={space} size={17} bare />}
          {!!row.at && <Time at={row.at} />}
        </View>
        {!!detail && (
          <Text
            numberOfLines={inbox ? 4 : 2}
            style={[s.detail, { color: c.reading }]}
          >
            {detail}
          </Text>
        )}
      </RowBody>
      {inbox && !!row.doneId && (
        <View style={{ paddingTop: 4 }}>
          <Action
            compact
            label={"Done, " + row.title}
            icon={Check}
            tone={c.muted}
            onPress={() => void done()}
          />
        </View>
      )}
    </Pressable>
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
      keyExtractor={(row, index) => row.doneId ?? row.path + index}
      contentContainerStyle={listStyle}
      renderItem={({ item }) => <RequestLink inbox row={item} nav={nav} />}
      ListEmptyComponent={
        pending.isPending ? (
          <Busy round />
        ) : (
          <Empty title="You’re all caught up" />
        )
      }
    />
  )
}
