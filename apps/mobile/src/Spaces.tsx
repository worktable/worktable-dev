import { useMemo, useRef, useState } from "react"
import { SectionList, Text, View } from "react-native"
import { renderPageScroll } from "./PageScroll"
import Archive from "lucide-react-native/icons/archive"
import Ellipsis from "lucide-react-native/icons/ellipsis"
import Layers from "lucide-react-native/icons/layers"
import type { HomeFeed, HomePlace } from "../../../packages/types/src/activity"
import { useArrangement } from "./arrange"
import { Between } from "./edges"
import { arranged, spaceRows, type Row } from "./model"
import type { Nav } from "./navigation"
import { homeFeed, usePull, useRead, useSpaces } from "./session"
import { GroupSheet, SpaceSheet } from "./SpaceSheet"
import { Busy, Failure, listStyle, Refresh } from "./states"
import { useScrollTop } from "./tabs"
import {
  Action,
  edge,
  Empty,
  FaceDivider,
  inset,
  layout as s,
  PressRow,
  RowLink,
  SectionTitle,
  SpaceIcon,
  Time,
  Under,
  useColors,
  useFit,
  useLarge,
} from "./ui"
import { Faces, Tracker } from "./work"

/** One Space: its last two weeks, who worked there, and when. */
function SpaceRow({
  row,
  place,
  open,
  menu,
}: {
  row: Row
  place?: HomePlace
  open: () => void
  menu: () => void
}) {
  const c = useColors()
  const large = useLarge()
  const fit = useFit()
  return (
    <PressRow
      accessibilityLabel={row.title}
      onPress={open}
      onLongPress={menu}
      style={[s.item, { minHeight: 64 }, large && s.tall]}
    >
      <SpaceIcon row={row} />
      <View style={[s.fill, { gap: 6 }]}>
        <Text
          numberOfLines={large ? 2 : 1}
          maxFontSizeMultiplier={fit(row.title, 16, inset.face + edge)}
          style={[s.label, { color: c.ink }]}
        >
          {row.title}
        </Text>
        {place && <Tracker days={place.days} />}
        {place && large && (
          <Under>
            <Faces actors={place.actors} />
            <Time at={Date.parse(place.lastAt)} />
          </Under>
        )}
      </View>
      {place && !large && (
        <>
          <Faces actors={place.actors} />
          <View style={{ minWidth: 54, alignItems: "flex-end" }}>
            <Time at={Date.parse(place.lastAt)} />
          </View>
        </>
      )}
    </PressRow>
  )
}

export function Spaces({ nav }: { nav: Nav }) {
  const q = useSpaces()
  const home = useRead<HomeFeed>(homeFeed)
  const pull = usePull(q, home)
  const { arrangement } = useArrangement()
  const c = useColors()
  const [picked, pick] = useState<Row>()
  const [group, choose] = useState<{ id: string; title: string }>()
  const away = useMemo(
    () => (q.data ? spaceRows(q.data, true).length : 0),
    [q.data]
  )
  const list = useRef<SectionList<Row>>(null)
  useScrollTop("Spaces", list)
  const sections = useMemo(
    () => arranged(q.rows, arrangement),
    [q.rows, arrangement]
  )
  const places = useMemo(
    () => new Map(home.data?.places?.map((place) => [place.id, place])),
    [home.data]
  )
  if (q.isError && !q.data)
    return (
      <Between>
        <Failure retry={() => void q.refetch()} />
      </Between>
    )
  return (
    <>
      <SectionList
        renderScrollComponent={renderPageScroll}
        ref={list}
        contentContainerStyle={listStyle}
        sections={sections}
        stickySectionHeadersEnabled={false}
        keyExtractor={(row) => row.path}
        refreshControl={<Refresh {...pull} />}
        ItemSeparatorComponent={FaceDivider}
        ListEmptyComponent={
          q.isPending ? (
            <Busy round />
          ) : (
            <Empty title="No Spaces yet" icon={Layers} />
          )
        }
        ListFooterComponent={
          away ? (
            <RowLink
              icon={Archive}
              title="Archived Spaces"
              count={away}
              onPress={() => nav.push("Archived")}
            />
          ) : undefined
        }
        renderSectionHeader={({ section }) =>
          section.title ? (
            <SectionTitle
              title={section.title}
              action={
                section.id && (
                  // Its dots line up with what ends the rows under it.
                  <View style={{ marginRight: -12 }}>
                    <Action
                      compact
                      icon={Ellipsis}
                      label={section.title + ", Menu"}
                      tone={c.muted}
                      onPress={() =>
                        choose({ id: section.id!, title: section.title })
                      }
                    />
                  </View>
                )
              }
            />
          ) : (
            <View style={{ height: 8 }} />
          )
        }
        renderItem={({ item }) => (
          <SpaceRow
            row={item}
            place={places.get(item.spaceId!)}
            open={() => nav.push("Space", { row: item })}
            menu={() => pick(item)}
          />
        )}
      />
      {picked && (
        <SpaceSheet row={picked} close={() => pick(undefined)} nav={nav} />
      )}
      {group && <GroupSheet group={group} close={() => choose(undefined)} />}
    </>
  )
}
