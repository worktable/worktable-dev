import { Fragment, useMemo, useRef, useState } from "react"
import { FlatList, SectionList, Text, TextInput, View } from "react-native"
import { Alert } from "./alert"
import { useIsFocused } from "@react-navigation/native"
import { useQueryClient } from "@tanstack/react-query"
import { setStringAsync } from "expo-clipboard"
import Check from "lucide-react-native/icons/check"
import Database from "lucide-react-native/icons/database"
import FileText from "lucide-react-native/icons/file-text"
import Folder from "lucide-react-native/icons/folder"
import FolderInput from "lucide-react-native/icons/folder-input"
import LinkIcon from "lucide-react-native/icons/link"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Pin from "lucide-react-native/icons/pin"
import PinOff from "lucide-react-native/icons/pin-off"
import Plus from "lucide-react-native/icons/plus"
import SearchIcon from "lucide-react-native/icons/search"
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal"
import SquarePen from "lucide-react-native/icons/square-pen"
import type { DocumentListItem } from "../../../packages/types/src/documents"
import type { DocListEntry } from "../../../packages/types/src/index"
import type { SpaceFile } from "../../../packages/types/src/index"
import {
  findTreeNode,
  getDocOrder,
  getDocSort,
  spaceDocumentTrees,
} from "../../web/src/lib/space-document-tree"
import {
  humanizeSegment,
  nodeTime,
  type TreeNode,
} from "../../web/src/lib/tree"
import { useArrangement } from "./arrange"
import { request, RequestError } from "./device"
import { useDocMenu } from "./DocRow"
import { arranged, documentPath, type Row } from "./model"
import type { Nav, Screen } from "./navigation"
import {
  refresh,
  useFresh,
  usePull,
  useRead,
  useSession,
  useSpaces,
  useThreads,
} from "./session"
import { Busy, Failure, listStyle } from "./states"
import { useScrollTop } from "./tabs"
import { NameSheet } from "./ThreadActions"
import {
  Action,
  Choice,
  docIcon,
  Empty,
  RowLink,
  SectionTitle,
  Sheet,
  SheetField,
  SpaceIcon,
  Top,
  layout as s,
  useColors,
} from "./ui"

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
  const c = useColors()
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
  const mark = (on: boolean) => (
    <View style={{ width: 24 }}>
      {on && <Check size={20} color={c.focus} />}
    </View>
  )
  if (view === "move" && arrangement)
    return (
      <Sheet title="Move to Group" close={close}>
        {[...arrangement.groups]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((item) => (
            <RowLink
              key={item.id}
              title={item.name}
              leading={mark(item.id === current)}
              trailing={false}
              onPress={() => {
                close()
                move(id, item.id)
              }}
            />
          ))}
        <RowLink
          title="No Group"
          leading={mark(
            !arrangement.groups.some((item) => item.id === current)
          )}
          trailing={false}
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

export function Spaces({ nav }: { nav: Nav }) {
  const q = useSpaces()
  const pull = usePull(q)
  const { arrangement } = useArrangement()
  const [picked, pick] = useState<Row>()
  const list = useRef<SectionList<Row>>(null)
  useScrollTop("Spaces", list)
  const sections = useMemo(
    () => arranged(q.rows, arrangement),
    [q.rows, arrangement]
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
        ListEmptyComponent={
          q.isPending ? <Busy /> : <Empty title="No Spaces yet" icon={Folder} />
        }
        renderSectionHeader={({ section }) =>
          section.title ? (
            <SectionTitle title={section.title} />
          ) : (
            <View style={{ height: 8 }} />
          )
        }
        renderItem={({ item }) => (
          <RowLink
            title={item.title}
            leading={<SpaceIcon row={item} />}
            onPress={() => nav.push("Space", { row: item })}
            onLongPress={() => pick(item)}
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
  const c = useColors()
  const { rows } = useSpaces()
  const { arrangement } = useArrangement()
  return arranged(
    editable ? rows.filter((row) => !row.readOnly) : rows,
    arrangement
  ).map(({ title, data }) => (
    <Fragment key={title}>
      {!!title && <SectionTitle title={title} />}
      {data.map((row) => (
        <RowLink
          key={row.path}
          leading={<SpaceIcon row={row} />}
          title={row.title}
          trailing={
            row.spaceId === chosen && <Check size={18} color={c.focus} />
          }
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

function NewDoc({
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
      refresh(
        cache,
        "spaces/" + encodeURIComponent(space) + "/documents",
        "home"
      )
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
            style={[s.caption, { color: c.warning }]}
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

const noDocs: DocListEntry[] = []

type Collections = {
  collections: {
    id: string
    name: string
    description?: string
    count?: number
  }[]
}

function Count({ n }: { n: number }) {
  const c = useColors()
  return <Text style={[s.caption, { color: c.muted }]}>{n}</Text>
}

export function Space({ route, navigation: nav }: Screen<"Space">) {
  const [menu, show] = useState<"create" | "doc" | "space" | undefined>(
    route.params.create ? "doc" : undefined
  )
  const space = route.params.row.spaceId!,
    spaces = useSpaces(),
    row = spaces.rows.find((r) => r.spaceId === space) ?? route.params.row,
    root = "spaces/" + encodeURIComponent(space),
    q = useRead<{ documents: DocumentListItem[] }>(root + "/documents")
  const folder = route.params.folder ?? ""
  const records = useRead<Collections>(root + "/records", !folder)
  const focused = useIsFocused()
  useFresh(root + "/documents", focused)
  useFresh(root + "/records", focused && !folder)
  const pull = usePull(q, records)
  const collections = folder ? [] : (records.data?.collections ?? [])
  const threads = useThreads().data?.threads.filter(
    (t) => t.location.kind === "space" && t.location.spaceId === space
  )
  const { menu: menuFor, sheet } = useDocMenu()
  // The order, names and grouping the web app's sidebar gives them.
  const settings = (spaces.data?.spaces as SpaceFile[] | undefined)?.find(
    (item) => item.id === space
  )
  const { nodes, title } = useMemo(() => {
    const { active } = spaceDocumentTrees({
      documents: q.data?.documents ?? [],
      docs: noDocs,
      sort: settings ? getDocSort(settings) : "custom",
      order: settings && getDocOrder(settings),
      live: true,
    })
    const node = folder ? findTreeNode(active, folder.slice(0, -1)) : undefined
    return {
      // A Doc can share its name with a folder. It leads what's inside.
      nodes: node?.format
        ? [{ ...node, isFolder: false }, ...node.children]
        : (node?.children ?? (folder ? [] : active)),
      title:
        node?.label ?? humanizeSegment(folder.slice(0, -1).split("/").at(-1)!),
    }
  }, [q.data, folder, settings])
  const docRow = (node: TreeNode): Row => ({
    kind: "doc",
    title: node.label,
    detail: row.title,
    spaceId: space,
    pathInSpace: node.path,
    format: node.format?.id,
    path: documentPath(space, node.path),
    at: nodeTime(node) || undefined,
  })
  return (
    <>
      <Top
        leading={<SpaceIcon row={row} />}
        title={folder ? title : row.title}
        sub={folder ? row.title : undefined}
        onPress={() => show("space")}
        back={() => nav.goBack()}
        right={
          <>
            <Action
              compact
              icon={SearchIcon}
              label="Search This Space"
              onPress={() => nav.push("Search", { space })}
            />
            <Action
              compact
              icon={Plus}
              label="Create"
              onPress={() => show("create")}
            />
          </>
        }
      />
      <FlatList
        data={nodes}
        {...pull}
        contentContainerStyle={listStyle}
        keyExtractor={(node) => (node.isFolder ? "folder:" : "") + node.path}
        ListHeaderComponent={
          <>
            {!folder && (
              <>
                <RowLink
                  icon={MessagesSquare}
                  title="Threads"
                  trailing={
                    threads?.length ? <Count n={threads.length} /> : undefined
                  }
                  onPress={() => nav.push("SpaceThreads", { row })}
                />
                {!!collections.length && (
                  <RowLink
                    icon={Database}
                    title="Records"
                    trailing={<Count n={collections.length} />}
                    onPress={() => nav.push("Records", { row })}
                  />
                )}
                {!!nodes.length && <SectionTitle title="Docs" />}
              </>
            )}
          </>
        }
        ListEmptyComponent={
          q.isPending ? (
            <Busy />
          ) : q.isError && !q.data ? (
            <Failure retry={() => void q.refetch()} />
          ) : (
            <Empty title="No Docs yet" icon={FileText} />
          )
        }
        renderItem={({ item }) => {
          if (item.isFolder)
            return (
              <RowLink
                icon={Folder}
                title={item.label}
                onPress={() =>
                  nav.push("Space", { row, folder: item.path + "/" })
                }
              />
            )
          const doc = docRow(item)
          return (
            <RowLink
              icon={docIcon(doc.format, doc.pathInSpace)}
              title={doc.title}
              at={doc.at}
              onPress={() =>
                nav.push("Web", { path: doc.path, title: doc.title })
              }
              onLongPress={() => menuFor(doc)}
            />
          )
        }}
      />
      {sheet}
      {menu === "space" && (
        <SpaceSheet
          row={row}
          close={() => show(undefined)}
          details={() => nav.push("Web", { path: row.path, title: row.title })}
        />
      )}
      {menu === "create" && (
        <Sheet title={row.title} close={() => show(undefined)}>
          {!row.readOnly && (
            <Choice
              icon={FileText}
              label="New Doc"
              onPress={() => show("doc")}
            />
          )}
          <Choice
            icon={SquarePen}
            label="New Thread"
            onPress={() => {
              show(undefined)
              nav.push("New", { space })
            }}
          />
        </Sheet>
      )}
      {menu === "doc" && (
        <NewDoc
          space={space}
          folder={folder}
          close={() => show(undefined)}
          opened={(path, title) => {
            show(undefined)
            nav.push("Web", { path, title })
          }}
        />
      )}
    </>
  )
}

/** One Space's collections. A collection itself opens in the web app. */
export function Records({ route, navigation: nav }: Screen<"Records">) {
  const { row } = route.params
  const q = useRead<Collections>(
    "spaces/" + encodeURIComponent(row.spaceId!) + "/records"
  )
  const pull = usePull(q)
  return (
    <>
      <Top
        title="Records"
        sub={row.title}
        leading={<SpaceIcon row={row} />}
        back={() => nav.goBack()}
      />
      <FlatList
        data={q.data?.collections}
        {...pull}
        contentContainerStyle={listStyle}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={
          q.isPending ? (
            <Busy />
          ) : q.isError ? (
            <Failure retry={() => void q.refetch()} />
          ) : (
            <Empty title="No Records yet" icon={Database} />
          )
        }
        renderItem={({ item }) => (
          <RowLink
            icon={Database}
            title={item.name}
            detail={item.description}
            trailing={
              item.count === undefined ? undefined : <Count n={item.count} />
            }
            onPress={() =>
              nav.push("Web", {
                path: row.path + "/records/" + encodeURIComponent(item.id),
                title: item.name,
              })
            }
          />
        )}
      />
    </>
  )
}
