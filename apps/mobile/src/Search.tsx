import { useMemo, useRef, useState, type ComponentRef } from "react"
import { FlatList, TextInput, View } from "react-native"
import { useQueryClient } from "@tanstack/react-query"
import type { HomeFeed } from "../../../packages/types/src/activity"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import Database from "lucide-react-native/icons/database"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import SearchIcon from "lucide-react-native/icons/search"
import X from "lucide-react-native/icons/x"
import type { ThreadListItem } from "../../../packages/types/src/threads"
import { documentPath, preview, type Row } from "./model"
import type { Screen } from "./navigation"
import { useSearch, type Hit } from "./search"
import { homeFeed, spaceFeed, threadList, useSpaces } from "./session"
import { Busy, Failure, listStyle } from "./states"
import { target, ThreadLink } from "./Threads"
import {
  Action,
  docIcon,
  Empty,
  IconDivider,
  RowLink,
  SectionTitle,
  SpaceIcon,
  layout as s,
  useColors,
} from "./ui"
import { docRow, openDoc } from "./work"

type Result = { space: Row; hit?: undefined } | { hit: Hit; space?: undefined }

/** Where a hit that isn't a message opens. */
function hitPath(hit: Hit) {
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
  const { thread, threads, space } = route.params,
    c = useColors()
  const q = useSearch(query, route.params)
  const cache = useQueryClient()
  const spaceRows = useSpaces().rows
  const recentThreads = cache
    .getQueryData<{ threads: ThreadListItem[] }>([threadList])
    ?.threads.filter(
      (t) =>
        !space || (t.location.kind === "space" && t.location.spaceId === space)
    )
    .slice(0, 4)
  const recent = useMemo(() => {
    const home = cache.getQueryData<HomeFeed>([
      space ? spaceFeed(space) : homeFeed,
    ])
    const found = new Map<string, Row>()
    for (const run of home?.runs ?? []) {
      const place = spaceRows.find((row) => row.spaceId === run.spaceId)
      if (!place) continue
      for (const doc of run.docs) {
        const row = docRow(run.spaceId, doc, place.title)
        if (!found.has(row.path)) found.set(row.path, row)
      }
    }
    return [...found.values()].slice(0, 6)
  }, [cache, space, spaceRows])
  const text = query.trim()
  const marked = [query, ...(q.data?.corrected ?? [])].join(" ")
  const results = useMemo<Result[]>(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean)
    return [
      // Spaces are already here, so they match as someone types.
      ...(thread || threads || space || !words.length
        ? []
        : spaceRows
            .filter((row) => {
              const name = row.title.toLowerCase()
              return words.every((word) => name.includes(word))
            })
            .slice(0, 5)
            .map((row) => ({ space: row }))),
      ...(q.waiting ? [] : (q.data?.results ?? [])).map((hit) => ({ hit })),
    ]
  }, [text, spaceRows, q.data, q.waiting, thread, threads, space])
  const label = thread
    ? "Search This Thread"
    : threads
      ? "Search Threads"
      : space
        ? "Search This Space"
        : "Search"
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
  return (
    <>
      <View
        style={[s.bar, { gap: 6, paddingHorizontal: 4, borderColor: c.line }]}
      >
        <Action
          compact
          icon={ChevronLeft}
          label="Back"
          onPress={() => nav.goBack()}
        />
        <TextInput
          ref={field}
          selectionColor={c.focus}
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
      {!text ? (
        !thread && (
          <FlatList
            data={threads ? [] : recent}
            keyExtractor={(row) => row.path}
            ItemSeparatorComponent={IconDivider}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={listStyle}
            ListHeaderComponent={
              <>
                {!!recentThreads?.length && (
                  <>
                    <SectionTitle title="Recent Threads" />
                    {recentThreads.map((t) => (
                      <ThreadLink
                        key={t.id}
                        thread={t}
                        waiting={false}
                        open={(t) => nav.push("Conversation", target(t))}
                      />
                    ))}
                  </>
                )}
                {!threads && !!recent.length && (
                  <SectionTitle title="Recent Docs" />
                )}
              </>
            }
            renderItem={({ item }) => (
              <RowLink
                title={item.title}
                detail={space ? undefined : item.detail}
                icon={docIcon(item.format, item.pathInSpace)}
                at={item.at}
                onPress={() => openDoc(nav, item)}
              />
            )}
          />
        )
      ) : (
        <FlatList
          data={results}
          keyExtractor={(item, index) =>
            item.space ? item.space.path : index + (item.hit.messageId ?? "")
          }
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={listStyle}
          ListEmptyComponent={
            q.waiting ? (
              <Busy />
            ) : q.isError ? (
              <Failure retry={() => void q.refetch()} />
            ) : (
              <Empty
                title={q.data?.indexing ? "Still indexing" : "Nothing found"}
                icon={SearchIcon}
              />
            )
          }
          ListFooterComponent={
            results.length && q.waiting ? (
              <Busy />
            ) : q.data?.indexing ? (
              <Action label="Search Again" onPress={() => void q.refetch()} />
            ) : undefined
          }
          renderItem={({ item: { space, hit } }) => {
            if (space)
              return (
                <RowLink
                  title={space.title}
                  highlight={marked}
                  detail="Space"
                  leading={<SpaceIcon row={space} />}
                  onPress={() => nav.push("Space", { row: space })}
                />
              )
            const place = spaceRows.find((row) => row.spaceId === hit.spaceId)
            return (
              <RowLink
                title={hit.title}
                highlight={marked}
                detail={[
                  place?.title,
                  hit.author,
                  hit.excerpt && preview(hit.excerpt),
                ]
                  .filter(Boolean)
                  .join(" · ")}
                icon={
                  hit.type === "thread"
                    ? MessagesSquare
                    : hit.type === "record"
                      ? Database
                      : docIcon(hit.format?.id, hit.path)
                }
                onPress={() => openHit(hit)}
              />
            )
          }}
        />
      )}
    </>
  )
}
