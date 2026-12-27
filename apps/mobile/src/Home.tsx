import { useMemo, useRef, useState, type ComponentRef } from "react"
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import ChevronUp from "lucide-react-native/icons/chevron-up"
import LockKeyhole from "lucide-react-native/icons/lock-keyhole"
import StickyNote from "lucide-react-native/icons/sticky-note"
import type { HomeFeed } from "../../../packages/types/src/activity"
import { RequestLink } from "./Inbox"
import { homeRuns, homeSections, type Row, type Run } from "./model"
import type { Nav } from "./navigation"
import {
  usePending,
  usePull,
  useRead,
  useSession,
  useSpaces,
  type Workspace,
} from "./session"
import { useDocMenu } from "./DocRow"
import { Busy, Failure, listStyle, RowBody } from "./states"
import { useScrollTop } from "./tabs"
import {
  Avatar,
  docIcon,
  RowLink,
  SectionTitle,
  SpaceIcon,
  Time,
  layout as s,
  useColors,
} from "./ui"

/** What to call whoever did something: the name they go by now, or You. */
function useName() {
  const { workspace } = useSession()
  const now = useRead<Workspace>("workspace").data ?? workspace
  return ({ id, name, person }: Run["who"]) => {
    const current = now.presentations?.[id]?.name || name
    if (!person) return current || "An agent"
    return !now.teamContext || now.person?.activityId === id
      ? "You"
      : current || "Someone"
  }
}

function RunLink({
  run,
  nav,
  space,
  menu,
}: {
  run: Run
  nav: Nav
  space?: Row
  menu: (row: Row) => void
}) {
  const c = useColors()
  const nameOf = useName()
  const { workspace } = useSession()
  const now = useRead<Workspace>("workspace").data ?? workspace
  const look = now.presentations?.[run.who.id]
  const [open, show] = useState(false)
  const [lead, ...rest] = run.docs
  const others = rest.length + run.more
  const name = nameOf(run.who)
  const visit = (row: Row) =>
    nav.push("Web", { path: row.path, title: row.title })
  return (
    <>
      <Pressable
        accessibilityRole="button"
        onPress={() => visit(lead!)}
        onLongPress={() => menu(lead!)}
        style={({ pressed }) => [
          s.row,
          s.inset,
          { gap: 12, backgroundColor: pressed ? c.field : undefined },
        ]}
      >
        <Avatar
          name={name === "You" ? now.person?.name || name : name}
          id={run.who.id}
          platform={look?.platform}
          icon={look?.icon}
          size={34}
        />
        <RowBody>
          <View style={s.row}>
            <Text
              numberOfLines={1}
              style={[s.fill, s.label, { color: c.ink, fontSize: 16 }]}
            >
              {lead!.title}
            </Text>
            {!!lead!.at && <Time at={lead!.at} />}
          </View>
          <View style={[s.row, { gap: 5 }]}>
            {space && <SpaceIcon row={space} size={14} bare />}
            <Text
              numberOfLines={1}
              style={[
                s.caption,
                { flexShrink: 1, fontSize: 14, color: c.muted },
              ]}
            >
              {lead!.detail} · {name} {run.created ? "created" : "edited"}
            </Text>
            {others > 0 && (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                hitSlop={14}
                onPress={() => show(!open)}
                style={[s.row, { gap: 2 }]}
              >
                <Text style={[s.caption, { fontSize: 14, color: c.focus }]}>
                  · {others} More
                </Text>
                {open ? (
                  <ChevronUp size={14} color={c.focus} />
                ) : (
                  <ChevronDown size={14} color={c.focus} />
                )}
              </Pressable>
            )}
          </View>
        </RowBody>
      </Pressable>
      {open &&
        rest.map((row) => {
          const Icon = docIcon(row.format, row.pathInSpace)
          return (
            <Pressable
              key={row.path}
              accessibilityRole="button"
              onPress={() => visit(row)}
              onLongPress={() => menu(row)}
              style={({ pressed }) => [
                s.row,
                {
                  minHeight: 46,
                  paddingLeft: 62,
                  paddingRight: 16,
                  backgroundColor: pressed ? c.field : undefined,
                },
              ]}
            >
              <Icon size={17} color={c.muted} strokeWidth={1.8} />
              <Text
                numberOfLines={1}
                style={[s.fill, s.label, { color: c.reading }]}
              >
                {row.title}
              </Text>
              {!!row.at && <Time at={row.at} />}
            </Pressable>
          )
        })}
      {open && run.more > 0 && (
        <Text
          style={[
            s.caption,
            { color: c.muted, paddingLeft: 62, paddingVertical: 8 },
          ]}
        >
          And {run.more} more
        </Text>
      )}
    </>
  )
}

export function Home({ nav, showInbox }: { nav: Nav; showInbox: () => void }) {
  const c = useColors(),
    p = usePending(),
    places = useSpaces(),
    home = useRead<HomeFeed>("home")
  const pull = usePull(home, places, p)
  const { width } = useWindowDimensions()
  const list = useRef<ComponentRef<typeof ScrollView>>(null)
  useScrollTop("Home", list)
  const { menu, sheet } = useDocMenu()
  const pins = useMemo(
    () =>
      places.data && home.data
        ? homeSections(places.data, home.data)[0]!.rows
        : [],
    [places.data, home.data]
  )
  const runs = useMemo(
    () =>
      places.data && home.data
        ? homeRuns(places.data, home.data).slice(0, 6)
        : [],
    [places.data, home.data]
  )
  const placeOf = (row: Row) =>
    places.rows.find((place) => place.spaceId === row.spaceId)
  if (!home.data || !places.data)
    return home.isError || places.isError ? (
      <Failure
        retry={() => {
          void home.refetch()
          void places.refetch()
        }}
      />
    ) : (
      <Busy />
    )
  const bare = !pins.length && !runs.length
  return (
    <ScrollView
      ref={list}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={listStyle}
      refreshControl={
        <RefreshControl
          {...pull}
          colors={[c.focus]}
          tintColor={c.muted}
          progressBackgroundColor={c.raised}
        />
      }
    >
      {p.rows[0] && (
        <>
          <Pressable
            onPress={showInbox}
            accessibilityRole="button"
            style={[s.row, s.inset, { minHeight: 48, paddingTop: 6, gap: 5 }]}
          >
            <Text style={[s.title, s.fill, { color: c.ink }]}>Inbox</Text>
            <Text style={[s.caption, { color: c.focus }]}>{p.data?.total}</Text>
            <ChevronRight size={15} color={c.focus} />
          </Pressable>
          {p.rows.slice(0, 2).map((row, i) => (
            <RequestLink key={row.path + i} row={row} nav={nav} />
          ))}
        </>
      )}
      {!!pins.length && (
        <>
          <SectionTitle title="Pinned" />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[
              s.inset,
              s.row,
              { paddingVertical: 4, alignItems: "stretch" },
            ]}
          >
            {pins.map((r) => (
              <Pressable
                key={r.path}
                accessibilityRole="button"
                onPress={() =>
                  nav.push("Web", { path: r.path, title: r.title })
                }
                onLongPress={() => menu(r)}
                style={({ pressed }) => ({
                  padding: 12,
                  width: Math.min(220, Math.max(146, (width - 42) / 2)),
                  minHeight: 74,
                  borderRadius: 12,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.edge,
                  backgroundColor: pressed ? c.field : c.raised,
                  gap: 5,
                })}
              >
                <View style={s.row}>
                  <SpaceIcon size={20} row={placeOf(r) ?? r} />
                  <Text
                    style={[s.caption, s.fill, { color: c.muted }]}
                    numberOfLines={1}
                  >
                    {r.detail}
                  </Text>
                </View>
                <Text
                  numberOfLines={2}
                  style={[
                    s.title,
                    { color: c.ink, fontSize: 15, lineHeight: 20 },
                  ]}
                >
                  {r.title}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </>
      )}
      {!!runs.length && (
        <>
          <SectionTitle title="Recent" />
          {runs.map((run) => (
            <RunLink
              key={run.id}
              run={run}
              nav={nav}
              space={placeOf(run.docs[0]!)}
              menu={menu}
            />
          ))}
        </>
      )}
      {bare && !!places.rows.length && (
        <>
          <SectionTitle title="Spaces" />
          {places.rows.map((row) => (
            <RowLink
              key={row.path}
              title={row.title}
              leading={<SpaceIcon row={row} />}
              onPress={() => nav.push("Space", { row })}
            />
          ))}
        </>
      )}
      <View style={{ marginTop: 12 }}>
        <RowLink
          title="Private Notes"
          icon={StickyNote}
          trailing={<LockKeyhole size={16} color={c.muted} />}
          onPress={() => nav.push("Notes")}
        />
      </View>
      {sheet}
    </ScrollView>
  )
}
