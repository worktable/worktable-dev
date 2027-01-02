import { useMemo, useState } from "react"
import { ActionSheetIOS, Platform, SectionList, Text, View } from "react-native"
import { renderPageScroll } from "./PageScroll"
import { useIsFocused } from "@react-navigation/native"
import { useInfiniteQuery } from "@tanstack/react-query"
import Clock3 from "lucide-react-native/icons/clock-3"
import Database from "lucide-react-native/icons/database"
import FileText from "lucide-react-native/icons/file-text"
import RotateCcw from "lucide-react-native/icons/rotate-ccw"
import type {
  ActivityActor,
  ActivityEntry,
  ActivityPage,
} from "../../../packages/types/src/activity"
import {
  activityHasChanges,
  activityOpens,
  activitySentence,
  activityTarget,
} from "../../web/src/lib/activity-sentence"
import { ActionSheet, acts } from "./actions"
import { dayLabel, timeOf } from "./dates"
import { request } from "./device"
import { useDocMenu } from "./DocSheet"
import { Pinned } from "./edges"
import {
  Filter,
  Filters,
  filtersTall,
  SpaceFilter,
  SpaceFilterSheet,
} from "./Filters"
import type { Screen } from "./navigation"
import { activityFeed } from "./routes"
import { useFresh, usePull, useRead, useSession, useSpaces } from "./session"
import { Busy, Failure, listStyle, Refresh } from "./states"
import { font } from "./theme"
import {
  Bar,
  Empty,
  layout as s,
  Option,
  PressRow,
  Sheet,
  spoken,
  useColors,
} from "./ui"
import { docRow, Face, openDoc, useNames } from "./work"

type Who = "person" | "agent" | { agent: ActivityActor }
const words = { person: "You", agent: "All Agents" }

const recordsAt = (space: string, collection: string) =>
  `/spaces/${encodeURIComponent(space)}/records/${encodeURIComponent(collection)}`

/** What everyone did, newest first. */
export function Activity({ route, navigation: nav }: Screen<"Activity">) {
  const { origin } = useSession()
  const [space, within] = useState(route.params?.space)
  const [who, by] = useState<Who>()
  const [picking, pick] = useState<"space" | "who">()
  const [held, hold] = useState<ActivityEntry>()
  const { menu, sheet } = useDocMenu()
  const { rows } = useSpaces()
  const { nameOf } = useNames()
  const spaces = useMemo(
    () => new Map(rows.map((row) => [row.spaceId!, row])),
    [rows]
  )
  const feed = activityFeed({
    space,
    actor: typeof who === "string" ? who : undefined,
    id: typeof who === "object" ? who.agent.id : undefined,
  })
  const q = useInfiniteQuery({
    queryKey: [feed],
    queryFn: ({ pageParam }) =>
      request<ActivityPage>(
        origin,
        feed + (pageParam ? "&before=" + encodeURIComponent(pageParam) : "")
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    staleTime: Infinity,
  })
  useFresh(feed, useIsFocused())
  const pull = usePull(q)
  const agents = useRead<{ agents: ActivityActor[] }>(
    "activity/agents" + (space ? "?spaceId=" + encodeURIComponent(space) : ""),
    picking === "who"
  )
  const days = useMemo(() => {
    const days: { title: string; data: ActivityEntry[] }[] = []
    for (const entry of q.data?.pages.flatMap((page) => page.entries) ?? []) {
      const title = dayLabel(entry.at)
      if (days.at(-1)?.title === title) days.at(-1)!.data.push(entry)
      else days.push({ title, data: [entry] })
    }
    return days
  }, [q.data])

  const doc = (entry: ActivityEntry) =>
    entry.target.kind === "doc" &&
    entry.spaceId &&
    activityOpens(entry) &&
    docRow(
      entry.spaceId,
      {
        path: entry.target.path,
        title: activityTarget(entry),
        formatId: entry.target.formatId ?? "",
      },
      spaces.get(entry.spaceId)?.title
    )
  function open(entry: ActivityEntry) {
    const { target } = entry
    const row = doc(entry)
    if (row) openDoc(nav, row)
    else if (target.kind === "thread")
      nav.push("Conversation", {
        id: target.threadId,
        space: entry.spaceId ?? undefined,
        title: target.title ?? "Thread",
      })
    else if (target.kind === "collection" && entry.spaceId)
      nav.push("Web", {
        path: recordsAt(entry.spaceId, target.collectionId),
        title: activityTarget(entry),
      })
  }

  const choices = (entry: ActivityEntry) =>
    acts(
      { icon: Database, label: "Open", run: () => open(entry) },
      {
        // The web shows each change, and puts back the ones picked.
        icon: RotateCcw,
        label: "Review Changes",
        run: () =>
          nav.push("Web", {
            path: "/activity?spaceId=" + encodeURIComponent(entry.spaceId!),
            title: "Activity",
          }),
      }
    )

  function showChanges(entry: ActivityEntry) {
    if (Platform.OS !== "ios" || Platform.isPad) return hold(entry)
    const actions = choices(entry)
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title: activityTarget(entry),
        message: spaces.get(entry.spaceId!)?.title,
        options: [...actions.map((action) => action.label), "Cancel"],
        cancelButtonIndex: actions.length,
      },
      (index) => {
        if (nav.isFocused()) actions[index]?.run()
      }
    )
  }

  return (
    <>
      <Bar title="Activity" />
      <Pinned
        tall={filtersTall}
        row={
          <Filters>
            <SpaceFilter
              space={space ? spaces.get(space) : undefined}
              onPress={() => pick("space")}
            />
            <Filter
              title={
                !who
                  ? "Everyone"
                  : typeof who === "string"
                    ? words[who]
                    : nameOf(who.agent)
              }
              icon={
                typeof who === "object" && <Face actor={who.agent} size={16} />
              }
              on={!!who}
              onPress={() => pick("who")}
            />
          </Filters>
        }
      >
        <SectionList
          renderScrollComponent={renderPageScroll}
          sections={days}
          keyExtractor={(entry) => entry.id}
          // A tall screen's worth, so it doesn't fill in after opening.
          initialNumToRender={16}
          contentContainerStyle={listStyle}
          stickySectionHeadersEnabled={false}
          refreshControl={<Refresh {...pull} />}
          onEndReachedThreshold={1}
          onEndReached={() => {
            if (q.hasNextPage && !q.isFetching) void q.fetchNextPage()
          }}
          renderSectionHeader={({ section }) => <Day title={section.title} />}
          renderItem={({ item, index, section }) => {
            const row = doc(item)
            return (
              <Line
                entry={item}
                where={
                  !space && item.spaceId
                    ? spaces.get(item.spaceId)?.title
                    : undefined
                }
                last={index === section.data.length - 1}
                open={activityOpens(item) ? () => open(item) : undefined}
                hold={
                  row
                    ? () => menu(row)
                    : activityHasChanges(item)
                      ? () => showChanges(item)
                      : undefined
                }
              />
            )
          }}
          ListEmptyComponent={
            q.isPending ? (
              <Busy round />
            ) : q.isError ? (
              <Failure retry={() => void q.refetch()} />
            ) : (
              <Empty
                icon={Clock3}
                title="Nothing here yet"
                body="What you and your agents do shows up here."
              />
            )
          }
          ListFooterComponent={
            !q.data ? undefined : q.isFetchNextPageError ? (
              <Failure retry={() => void q.fetchNextPage()} />
            ) : q.hasNextPage ? (
              <Busy round />
            ) : undefined
          }
        />
      </Pinned>
      {picking === "space" && (
        <SpaceFilterSheet
          title="Show"
          space={space}
          pick={(space) => {
            within(space)
            // An agent of one Space may never have worked in the other.
            if (typeof who === "object") by(undefined)
          }}
          close={() => pick(undefined)}
        />
      )}
      {picking === "who" && (
        <Sheet title="Show" close={() => pick(undefined)}>
          {[undefined, "person" as const, "agent" as const].map((key) => (
            <Option
              key={key ?? ""}
              label={key ? words[key] : "Everyone"}
              on={who === key}
              onPress={() => {
                pick(undefined)
                by(key)
              }}
            />
          ))}
          {agents.data?.agents.map((agent) => (
            <Option
              key={agent.id}
              leading={<Face actor={agent} size={28} />}
              label={nameOf(agent)}
              on={typeof who === "object" && who.agent.id === agent.id}
              onPress={() => {
                pick(undefined)
                by({ agent })
              }}
            />
          ))}
        </Sheet>
      )}
      {held && (
        <ActionSheet
          title={activityTarget(held)}
          sub={spaces.get(held.spaceId!)?.title}
          close={() => hold(undefined)}
          of={choices(held)}
        />
      )}
      {sheet}
    </>
  )
}

function Day({ title }: { title: string }) {
  const c = useColors()
  return (
    <Text
      accessibilityRole="header"
      style={[
        s.detail,
        s.inset,
        {
          fontFamily: font.strong,
          color: c.ink,
          paddingTop: 20,
          paddingBottom: 6,
        },
      ]}
    >
      {title}
    </Text>
  )
}

const face = 26

/** One line: who did what, joined to the next by the day it was on. */
function Line({
  entry,
  where,
  last,
  open,
  hold,
}: {
  entry: ActivityEntry
  where?: string
  last: boolean
  open?: () => void
  hold?: () => void
}) {
  const c = useColors()
  const { nameOf } = useNames()
  const target = activityTarget(entry)
  const parts = activitySentence(entry)
  const quote = entry.action.startsWith("comment.") && entry.quote
  const said = parts
    .map((part) =>
      typeof part === "string"
        ? part
        : "who" in part
          ? nameOf(part.who)
          : target
    )
    .join("")
  return (
    <PressRow
      disabled={!open}
      onPress={open}
      onLongPress={hold}
      accessibilityLabel={spoken(said, quote, where, timeOf(entry.at))}
      style={[s.inset, { flexDirection: "row", gap: 12, paddingVertical: 9 }]}
    >
      <View style={{ width: face, alignItems: "center" }}>
        {entry.actor.kind === "system" ? (
          <View
            style={{
              width: face,
              height: face,
              borderRadius: face / 2,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: c.press,
            }}
          >
            <FileText size={14} color={c.muted} />
          </View>
        ) : (
          <Face actor={entry.actor} size={face} />
        )}
        {!last && (
          <View
            style={{
              position: "absolute",
              top: face + 6,
              bottom: -12,
              width: 1,
              backgroundColor: c.line,
            }}
          />
        )}
      </View>
      <View style={[s.fill, { paddingTop: 2 }]}>
        <Text style={[s.detail, { color: c.muted, lineHeight: 21 }]}>
          {parts.map((part, index) =>
            typeof part === "string" ? (
              part
            ) : (
              <Text
                key={index}
                style={{ color: c.ink, fontFamily: font.medium }}
              >
                {"who" in part ? nameOf(part.who) : target}
              </Text>
            )
          )}
        </Text>
        {!!quote && (
          <Text
            numberOfLines={2}
            style={[
              s.detail,
              {
                color: c.reading,
                marginTop: 5,
                paddingLeft: 10,
                borderLeftWidth: 2,
                borderColor: c.edge,
              },
            ]}
          >
            {quote}
          </Text>
        )}
        <Text style={[s.small, { color: c.muted, marginTop: 2 }]}>
          {where ? where + " · " : ""}
          {timeOf(entry.at)}
        </Text>
      </View>
    </PressRow>
  )
}
