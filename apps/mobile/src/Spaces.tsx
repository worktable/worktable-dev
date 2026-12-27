import { Fragment, useMemo, useRef, useState } from "react"
import { SectionList, Text, View } from "react-native"
import { Alert } from "./alert"
import { useQueryClient } from "@tanstack/react-query"
import { setStringAsync } from "expo-clipboard"
import FileText from "lucide-react-native/icons/file-text"
import Folder from "lucide-react-native/icons/folder"
import FolderInput from "lucide-react-native/icons/folder-input"
import Layers from "lucide-react-native/icons/layers"
import LinkIcon from "lucide-react-native/icons/link"
import Pin from "lucide-react-native/icons/pin"
import PinOff from "lucide-react-native/icons/pin-off"
import Plus from "lucide-react-native/icons/plus"
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal"
import type { HomeFeed, HomePlace } from "../../../packages/types/src/activity"
import { useArrangement } from "./arrange"
import { request, RequestError } from "./device"
import { arranged, documentPath, type Row } from "./model"
import type { Nav } from "./navigation"
import {
  homeFeed,
  refresh,
  refreshWork,
  usePull,
  useRead,
  useSession,
  useSpaces,
} from "./session"
import { Busy, Failure, listStyle } from "./states"
import { useScrollTop } from "./tabs"
import { NameSheet } from "./ThreadActions"
import {
  Action,
  Choice,
  Empty,
  FaceDivider,
  layout as s,
  Option,
  PressRow,
  SectionTitle,
  Sheet,
  SheetField,
  SpaceIcon,
  Time,
  useColors,
} from "./ui"
import { Faces, Tracker } from "./work"

/** Pin, group, copy: the same for a Space wherever it is shown. */
export function SpaceSheet({
  row,
  close,
  details,
}: {
  row: Row
  close: () => void
  details: () => void
}) {
  const { origin } = useSession()
  const { arrangement, pin, move, group } = useArrangement()
  const [view, show] = useState<"move" | "new">()
  const id = row.spaceId!
  if (view === "new")
    return (
      <NameSheet
        title="New Group"
        label="Group name"
        max={60}
        action="Create"
        save={(name) => group(name, id)}
        close={close}
      />
    )
  const current = arrangement?.spaceGroups[id]
  if (view === "move" && arrangement)
    return (
      <Sheet title="Move to Group" close={close}>
        {[...arrangement.groups]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((item) => (
            <Option
              key={item.id}
              label={item.name}
              on={item.id === current}
              onPress={() => {
                close()
                move(id, item.id)
              }}
            />
          ))}
        <Option
          label="No Group"
          on={!arrangement.groups.some((item) => item.id === current)}
          onPress={() => {
            close()
            move(id)
          }}
        />
        <Choice icon={Plus} label="New Group" onPress={() => show("new")} />
      </Sheet>
    )
  const pinned = arrangement?.pins.includes(id)
  return (
    <Sheet title={row.title} close={close}>
      {arrangement && (
        <>
          <Choice
            icon={pinned ? PinOff : Pin}
            label={pinned ? "Unpin" : "Pin"}
            onPress={() => {
              close()
              pin(id)
            }}
          />
          <Choice
            icon={FolderInput}
            label="Move to Group"
            onPress={() => show("move")}
          />
        </>
      )}
      <Choice
        icon={LinkIcon}
        label="Copy Link"
        onPress={() => {
          close()
          void setStringAsync(origin + row.path)
        }}
      />
      <Choice
        icon={SlidersHorizontal}
        label="Space Details"
        onPress={() => {
          close()
          details()
        }}
      />
    </Sheet>
  )
}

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
  return (
    <PressRow
      accessibilityLabel={row.title}
      onPress={open}
      onLongPress={menu}
      style={[s.item, { minHeight: 64 }]}
    >
      <SpaceIcon row={row} />
      <View style={[s.fill, { gap: 6 }]}>
        <Text numberOfLines={1} style={[s.label, { color: c.ink }]}>
          {row.title}
        </Text>
        {place && <Tracker days={place.days} />}
      </View>
      {place && (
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
  const [picked, pick] = useState<Row>()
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
  if (q.isError && !q.data) return <Failure retry={() => void q.refetch()} />
  return (
    <>
      <SectionList
        ref={list}
        contentContainerStyle={listStyle}
        sections={sections}
        stickySectionHeadersEnabled={false}
        keyExtractor={(row) => row.path}
        {...pull}
        ItemSeparatorComponent={FaceDivider}
        ListEmptyComponent={
          q.isPending ? (
            <Busy round />
          ) : (
            <Empty title="No Spaces yet" icon={Layers} />
          )
        }
        renderSectionHeader={({ section }) =>
          section.title ? (
            <SectionTitle title={section.title} />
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
        <SpaceSheet
          row={picked}
          close={() => pick(undefined)}
          details={() =>
            nav.push("Web", { path: picked.path, title: picked.title })
          }
        />
      )}
    </>
  )
}

export function NewSpace({
  close,
  opened,
}: {
  close: () => void
  opened: (row: Row) => void
}) {
  const cache = useQueryClient()
  const { origin, workspace } = useSession()
  return (
    <NameSheet
      title="New Space"
      label="Space name"
      max={100}
      action="Create"
      close={close}
      save={(name) =>
        void request<{ spaceId: string }>(
          origin,
          "spaces",
          "POST",
          { name },
          workspace.contentEpoch
        ).then(
          ({ spaceId }) => {
            refresh(cache, "spaces")
            opened({
              kind: "space",
              spaceId,
              title: name,
              detail: "",
              path: "/spaces/" + encodeURIComponent(spaceId),
            })
          },
          (error) =>
            Alert.alert(
              error instanceof RequestError && error.status === 403
                ? "You can’t add Spaces here"
                : "Couldn’t create this Space"
            )
        )
      }
    />
  )
}

/** Every Space to choose from, grouped as the Spaces tab groups them. */
export function SpaceChoices({
  pick,
  chosen,
  editable = false,
}: {
  pick: (row: Row) => void
  chosen?: string
  /** Only the ones someone can add to. */
  editable?: boolean
}) {
  const { rows } = useSpaces()
  const { arrangement } = useArrangement()
  return arranged(
    editable ? rows.filter((row) => !row.readOnly) : rows,
    arrangement
  ).map(({ title, data }) => (
    <Fragment key={title}>
      {!!title && <SectionTitle title={title} />}
      {data.map((row) => (
        <Option
          key={row.path}
          leading={<SpaceIcon row={row} />}
          label={row.title}
          on={row.spaceId === chosen}
          onPress={() => pick(row)}
        />
      ))}
    </Fragment>
  ))
}

export function ChooseSpace({
  pick,
  close,
}: {
  pick: (row: Row) => void
  close: () => void
}) {
  const q = useSpaces()
  const rows = q.rows.filter((row) => !row.readOnly)
  return (
    <Sheet title="New Doc in" close={close}>
      {q.isError && !q.data ? (
        <Failure retry={() => void q.refetch()} />
      ) : q.isPending ? (
        <Busy />
      ) : !rows.length ? (
        <Empty title="No Spaces yet" icon={Folder} />
      ) : (
        <SpaceChoices pick={pick} editable />
      )}
    </Sheet>
  )
}

export function NewDoc({
  space,
  folder,
  close,
  opened,
}: {
  space: string
  folder: string
  close: () => void
  opened: (path: string, title: string) => void
}) {
  const c = useColors(),
    cache = useQueryClient(),
    { origin, workspace } = useSession()
  const [name, set] = useState("")
  const [busy, saving] = useState(false)
  const [error, report] = useState("")
  const title = name.trim()
  async function saveDoc() {
    if (!title || busy) return
    if (/[\\/]/.test(title) || title === "." || title === "..") {
      report("A title can’t have a slash in it.")
      return
    }
    saving(true)
    try {
      const result = await request<{ path: string }>(
        origin,
        "spaces/" + encodeURIComponent(space) + "/docs",
        "POST",
        {
          title: folder + title,
          lifetime: "durable",
          content: [
            {
              type: "heading",
              props: { level: 1 },
              content: [{ type: "text", text: title, styles: {} }],
            },
          ],
        },
        workspace.contentEpoch
      )
      refreshWork(cache, space)
      opened(documentPath(space, result.path), title)
    } catch (error) {
      report(
        error instanceof RequestError && error.status === 409
          ? "There’s already a Doc with this title."
          : error instanceof RequestError
            ? "Couldn’t create this Doc."
            : "The connection dropped. Check whether the Doc is there before trying again."
      )
      saving(false)
    }
  }
  return (
    <Sheet
      title="New Doc"
      close={() => {
        if (!busy) close()
      }}
    >
      <View style={[s.inset, { gap: 12, paddingVertical: 10 }]}>
        <SheetField
          accessibilityLabel="Doc title"
          placeholder="Title"
          value={name}
          editable={!busy}
          onChangeText={(value) => {
            set(value)
            report("")
          }}
          returnKeyType="done"
          onSubmitEditing={() => void saveDoc()}
        />
        {!!error && (
          <Text
            accessibilityRole="alert"
            style={[s.detail, { color: c.warning }]}
          >
            {error}
          </Text>
        )}
        <Action
          primary
          disabled={!title || busy}
          label={busy ? "Creating…" : "Create"}
          onPress={() => void saveDoc()}
        />
      </View>
    </Sheet>
  )
}
