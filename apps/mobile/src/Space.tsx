import { useMemo, useState, type ReactNode } from "react"
import {
  FlatList,
  Platform,
  Text,
  View,
  type FlatListProps,
} from "react-native"
import { PageScroll, renderPageScroll } from "./PageScroll"
import { useIsFocused } from "@react-navigation/native"
import Compose from "lucide-react-native/icons/square-pen"
import AlertTriangle from "lucide-react-native/icons/triangle-alert"
import Database from "lucide-react-native/icons/database"
import FileText from "lucide-react-native/icons/file-text"
import Folder from "lucide-react-native/icons/folder"
import FolderOpen from "lucide-react-native/icons/folder-open"
import Plus from "lucide-react-native/icons/plus"
import SearchIcon from "lucide-react-native/icons/search"
import SearchX from "lucide-react-native/icons/search-x"
import type { HomeFeed } from "../../../packages/types/src/activity"
import type {
  DocumentListItem,
  DocumentSummary,
  ResolvedStartHerePin,
} from "../../../packages/types/src/documents"
import type {
  DocListEntry,
  SpaceFile as SpaceSettings,
} from "../../../packages/types/src/index"
import {
  documentListItemArchived,
  findTreeNode,
  getDocOrder,
  getDocSort,
  spaceDocumentTrees,
} from "../../web/src/lib/space-document-tree"
import {
  currentDocuments,
  editorOf,
  folderFacts,
  folderLabel,
  newestDocuments,
  shelfCards,
  sortFiles,
  spaceFiles,
  topFolder,
  type SpaceFile,
} from "../../web/src/lib/space-files"
import { nodeTime, type TreeNode } from "../../web/src/lib/tree"
import { ArchivingLine } from "./Archiving"
import { CreateSheet } from "./Create"
import { DocSheet, useDocMenu } from "./DocSheet"
import { Between, Edges, useEdges } from "./edges"
import { RequestCard } from "./Inbox"
import type { Row } from "./model"
import { useClearance } from "./Notice"
import { toSpace, type Nav, type Screen, type SpaceTab } from "./navigation"
import {
  spaceFeed,
  useFresh,
  usePending,
  usePull,
  useRead,
  useSpaces,
} from "./session"
import { SpaceSheet } from "./SpaceSheet"
import { Busy, Failure, listStyle, Refresh } from "./states"
import { SwipeTabs } from "./SwipeTabs"
import { Threads } from "./Threads"
import {
  Bar,
  CreateButton,
  docIcon,
  Empty,
  Find,
  IconDivider,
  layout as s,
  PressTile,
  radius,
  SectionTitle,
  SpaceIcon,
  useColors,
} from "./ui"
import {
  DocCard,
  docRow,
  folderRow,
  Latest,
  Onward,
  openDoc,
  PinChip,
  Shelf,
  Tracker,
  WorkRow,
} from "./work"

/** Cards at the top of Latest. */
const cards = 4
/** Docs under them before More. */
const rowsUnder = 6
/** Docs a search lists. */
const foundRows = 50
/** A folder this short is quicker to read than to search. */
const findFrom = 8
/** What Android's button to make something takes of the bottom of a page. */
const corner = 72

type Pin = ResolvedStartHerePin & { picture?: string }
type Collections = {
  collections: { id: string; name: string; count?: number }[]
}

const noDocs: DocListEntry[] = []

/** What a Space's own pages are made from, read once for all of them. */
function useContents(space: string, root: boolean) {
  const at = "spaces/" + encodeURIComponent(space)
  const documents = useRead<{ documents: DocumentListItem[] }>(
    at + "/documents"
  )
  const feed = useRead<HomeFeed>(spaceFeed(space))
  const focused = useIsFocused()
  useFresh(at + "/documents", focused)
  useFresh(spaceFeed(space), focused)
  const current = useMemo(
    () => currentDocuments(documents.data?.documents),
    [documents.data]
  )
  const facts = useMemo(() => folderFacts(current), [current])
  const details = useRead<{ pins?: Pin[] }>(at, root)
  const records = useRead<Collections>(at + "/records", root)
  useFresh(at, focused && root)
  useFresh(at + "/records", focused && root)
  return { documents, feed, current, facts, details, records }
}
type Contents = ReturnType<typeof useContents>
type Place = {
  row: Row
  nav: Pick<Nav, "push">
  contents: Contents
  menu: (row: Row) => void
}

function LatestTab({ row, nav, contents, menu }: Place) {
  const c = useColors()
  const { documents, feed, current, details } = contents
  const pending = usePending()
  const pull = usePull(documents, feed, details, pending)
  const space = row.spaceId!
  const tint = c.recognition(space, row.color)
  const waiting = pending.rows.filter((item) => item.spaceId === space)
  const pins = details.data?.pins ?? []
  const runs = feed.data?.runs ?? []
  const under = useMemo(() => feed.data?.runs.slice(cards) ?? [], [feed.data])
  const shelf = useMemo(
    () => shelfCards(feed.data?.runs ?? [], current, feed.data, cards),
    [feed.data, current]
  )
  const open = (doc: Row) => openDoc(nav, doc)
  if ((!documents.data && documents.isError) || (!feed.data && feed.isError))
    return (
      <Between>
        <Failure
          retry={() => {
            void documents.refetch()
            void feed.refetch()
          }}
        />
      </Between>
    )
  if (!documents.data || !feed.data)
    return (
      <Between>
        <Busy round />
      </Between>
    )
  return (
    <PageScroll
      showsVerticalScrollIndicator={false}
      contentContainerStyle={listStyle}
      refreshControl={<Refresh {...pull} />}
    >
      {!!waiting.length && (
        <>
          <SectionTitle title="Inbox" />
          <RequestCard rows={waiting} nav={nav} />
        </>
      )}
      {!!pins.length && (
        <>
          <SectionTitle title="Pinned" />
          <Shelf>
            {pins.map((pin) => (
              <PinChip
                key={pin.path}
                pin={{
                  ...pin,
                  row: docRow(
                    space,
                    {
                      path: pin.path,
                      title: pin.title ?? pin.path,
                      formatId: pin.format?.id ?? "",
                    },
                    row.title
                  ),
                }}
                tint={tint}
                open={open}
                menu={menu}
              />
            ))}
          </Shelf>
        </>
      )}
      {shelf.length ? (
        <>
          {/* Alone, the tab already says it. */}
          {waiting.length || pins.length ? (
            <SectionTitle title="Latest" />
          ) : (
            <View style={{ height: 16 }} />
          )}
          <Shelf>
            {shelf.map((card) => (
              <DocCard
                key={card.doc.path}
                space={space}
                card={card}
                tint={tint}
                open={open}
                menu={menu}
              />
            ))}
          </Shelf>
          {!!under.length && (
            <View style={{ marginTop: 14 }}>
              <Latest
                folders
                runs={under}
                limit={rowsUnder}
                space={row}
                nav={nav}
                menu={menu}
              />
            </View>
          )}
          {!!runs.length && (
            <View style={[s.inset, { marginVertical: 14 }]}>
              <Onward
                label="All Activity"
                onPress={() => nav.push("Activity", { space })}
              />
            </View>
          )}
          <ArchivingLine
            nav={nav}
            items={current
              .filter((document) => document.lifetime === "temporary")
              .map((document) => ({ spaceId: space, document }))}
          />
        </>
      ) : (
        <Empty
          icon={FileText}
          title="Nothing here yet"
          body="What you and your agents make shows up here."
        />
      )}
    </PageScroll>
  )
}

/** Folders and Docs, one a row, with who last changed each and when. */
function FileList<T>(
  props: Pick<
    FlatListProps<T>,
    | "data"
    | "renderItem"
    | "keyExtractor"
    | "ListHeaderComponent"
    | "ListFooterComponent"
  > & { pull: ReturnType<typeof usePull>; empty: ReactNode }
) {
  const { pull, empty, ...list } = props
  return (
    <FlatList
      renderScrollComponent={renderPageScroll}
      {...list}
      refreshControl={<Refresh {...pull} />}
      contentContainerStyle={listStyle}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      ItemSeparatorComponent={IconDivider}
      ListEmptyComponent={<>{empty}</>}
    />
  )
}

function DocLine({
  document,
  where,
  contents,
  row,
  nav,
  menu,
}: Place & { document: DocumentSummary; where?: boolean }) {
  const doc = docRow(
    row.spaceId!,
    {
      path: document.path,
      title: document.title,
      formatId: document.format.id,
      at: document.updatedAt,
    },
    row.title
  )
  const slash = document.path.lastIndexOf("/")
  return (
    <WorkRow
      icon={docIcon(doc.format, doc.pathInSpace)}
      title={doc.title}
      detail={
        where && slash > 0
          ? document.path
              .slice(0, slash)
              .split("/")
              .map(folderLabel)
              .join(" / ")
          : undefined
      }
      by={editorOf(contents.feed.data?.editors, document.path)}
      at={doc.at}
      onPress={() => openDoc(nav, doc)}
      onLongPress={() => menu(doc)}
    />
  )
}

function RecordChips({
  collections,
  row,
  nav,
}: {
  collections: Collections["collections"]
  row: Row
  nav: Pick<Nav, "push">
}) {
  const c = useColors()
  if (!collections.length) return null
  return (
    <>
      <SectionTitle title="Records" />
      <View
        style={[
          s.inset,
          { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 4 },
        ]}
      >
        {collections.map((item) => (
          <PressTile
            key={item.id}
            onPress={() =>
              nav.push("Web", {
                path: row.path + "/records/" + encodeURIComponent(item.id),
                title: item.name,
              })
            }
            style={[
              s.row,
              {
                gap: 8,
                minHeight: 44,
                paddingHorizontal: 13,
                borderRadius: radius.control,
                borderWidth: 1,
                borderColor: c.panelEdge,
                backgroundColor: c.panel,
              },
            ]}
          >
            <Database size={16} color={c.muted} strokeWidth={1.8} />
            <Text
              numberOfLines={1}
              style={[s.detail, { color: c.ink, flexShrink: 1 }]}
            >
              {item.name}
            </Text>
            {item.count !== undefined && (
              <Text style={[s.small, { color: c.muted }]}>{item.count}</Text>
            )}
          </PressTile>
        ))}
      </View>
    </>
  )
}

/**
 * Files whose names clash, which the Docs a Space counts leave out. The web
 * app shows them in its sidebar; here this list is the only place they appear.
 */
const clashes = (
  items: DocumentListItem[] | undefined,
  known: Contents["facts"]
): SpaceFile[] => {
  const found = new Map<string, SpaceFile>()
  for (const item of items ?? []) {
    if (item.kind !== "conflict" || documentListItemArchived(item)) continue
    const folder = topFolder(item.pathKey)
    if (folder && known.has(folder)) continue
    const path = folder ?? item.pathKey
    found.set(path, {
      path,
      name: folderLabel(path),
      count: folder ? (found.get(path)?.count ?? 0) + 1 : undefined,
      actors: [],
      at: 0,
    })
  }
  return [...found.values()]
}

const matching = (documents: DocumentSummary[], query: string) => {
  const wanted = query.trim().toLowerCase()
  return newestDocuments(
    documents.filter((document) =>
      document.title.toLowerCase().includes(wanted)
    )
  ).slice(0, foundRows)
}

function FilesTab(place: Place) {
  const { row, nav, contents, menu } = place
  const c = useColors()
  const { documents, feed, current, facts, records } = contents
  const pull = usePull(documents, feed, records)
  const [query, set] = useState("")
  const files = useMemo(
    () => [
      ...sortFiles(spaceFiles(current, facts, feed.data), "name"),
      ...clashes(documents.data?.documents, facts),
    ],
    [current, facts, feed.data, documents.data]
  )
  if (!documents.data)
    return (
      <Between>
        {documents.isError ? (
          <Failure retry={() => void documents.refetch()} />
        ) : (
          <Busy />
        )}
      </Between>
    )
  const holders = new Set(current.map(({ path }) => path))
  const find = !!current.length && (
    <Find label={`Find in ${row.title}`} value={query} onChange={set} />
  )
  if (query.trim())
    return (
      <FileList
        pull={pull}
        data={matching(current, query)}
        keyExtractor={(document) => document.path}
        ListHeaderComponent={<>{find}</>}
        renderItem={({ item }) => <DocLine {...place} document={item} where />}
        empty={<Empty icon={SearchX} title="Nothing found" />}
      />
    )
  return (
    <FileList
      pull={pull}
      data={files}
      keyExtractor={(file) =>
        (file.document ? "d:" : file.count === undefined ? "c:" : "f:") +
        file.path
      }
      ListHeaderComponent={<>{find}</>}
      ListFooterComponent={
        <RecordChips
          collections={records.data?.collections ?? []}
          row={row}
          nav={nav}
        />
      }
      renderItem={({ item }) =>
        item.document ? (
          <DocLine {...place} document={item.document} menu={menu} />
        ) : item.count === undefined ? (
          <WorkRow
            icon={AlertTriangle}
            title={item.name}
            onPress={() =>
              openDoc(
                nav,
                docRow(
                  row.spaceId!,
                  { path: item.path, title: item.name, formatId: "" },
                  row.title
                )
              )
            }
          />
        ) : (
          <WorkRow
            icon={Folder}
            tone={c.folder}
            title={item.name}
            count={item.count}
            by={item.actors[0]}
            at={item.at}
            onPress={() => nav.push("Space", { row, folder: item.path + "/" })}
            onLongPress={() =>
              menu(folderRow(row, item.path, item.name, holders.has(item.path)))
            }
          />
        )
      }
      empty={<Empty icon={Folder} title="No files yet" />}
    />
  )
}

function FolderPage(
  place: Place & { folder: string; nodes: TreeNode[]; title: string }
) {
  const { row, nav, contents, folder, nodes, title } = place
  const c = useColors()
  const { documents, feed, current, facts } = contents
  const pull = usePull(documents, feed)
  const [query, set] = useState("")
  const editors = feed.data?.editors
  const recent = feed.data?.places?.find((item) => item.id + "/" === folder)
  if (!documents.data)
    return (
      <Between>
        {documents.isError ? (
          <Failure retry={() => void documents.refetch()} />
        ) : (
          <Busy />
        )}
      </Between>
    )
  const head = (
    <>
      {recent && !query && (
        <View
          style={[
            s.row,
            s.inset,
            {
              justifyContent: "space-between",
              paddingTop: 16,
              paddingBottom: 8,
            },
          ]}
        >
          <Tracker days={recent.days} />
          <Text style={[s.small, { color: c.muted }]}>Last 14 Days</Text>
        </View>
      )}
      {(nodes.length >= findFrom || !!query) && (
        <Find label={`Find in ${title}`} value={query} onChange={set} />
      )}
    </>
  )
  if (query.trim())
    return (
      <FileList
        pull={pull}
        data={matching(
          current.filter((document) => document.path.startsWith(folder)),
          query
        )}
        keyExtractor={(document) => document.path}
        ListHeaderComponent={head}
        renderItem={({ item }) => <DocLine {...place} document={item} where />}
        empty={<Empty icon={SearchX} title="Nothing found" />}
      />
    )
  return (
    <FileList
      pull={pull}
      data={nodes}
      keyExtractor={(node) => (node.isFolder ? "f:" : "d:") + node.path}
      ListHeaderComponent={head}
      renderItem={({ item }) => {
        if (item.isFolder) {
          const inside = facts.get(item.path)
          return (
            <WorkRow
              icon={Folder}
              tone={c.folder}
              title={item.label}
              count={inside?.count ?? 0}
              by={inside && editorOf(editors, inside.newest.path)}
              at={
                inside &&
                (Date.parse(inside.newest.updatedAt ?? "") || undefined)
              }
              onPress={() =>
                nav.push("Space", { row, folder: item.path + "/" })
              }
              onLongPress={() =>
                place.menu(folderRow(row, item.path, item.label, !!item.format))
              }
            />
          )
        }
        const doc = docRow(
          row.spaceId!,
          {
            path: item.path,
            title: item.label,
            formatId: item.format?.id ?? "",
          },
          row.title
        )
        return (
          <WorkRow
            icon={
              item.kind === "conflict"
                ? AlertTriangle
                : docIcon(doc.format, doc.pathInSpace)
            }
            title={doc.title}
            by={editorOf(editors, item.path)}
            at={nodeTime(item) || undefined}
            onPress={() => openDoc(nav, doc)}
            onLongPress={() => place.menu(doc)}
          />
        )
      }}
      empty={<Empty icon={FolderOpen} title="Nothing here yet" />}
    />
  )
}

/** A Space, or one of its folders. */
export function Space({ route, navigation: nav }: Screen<"Space">) {
  const [sheet, show] = useState<"create" | "space" | "folder">()
  const hide = () => show(undefined)
  // A sheet can outlast the screen it was opened from.
  const leave = () => {
    if (nav.isFocused() && nav.canGoBack()) nav.goBack()
  }
  const [tab, setTab] = useState<SpaceTab>(route.params.tab ?? "latest")
  const space = route.params.row.spaceId!
  const spaces = useSpaces()
  const row = spaces.rows.find((r) => r.spaceId === space) ?? route.params.row
  const folder = route.params.folder ?? ""
  const contents = useContents(space, !folder)
  const doc = useDocMenu()
  const place: Place = { row, nav, contents, menu: doc.menu }
  // The order and names the web app's sidebar gives what's in a folder.
  const settings = (spaces.data?.spaces as SpaceSettings[] | undefined)?.find(
    (item) => item.id === space
  )
  const documents = contents.documents.data?.documents
  const { nodes, title, holder } = useMemo(() => {
    if (!folder) return { nodes: [], title: "", holder: false }
    const path = folder.slice(0, -1)
    const { active } = spaceDocumentTrees({
      documents: documents ?? [],
      docs: noDocs,
      sort: settings ? getDocSort(settings) : "custom",
      order: settings && getDocOrder(settings),
      live: true,
    })
    const node = findTreeNode(active, path)
    return {
      // A Doc can share its name with a folder. It leads what's inside.
      nodes: node?.format
        ? [{ ...node, isFolder: false }, ...node.children]
        : (node?.children ?? []),
      title: node?.label ?? folderLabel(path),
      holder: !!node?.format,
    }
  }, [documents, folder, settings])
  const composing = !folder && tab === "threads"
  const create = () => (composing ? nav.push("New", { space }) : show("create"))
  // Android's button to make something stands over the corner of the page.
  const android = Platform.OS === "android"
  const edges = useEdges()
  useClearance(android ? corner : 0)
  const icon = useMemo(
    () => (folder ? undefined : <SpaceIcon row={row} size={26} />),
    [folder, row]
  )
  const parent = folder.split("/").slice(0, -2)
  return (
    <>
      <Bar
        lead={icon}
        title={folder ? title : row.title}
        acts={[
          android &&
            !folder &&
            tab !== "files" && {
              label: "Search This Space",
              icon: SearchIcon,
              onPress: () => nav.push("Search", { space, threads: composing }),
            },
          !android &&
            (composing
              ? {
                  label: "New Thread",
                  icon: Compose,
                  symbol: "square.and.pencil",
                  onPress: create,
                }
              : {
                  label: "Create",
                  icon: Plus,
                  symbol: "plus",
                  onPress: create,
                }),
        ]}
        menu={() => show(folder ? "folder" : "space")}
      />
      <Edges
        value={android ? { ...edges, bottom: edges.bottom + corner } : edges}
      >
        {folder ? (
          <FolderPage {...place} folder={folder} nodes={nodes} title={title} />
        ) : (
          <SwipeTabs
            label={row.title}
            value={tab}
            onChange={setTab}
            tabs={[
              {
                value: "latest",
                label: "Latest",
                content: <LatestTab {...place} />,
              },
              {
                value: "files",
                label: "Files",
                content: <FilesTab {...place} />,
              },
              {
                value: "threads",
                label: "Threads",
                content: <Threads nav={nav} space={space} />,
              },
            ]}
          />
        )}
      </Edges>
      {android && <CreateButton thread={composing} onPress={create} />}
      {doc.sheet}
      {sheet === "space" && (
        <SpaceSheet row={row} nav={nav} close={hide} gone={leave} />
      )}
      {sheet === "folder" && (
        <DocSheet
          row={folderRow(row, folder.slice(0, -1), title, holder)}
          searchSpace={() => nav.push("Search", { space })}
          parent={{
            name: [row.title, ...parent.map(folderLabel)].join(" / "),
            open: () =>
              toSpace(nav, row, parent.length ? parent.join("/") + "/" : ""),
          }}
          close={hide}
          gone={leave}
          moved={({ spaceId, path }) =>
            nav.setParams({
              row: spaces.rows.find((r) => r.spaceId === spaceId) ?? row,
              folder: path + "/",
            })
          }
        />
      )}
      {sheet === "create" && (
        <CreateSheet
          nav={nav}
          space={row}
          folder={folder.slice(0, -1)}
          title={folder ? title : row.title}
          close={hide}
        />
      )}
    </>
  )
}
