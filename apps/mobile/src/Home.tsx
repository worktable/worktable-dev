import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ComponentRef,
} from "react"
import { AppState, ScrollView, Text, View } from "react-native"
import { PageScroll } from "./PageScroll"
import { useIsFocused } from "@react-navigation/native"
import FileText from "lucide-react-native/icons/file-text"
import LockKeyhole from "lucide-react-native/icons/lock-keyhole"
import StickyNote from "lucide-react-native/icons/sticky-note"
import type { HomeFeed, HomeRun } from "../../../packages/types/src/activity"
import { ArchivingLine } from "./Archiving"
import { useDocMenu } from "./DocSheet"
import { RequestCard } from "./Inbox"
import type { Row } from "./model"
import type { Nav } from "./navigation"
import {
  homeFeed,
  Offline,
  useKnown,
  usePending,
  usePull,
  useRead,
  useSpaces,
} from "./session"
import { Between } from "./edges"
import { Busy, Failure, listStyle, Notice, Refresh } from "./states"
import { useScrollTop } from "./tabs"
import {
  edge,
  Empty,
  inset,
  layout as s,
  PressTile,
  RowLink,
  SectionTitle,
  SpaceIcon,
  useColors,
  useFit,
  useLarge,
} from "./ui"
import { visitHome } from "./visit"
import { docRow, Latest, Onward, openDoc, PinChip, Shelf } from "./work"

/** Spaces whose newest work shows; Activity has the rest. */
const groups = 4
/** Docs under each Space before More, and under the only one there is. */
const groupSize = 3
const aloneSize = 8

/** The newest work in one Space, under its name. */
function SpaceGroup({
  space,
  runs,
  limit,
  nav,
  menu,
}: {
  space: Row
  runs: HomeRun[]
  limit: number
  nav: Nav
  menu: (row: Row) => void
}) {
  const c = useColors()
  const large = useLarge()
  const fit = useFit()
  const enter = () => nav.push("Space", { row: space })
  return (
    <View style={{ marginBottom: 26 }}>
      <PressTile
        accessibilityLabel={space.title}
        onPress={enter}
        style={[s.row, s.inset, { gap: 12, minHeight: 44 }]}
      >
        <SpaceIcon row={space} />
        <Text
          numberOfLines={large ? 2 : 1}
          maxFontSizeMultiplier={fit(space.title, 16, inset.face + edge)}
          style={[s.title, s.fill, { color: c.ink }]}
        >
          {space.title}
        </Text>
      </PressTile>
      <Latest
        runs={runs}
        limit={limit}
        space={space}
        nav={nav}
        menu={menu}
        rest={<Onward label="Open Space" onPress={enter} />}
      />
    </View>
  )
}

function greeting(name?: string) {
  const hour = new Date().getHours()
  const part =
    hour >= 5 && hour < 12
      ? "Good morning"
      : hour >= 12 && hour < 18
        ? "Good afternoon"
        : "Good evening"
  // Someone who hasn't said their name isn't greeted by one.
  const first = name?.trim().split(/\s+/)[0]
  return first && first !== "Owner" ? `${part}, ${first}` : part
}

export function Home({
  nav,
  shown,
  showInbox,
}: {
  nav: Nav
  /** Whether Home is the tab that is open. */
  shown: boolean
  showInbox: () => void
}) {
  const c = useColors(),
    pending = usePending(),
    places = useSpaces(),
    home = useRead<HomeFeed>(homeFeed)
  const { workspace } = useKnown()
  const hello = greeting(workspace.person?.name)
  const fit = useFit()
  const pull = usePull(home, places, pending)
  const list = useRef<ComponentRef<typeof ScrollView>>(null)
  useScrollTop("Home", list)
  const { menu, sheet } = useDocMenu()
  const offline = useContext(Offline)
  const here = useIsFocused() && shown
  useEffect(() => {
    if (!here) return
    visitHome()
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") visitHome()
    })
    return () => app.remove()
  }, [here])
  const spaces = useMemo(
    () => new Map(places.rows.map((row) => [row.spaceId!, row])),
    [places.rows]
  )
  if (!home.data || !places.data)
    return (
      <Between>
        {home.isError || places.isError ? (
          <Failure
            retry={() => {
              void home.refetch()
              void places.refetch()
            }}
          />
        ) : (
          <Busy round />
        )}
      </Between>
    )
  const runs = home.data.runs.filter((run) => spaces.has(run.spaceId))
  const active = (home.data.places ?? []).filter(
    (place) => spaces.has(place.id) && !!place.runs?.length
  )
  // Quiet for two weeks, or a server that doesn't say: what came last.
  const latest = active.length
    ? active.map((place) => ({ id: place.id, runs: place.runs }))
    : [...new Set(runs.map((run) => run.spaceId))].map((id) => ({
        id,
        runs: runs.filter((run) => run.spaceId === id),
      }))
  const pins = (home.data.pins ?? []).filter((pin) => spaces.has(pin.spaceId))
  const { total } = pending
  return (
    <PageScroll
      ref={list}
      contentContainerStyle={listStyle}
      refreshControl={<Refresh {...pull} />}
    >
      <Text
        accessibilityRole="header"
        maxFontSizeMultiplier={fit(hello, 26)}
        style={[s.display, s.inset, { color: c.ink, marginTop: 14 }]}
      >
        {hello}
      </Text>
      {offline && <Notice>Offline</Notice>}
      {!!pending.rows.length && (
        <>
          <SectionTitle
            title="Inbox"
            action={
              total > 3 && <Onward label={`All ${total}`} onPress={showInbox} />
            }
          />
          <RequestCard rows={pending.rows.slice(0, 3)} nav={nav} />
        </>
      )}
      {!!pins.length && (
        <>
          <SectionTitle title="Pinned" />
          <Shelf>
            {pins.map((pin) => {
              const space = spaces.get(pin.spaceId)!
              return (
                <PinChip
                  key={pin.spaceId + "/" + pin.path}
                  pin={{
                    ...pin,
                    row: docRow(
                      pin.spaceId,
                      {
                        path: pin.path,
                        title: pin.title ?? pin.path.split("/").at(-1)!,
                        formatId: pin.formatId ?? "",
                      },
                      space.title
                    ),
                  }}
                  tint={c.recognition(space.spaceId!, space.color)}
                  open={(row) => openDoc(nav, row)}
                  menu={menu}
                />
              )
            })}
          </Shelf>
        </>
      )}
      {latest.length ? (
        <>
          <SectionTitle title="Latest" />
          <View style={{ height: 4 }} />
          {latest.slice(0, groups).map((place) => (
            <SpaceGroup
              key={place.id}
              space={spaces.get(place.id)!}
              runs={
                latest.length === 1
                  ? runs.filter((run) => run.spaceId === place.id)
                  : place.runs
              }
              limit={latest.length === 1 ? aloneSize : groupSize}
              nav={nav}
              menu={menu}
            />
          ))}
          <View style={[s.inset, { marginBottom: 14 }]}>
            <Onward label="All Activity" onPress={() => nav.push("Activity")} />
          </View>
        </>
      ) : (
        <Empty
          icon={FileText}
          title="Nothing here yet"
          body="What you and your agents make shows up here."
        />
      )}
      <ArchivingLine items={home.data.temporary ?? []} nav={nav} />
      <RowLink
        title="Private Notes"
        icon={StickyNote}
        trailing={<LockKeyhole size={16} color={c.muted} />}
        onPress={() => nav.push("Notes")}
      />
      {sheet}
    </PageScroll>
  )
}
