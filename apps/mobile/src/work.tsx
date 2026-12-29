import { useMemo, useState, type ComponentProps, type ReactNode } from "react"
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import ArrowRight from "lucide-react-native/icons/arrow-right"
import Folder from "lucide-react-native/icons/folder"
import type {
  ActivityActor,
  HomePin,
  HomeRun,
  HomeRunDoc,
} from "../../../packages/types/src/activity"
import {
  activityLevel,
  groupDocs,
  type GroupDoc,
} from "../../web/src/lib/latest-docs"
import {
  folderLabel,
  topFolder,
  type ShelfCard,
} from "../../web/src/lib/space-files"
import { stamp } from "./dates"
import { documentPath, type Row } from "./model"
import { Presence } from "./motion"
import type { Nav } from "./navigation"
import { useKnown, useSession } from "./session"
import {
  Avatar,
  Dot,
  docIcon,
  edge,
  inset,
  layout as s,
  useFit,
  useGrown,
  useLarge,
  More,
  PressRow,
  PressTile,
  radius,
  RowLink,
  Sheet,
  Sideways,
  spoken,
  Time,
  useColors,
} from "./ui"
import { useUnseen } from "./visit"

// How work shows wherever it is listed: who did it, to what, and when.

/** What to call whoever did something: the name they go by now, or You. */
export function useNames() {
  const { workspace } = useKnown()
  const self = (actor: ActivityActor) =>
    actor.kind === "person" &&
    (!workspace.teamContext || workspace.person?.activityId === actor.id)
  return {
    self,
    nameOf: (actor: ActivityActor) =>
      self(actor)
        ? "You"
        : workspace.presentations?.[actor.id]?.name ||
          actor.name ||
          (actor.kind === "person" ? "Someone" : "An agent"),
  }
}

export function Face({
  actor,
  size = 20,
}: {
  actor: ActivityActor
  size?: number
}) {
  const { workspace } = useKnown()
  const { self, nameOf } = useNames()
  return (
    <Avatar
      size={size}
      id={actor.id}
      name={self(actor) ? workspace.person?.name || "You" : nameOf(actor)}
    />
  )
}

/** Who worked somewhere, newest first, overlapping. */
export function Faces({ actors }: { actors: ActivityActor[] }) {
  const c = useColors()
  return (
    <View style={{ flexDirection: "row" }}>
      {actors.slice(0, 3).map((actor, index) => (
        <View
          key={actor.id}
          style={{
            marginLeft: index ? -7 : 0,
            borderRadius: 12,
            borderWidth: 2,
            borderColor: c.paper,
          }}
        >
          <Face actor={actor} />
        </View>
      ))}
    </View>
  )
}

/** Docs touched on each of the last 14 days, oldest first. */
export function Tracker({ days }: { days: number[] }) {
  const c = useColors()
  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", gap: 3 }}
    >
      {days.map((count, day) => (
        <View
          key={day}
          style={{
            width: 7.5,
            height: 7.5,
            borderRadius: 2.5,
            backgroundColor: c.levels[activityLevel(count)],
          }}
        />
      ))}
    </View>
  )
}

/** A Doc as a list knows it, for opening it and for its menu. */
export function docRow(
  space: string,
  doc: Pick<HomeRunDoc, "path" | "title" | "formatId"> & { at?: string },
  where = ""
): Row {
  return {
    kind: "doc",
    title: doc.title,
    detail: where,
    spaceId: space,
    pathInSpace: doc.path,
    format: doc.formatId,
    path: documentPath(space, doc.path),
    at: doc.at ? Date.parse(doc.at) : undefined,
  }
}
/** A folder, for what can be done with it. */
export const folderRow = (
  space: Row,
  path: string,
  title: string,
  holder = false
): Row => ({
  kind: "folder",
  title,
  detail: space.title,
  spaceId: space.spaceId,
  pathInSpace: path,
  holder,
  path:
    space.path +
    "/folders/" +
    path.split("/").map(encodeURIComponent).join("/"),
})
export const openDoc = (nav: Pick<Nav, "push">, row: Row) =>
  nav.push("Web", { path: row.path, title: row.title })

/** Who did it and when, under what they did it to. */
export function Byline({
  actor,
  created,
  at,
  path,
}: {
  actor: ActivityActor
  created: boolean
  at: string
  /** Where it is, said by its folder. */
  path?: string
}) {
  const c = useColors()
  const { nameOf } = useNames()
  const large = useLarge()
  const dot = !large && <Text style={[s.small, { color: c.muted }]}>·</Text>
  return (
    <View
      style={[s.row, { gap: 6, marginTop: 3 }, large && { flexWrap: "wrap" }]}
    >
      <Face actor={actor} />
      <Text
        numberOfLines={1}
        style={[s.detail, { color: c.muted, flexShrink: 1 }]}
      >
        {nameOf(actor)} {created ? "created" : "edited"}
      </Text>
      {!!path && topFolder(path) && (
        <>
          {dot}
          <FolderPlace path={path} />
        </>
      )}
      {dot}
      <Time at={Date.parse(at)} />
    </View>
  )
}

/** Docs More adds; the place itself has the rest. */
const moreSize = 8

/** The newest Docs somewhere, each with who touched it, and More of them. */
export function Latest({
  runs,
  limit,
  space,
  nav,
  menu,
  folders = false,
  rest: onward,
}: {
  runs: HomeRun[]
  limit: number
  space: Row
  nav: Pick<Nav, "push">
  menu: (row: Row) => void
  /** Says which folder each is in. */
  folders?: boolean
  /** Goes to what More doesn't reach. */
  rest?: ReactNode
}) {
  const c = useColors()
  const unseen = useUnseen()
  const { self, nameOf } = useNames()
  const large = useLarge()
  const fit = useFit()
  const [open, show] = useState(false)
  const { shown, rest, uncounted } = useMemo(
    () => groupDocs(runs, limit),
    [runs, limit]
  )
  const others = rest.length + uncounted
  const left = folders ? edge : inset.face
  const line = ({ doc, actor }: GroupDoc) => {
    const row = docRow(space.spaceId!, doc, space.title)
    const fresh = !self(actor) && unseen(row.path, Date.parse(doc.at))
    return (
      <PressRow
        key={doc.path}
        onPress={() => openDoc(nav, row)}
        onLongPress={() => menu(row)}
        accessibilityLabel={spoken(
          row.title,
          fresh && "New",
          nameOf(actor) + (doc.created ? " created" : " edited"),
          stamp(Date.parse(doc.at))
        )}
        style={{ paddingLeft: left, paddingRight: edge, paddingVertical: 7 }}
      >
        <View style={[s.row, { gap: 12 }]}>
          <Text
            numberOfLines={large ? 3 : 2}
            maxFontSizeMultiplier={fit(
              row.title,
              16,
              left + edge + (fresh ? 20 : 0)
            )}
            style={[s.label, s.fill, { color: fresh ? c.ink : c.reading }]}
          >
            {row.title}
          </Text>
          {fresh && <Dot />}
        </View>
        <Byline
          actor={actor}
          created={doc.created}
          at={doc.at}
          path={folders ? doc.path : undefined}
        />
      </PressRow>
    )
  }
  return (
    <>
      {shown.map(line)}
      {rest.length > 0 && (
        <Presence open={open}>{rest.slice(0, moreSize).map(line)}</Presence>
      )}
      {others > 0 && (rest.length > 0 || onward) && (
        <View
          style={[
            s.row,
            { gap: 14, paddingLeft: left, paddingTop: 7 },
            large && { flexWrap: "wrap" },
          ]}
        >
          {rest.length > 0 && (
            <More count={others} open={open} onPress={() => show(!open)} />
          )}
          {(open ? others > moreSize : !rest.length) && onward}
        </View>
      )}
    </>
  )
}

/** A quiet way on to a page with the rest. */
export function Onward({
  label,
  onPress,
}: {
  label: string
  onPress: () => void
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={onPress}
      style={({ pressed }) => [
        s.row,
        {
          alignSelf: "flex-start",
          gap: 5,
          minHeight: 32,
          opacity: pressed ? 0.6 : 1,
        },
      ]}
    >
      <Text style={[s.detail, { color: c.muted }]}>{label}</Text>
      <ArrowRight size={15} color={c.muted} />
    </Pressable>
  )
}

/** A card's width, grown with its words until it fills the page. */
const useCard = (width: number) =>
  Math.min(
    Math.max(width, useWindowDimensions().width - 2 * edge),
    useGrown(width)
  )

/** Something pinned: small, in the color of the Space it's in. */
export function PinChip({
  pin,
  tint,
  open,
  menu,
}: {
  pin: Pick<HomePin, "path" | "picture" | "status"> & { row: Row }
  tint: { ink: string; soft: string }
  open: (row: Row) => void
  menu?: (row: Row) => void
}) {
  const c = useColors()
  const { origin } = useSession()
  const [failed, fail] = useState(false)
  const Icon = docIcon(pin.row.format, pin.path)
  const here = pin.status === "active"
  const large = useLarge()
  const tall = useGrown(54)
  const wide = useCard(188)
  const fit = useFit()
  return (
    <PressTile
      disabled={!here}
      onPress={() => open(pin.row)}
      onLongPress={menu && (() => menu(pin.row))}
      style={[
        s.row,
        {
          gap: 10,
          width: wide,
          ...(large
            ? { minHeight: 90, flexGrow: 1, paddingVertical: 12 }
            : { height: tall }),
          padding: 6,
          paddingRight: 10,
          borderRadius: radius.control,
          borderWidth: 1,
          borderColor: c.panelEdge,
          backgroundColor: c.panel,
        },
      ]}
    >
      <View
        style={{
          width: 50,
          height: 40,
          borderRadius: 7,
          overflow: "hidden",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: tint.soft,
        }}
      >
        <Icon size={17} color={tint.ink} strokeWidth={1.8} />
        {!!pin.picture && !failed && here && (
          <Image
            source={{
              uri:
                origin +
                "/api/spaces/" +
                encodeURIComponent(pin.row.spaceId!) +
                "/documents/picture?path=" +
                encodeURIComponent(pin.path) +
                "&v=" +
                encodeURIComponent(pin.picture) +
                (pin.row.format === "worktable.quickdraw"
                  ? "&theme=" + (c.dark ? "dark" : "light")
                  : ""),
            }}
            onError={() => fail(true)}
            resizeMode="cover"
            style={StyleSheet.absoluteFill}
          />
        )}
      </View>
      <View style={s.fill}>
        <Text
          numberOfLines={here ? 2 : 1}
          maxFontSizeMultiplier={fit(pin.row.title, 14, 2 * edge + 78)}
          style={[s.detail, { lineHeight: 18, color: here ? c.ink : c.muted }]}
        >
          {pin.row.title}
        </Text>
        {!here && (
          <Text style={[s.small, { color: c.muted }]}>
            {pin.status === "archived" ? "Archived" : "Missing"}
          </Text>
        )}
      </View>
    </PressTile>
  )
}

/** Cards in one sideways row, from one edge of the screen to the other. */
export function Shelf({ children }: { children: ReactNode }) {
  return (
    <Sideways
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: 10, paddingHorizontal: edge }}
    >
      {children}
    </Sideways>
  )
}

/** The folder a Doc is in, by its name. */
export function FolderPlace({ path }: { path: string }) {
  const c = useColors()
  const folder = topFolder(path)
  if (!folder) return null
  return (
    <View style={[s.row, { gap: 5, flexShrink: 1 }]}>
      <Folder size={14} color={c.muted} strokeWidth={1.8} />
      <Text
        numberOfLines={1}
        style={[s.detail, { color: c.muted, flexShrink: 1 }]}
      >
        {folderLabel(folder)}
      </Text>
    </View>
  )
}

/** What one sitting was about. A file shows its kind; words show their title. */
export function DocCard({
  space,
  card,
  tint,
  open,
  menu,
}: {
  space: string
  card: ShelfCard
  tint: { ink: string; soft: string }
  open: (row: Row) => void
  menu: (row: Row) => void
}) {
  const c = useColors()
  const { nameOf } = useNames()
  const [more, show] = useState(false)
  const { doc } = card
  const row = docRow(space, {
    path: doc.path,
    title: doc.title,
    formatId: "format" in doc ? doc.format.id : doc.formatId,
    at: card.at,
  })
  const drawn =
    row.format === "worktable.html" ||
    row.format === "worktable.file" ||
    row.format === "worktable.quickdraw"
  const Icon = docIcon(row.format, doc.path)
  const others = card.more.length + card.uncounted
  const tall = useGrown(164)
  const wide = useCard(240)
  const large = useLarge()
  const fit = useFit()
  return (
    <>
      <PressTile
        onPress={() => open(row)}
        onLongPress={() => menu(row)}
        accessibilityLabel={spoken(
          row.title,
          card.actor && nameOf(card.actor),
          card.at && stamp(Date.parse(card.at))
        )}
        style={{
          width: wide,
          // Cards beside each other are as tall as the tallest.
          ...(large ? { minHeight: 240, flexGrow: 1 } : { height: tall }),
          padding: drawn ? 8 : 14,
          paddingBottom: 9,
          borderRadius: radius.card,
          borderWidth: 1,
          borderColor: c.panelEdge,
          backgroundColor: c.panel,
        }}
      >
        {drawn ? (
          <View
            style={[
              s.fill,
              {
                minHeight: 54,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 9,
                marginBottom: 9,
                backgroundColor: tint.soft,
              },
            ]}
          >
            <Icon size={24} color={tint.ink} strokeWidth={1.6} />
          </View>
        ) : (
          <>
            <FolderPlace path={doc.path} />
            <View style={{ height: 6 }} />
          </>
        )}
        <Text
          numberOfLines={drawn ? (large ? 2 : 1) : 3}
          maxFontSizeMultiplier={
            drawn ? fit(doc.title, 16, 62) : fit(doc.title, 20, 62)
          }
          style={[
            drawn ? s.label : [s.place, { fontSize: 18, lineHeight: 25 }],
            drawn && { paddingHorizontal: 6 },
            { color: c.ink },
          ]}
        >
          {doc.title}
        </Text>
        <View
          style={[
            s.row,
            {
              gap: 6,
              // As tall as More, so cards beside each other line up.
              minHeight: 32,
              marginTop: drawn ? 0 : "auto",
              paddingLeft: drawn ? 6 : 0,
            },
            large && { flexWrap: "wrap" },
          ]}
        >
          {card.actor && <Face actor={card.actor} size={18} />}
          {/* Beside More, the face alone says who. */}
          {card.actor && !others && (
            <Text
              numberOfLines={1}
              style={[s.detail, { color: c.muted, flexShrink: 1 }]}
            >
              {nameOf(card.actor)}
            </Text>
          )}
          {!!card.at && <Time at={Date.parse(card.at)} />}
          {others > 0 && (
            <View style={!large && { marginLeft: "auto", paddingLeft: 4 }}>
              <More count={others} onPress={() => show(true)} />
            </View>
          )}
        </View>
      </PressTile>
      {more && (
        <Sheet title={`${others} More`} close={() => show(false)}>
          {card.more.map((item) => {
            const row = docRow(space, item)
            return (
              <RowLink
                key={item.path}
                title={item.title}
                icon={docIcon(item.formatId, item.path)}
                at={row.at}
                onPress={() => {
                  show(false)
                  open(row)
                }}
              />
            )
          })}
          {card.uncounted > 0 && (
            <Text
              style={[
                s.detail,
                s.inset,
                { color: c.muted, paddingVertical: 8 },
              ]}
            >
              And {card.uncounted} more
            </Text>
          )}
        </Sheet>
      )}
    </>
  )
}

/** A row with who last changed it, across from its name. */
export function WorkRow({
  by,
  ...row
}: { by?: ActivityActor } & ComponentProps<typeof RowLink>) {
  return <RowLink {...row} trailing={by && <Face actor={by} />} />
}
