import { useRef, useState, type ComponentRef, type ReactNode } from "react"
import { FlatList, TextInput, View } from "react-native"
import { renderPageScroll } from "./PageScroll"
import type { LucideIcon } from "lucide-react-native"
import Database from "lucide-react-native/icons/database"
import History from "lucide-react-native/icons/history"
import Library from "lucide-react-native/icons/library"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import SearchIcon from "lucide-react-native/icons/search"
import Settings from "lucide-react-native/icons/settings"
import X from "lucide-react-native/icons/x"
import { searchResultKind } from "../../../packages/types/src/search-kinds"
import { libraryKey } from "../../../packages/types/src/library-key"
import { recentOpenSpace, type RecentOpen } from "../../web/src/lib/recent-list"
import { matchPlaces } from "../../web/src/lib/search-places"
import { BackIcon, tabs } from "./bars"
import { Filter, Filters, SpaceFilter, SpaceFilterSheet } from "./Filters"
import { documentPath, preview } from "./model"
import { openTab, useDestination, type Screen } from "./navigation"
import { recentOpens } from "./recent"
import { useRecentDocs, useSearch, type Hit, type Kind } from "./search"
import { useSpaces } from "./session"
import { Busy, Failure, listStyle } from "./states"
import {
  Action,
  docIcon,
  Empty,
  Option,
  RowLink,
  SectionTitle,
  Sheet,
  TextField,
  SpaceIcon,
  layout as s,
  useColors,
} from "./ui"
import { openDoc } from "./work"

const kinds: [Kind | undefined, string][] = [
  [undefined, "Everything"],
  ["doc", "Docs"],
  ["html", "HTML Docs"],
  ["drawing", "Drawings"],
  ["file", "Files"],
  ["record", "Records"],
  ["thread", "Threads"],
]

type Result = {
  key: string
  title: string
  icon?: LucideIcon
  leading?: ReactNode
  detail?: string
  /** The heading over it, when it starts a group. */
  heading?: string
  open: () => void
}

/** What a page someone opened is, for the filter. */
function kindOf(open: RecentOpen): Kind | undefined {
  if (open.role === "thread") return "thread"
  if (open.role === "document")
    return searchResultKind({
      type: "doc",
      format: open.formatId ? { id: open.formatId } : undefined,
    })
  return open.role === "skill" ? undefined : "record"
}

function recentIcon(open: RecentOpen) {
  if (open.role === "document") return docIcon(open.formatId, open.path)
  if (open.role === "thread") return MessagesSquare
  return open.role === "skill" ? Library : Database
}

function hitIcon(hit: Hit) {
  if (hit.skill) return Library
  if (hit.type === "thread") return MessagesSquare
  return hit.type === "record" ? Database : docIcon(hit.format?.id, hit.path)
}

/** Where a hit that isn't a message opens. */
function hitPath(hit: Hit) {
  if (hit.skill)
    return `/library/${encodeURIComponent(libraryKey(hit.skill.library))}/${encodeURIComponent(hit.skill.id)}`
  const space = "/spaces/" + encodeURIComponent(hit.spaceId!)
  if (hit.type === "record" && hit.collectionId)
    return [space, "records", hit.collectionId, hit.recordId]
      .filter((part) => part !== undefined)
      .map((part, index) => (index > 1 ? encodeURIComponent(part) : part))
      .join("/")
  return hit.path ? documentPath(hit.spaceId, hit.path) : space
}

export function Search({ route, navigation: nav }: Screen<"Search">) {
  const [query, set] = useState("")
  const field = useRef<ComponentRef<typeof TextInput>>(null)
  const [thread, scope] = useState(route.params.thread)
  const c = useColors()
  const [kind, only] = useState<Kind | undefined>(
    route.params.threads ? "thread" : undefined
  )
  const [space, within] = useState(route.params.space)
  const [picking, pick] = useState<"kind" | "space">()
  const q = useSearch(query, { thread, space, kind, archived: true })
  const spaceRows = useSpaces().rows
  const visit = useDestination(nav)
  const text = query.trim()
  const marked = [query, ...(q.data?.corrected ?? [])].join(" ")
  const place = spaceRows.find((row) => row.spaceId === space)
  const label = thread
    ? "Search This Thread"
    : place
      ? "Search " + place.title
      : "Search"
  // Read as search opens, so the list holds still while its pages open.
  const [opened] = useState(recentOpens)
  const recent = opened
    .filter((open) => {
      const at = recentOpenSpace(open)
      return (
        // Only pages in Spaces this person can still open.
        (!at || spaceRows.some((row) => row.spaceId === at)) &&
        (!space || at === space) &&
        (!kind || kindOf(open) === kind)
      )
    })
    .slice(0, 12)
  // Until something has been opened on this phone, what others changed.
  const latest = useRecentDocs(space)
  const recentRows: Result[] = recent.length
    ? recent.map((open) => ({
        key: open.path,
        title: open.title,
        icon: recentIcon(open),
        detail: space
          ? undefined
          : spaceRows.find((row) => row.spaceId === recentOpenSpace(open))
              ?.title,
        open: () => {
          if (!visit(open.path, open.title))
            nav.push("Web", { path: open.path, title: open.title })
        },
      }))
    : kind || opened.length
      ? []
      : latest.map((row) => ({
          key: row.path,
          title: row.title,
          icon: docIcon(row.format, row.pathInSpace),
          detail: space ? undefined : row.detail,
          open: () => openDoc(nav, row),
        }))
  if (recentRows[0])
    recentRows[0].heading = recent.length ? "Recent" : "Recent Docs"
  function openHit(hit: Hit) {
    if (hit.threadId && thread)
      nav.popTo("Conversation", {
        ...thread,
        target: hit.messageId,
        jump: Date.now(),
      })
    else if (hit.threadId)
      nav.push("Conversation", {
        id: hit.threadId,
        space: hit.spaceId,
        title: hit.title,
        target: hit.messageId,
      })
    else if (hit.spaceId)
      nav.push("Web", { title: hit.title, path: hitPath(hit) })
  }
  /** The app's own pages and the Spaces, which match as someone types. */
  const places = [
    ...tabs.map(([name, icon]) => ({
      id: name,
      name,
      icon,
      open: () => openTab(nav, name, true),
    })),
    {
      id: "Activity",
      name: "Activity",
      icon: History,
      open: () => nav.push("Activity"),
    },
    {
      id: "Library",
      name: "Library",
      icon: Library,
      open: () => nav.push("Web", { path: "/library/", title: "Library" }),
    },
    {
      id: "Settings",
      name: "Settings",
      icon: Settings,
      open: () => nav.push("Web", { path: "/settings", title: "Settings" }),
    },
    ...spaceRows.map((row) => ({
      id: row.path,
      name: row.title,
      detail: "Space",
      leading: <SpaceIcon row={row} />,
      open: () => nav.push("Space", { row }),
    })),
  ]
  const hits = q.data?.results ?? []
  const archived = hits.findIndex((hit) => hit.archived)
  const results: Result[] = [
    // A filter narrows to content.
    ...(thread || kind || space ? [] : matchPlaces(places, text)).map(
      ({ id, name, ...place }) => ({ ...place, key: id, title: name })
    ),
    ...hits.map((hit, index) => ({
      key: index + (hit.messageId ?? hit.path ?? hit.recordId ?? ""),
      title: hit.title,
      icon: hitIcon(hit),
      detail: [
        !place &&
          (hit.skill
            ? (hit.skill.libraryName ?? "Library")
            : spaceRows.find((row) => row.spaceId === hit.spaceId)?.title),
        hit.author,
        hit.excerpt && preview(hit.excerpt),
      ]
        .filter(Boolean)
        .join(" · "),
      heading: index === archived ? "Archived" : undefined,
      open: () => openHit(hit),
    })),
  ]
  return (
    <>
      <View style={[s.bar, { gap: 6, paddingHorizontal: 4 }]}>
        <Action
          compact
          icon={BackIcon}
          label="Back"
          onPress={() => nav.goBack()}
        />
        <TextField
          ref={field}
          selectionColor={c.focus}
          maxFontSizeMultiplier={2}
          placeholder={label}
          accessibilityLabel={label}
          autoFocus
          autoCorrect={false}
          returnKeyType="search"
          value={query}
          onChangeText={set}
          placeholderTextColor={c.muted}
          style={[
            s.fill,
            s.field,
            {
              borderWidth: 0,
              paddingHorizontal: 0,
              backgroundColor: "transparent",
              color: c.ink,
            },
          ]}
        />
        {!!query && (
          <Action
            compact
            label="Clear"
            icon={X}
            onPress={() => {
              set("")
              field.current?.focus()
            }}
          />
        )}
      </View>
      {thread ? (
        <Filters>
          <Action label="Search everywhere" onPress={() => scope(undefined)} />
        </Filters>
      ) : (
        <Filters>
          <Filter
            title={kinds.find(([key]) => key === kind)![1]}
            on={!!kind}
            onPress={() => pick("kind")}
          />
          <SpaceFilter space={place} onPress={() => pick("space")} />
        </Filters>
      )}
      {(!!text || !thread) && (
        <FlatList
          renderScrollComponent={renderPageScroll}
          data={text ? results : recentRows}
          keyExtractor={(row) => row.key}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={listStyle}
          ListEmptyComponent={
            !text ? undefined : q.waiting || q.data?.indexing ? (
              <Busy />
            ) : q.isError ? (
              <Failure retry={() => void q.refetch()} />
            ) : (
              <Empty title="Nothing found" icon={SearchIcon} />
            )
          }
          ListFooterComponent={
            text && results.length && (q.waiting || q.data?.indexing) ? (
              <Busy />
            ) : undefined
          }
          renderItem={({ item: { heading, open, ...row } }) => (
            <>
              {heading && <SectionTitle title={heading} />}
              <RowLink
                {...row}
                highlight={text ? marked : undefined}
                onPress={open}
              />
            </>
          )}
        />
      )}
      {picking === "kind" && (
        <Sheet title="Show" close={() => pick(undefined)}>
          {kinds.map(([key, label]) => (
            <Option
              key={label}
              label={label}
              on={key === kind}
              onPress={() => {
                pick(undefined)
                only(key)
              }}
            />
          ))}
        </Sheet>
      )}
      {picking === "space" && (
        <SpaceFilterSheet
          title="Search In"
          space={space}
          pick={within}
          close={() => pick(undefined)}
        />
      )}
    </>
  )
}
