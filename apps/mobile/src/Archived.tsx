import { useMemo, useState } from "react"
import { FlatList } from "react-native"
import { renderPageScroll } from "./PageScroll"
import { useIsFocused } from "@react-navigation/native"
import Archive from "lucide-react-native/icons/archive"
import Folder from "lucide-react-native/icons/folder"
import type { DocumentListItem } from "../../../packages/types/src/documents"
import {
  findTreeNode,
  spaceDocumentTrees,
} from "../../web/src/lib/space-document-tree"
import { nodeTime, type TreeNode } from "../../web/src/lib/tree"
import { useDocMenu } from "./DocSheet"
import { spaceRows, type Row } from "./model"
import type { Screen } from "./navigation"
import { allDocuments, useFresh, usePull, useRead, useSpaces } from "./session"
import { SpaceSheet } from "./SpaceSheet"
import { Busy, Failure, listStyle, Refresh } from "./states"
import {
  docIcon,
  Empty,
  FaceDivider,
  IconDivider,
  RowLink,
  SpaceIcon,
  Top,
  useColors,
} from "./ui"
import { docRow, folderRow, openDoc, WorkRow } from "./work"

const noDocs: never[] = []

/** The Spaces someone put away. */
function ArchivedSpaces({ navigation: nav }: Screen<"Archived">) {
  const q = useSpaces()
  const pull = usePull(q)
  const [picked, pick] = useState<Row>()
  const rows = useMemo(() => (q.data ? spaceRows(q.data, true) : []), [q.data])
  return (
    <>
      <Top title="Archived Spaces" back={() => nav.goBack()} />
      <FlatList
        renderScrollComponent={renderPageScroll}
        data={rows}
        refreshControl={<Refresh {...pull} />}
        contentContainerStyle={listStyle}
        keyExtractor={(row) => row.path}
        ItemSeparatorComponent={FaceDivider}
        ListEmptyComponent={
          q.data ? (
            <Empty icon={Archive} title="Nothing archived" />
          ) : q.isError ? (
            <Failure retry={() => void q.refetch()} />
          ) : (
            <Busy round />
          )
        }
        renderItem={({ item }) => (
          <RowLink
            leading={<SpaceIcon row={item} />}
            title={item.title}
            onPress={() => pick(item)}
          />
        )}
      />
      {picked && (
        <SpaceSheet
          archived
          row={picked}
          nav={nav}
          close={() => pick(undefined)}
        />
      )}
    </>
  )
}

/** The Docs, files and folders of one Space that were put away. */
function ArchivedDocs({
  space,
  folder = "",
  nav,
}: {
  space: Row
  folder?: string
  nav: Screen<"Archived">["navigation"]
}) {
  const c = useColors()
  const q = useRead<{ documents: DocumentListItem[] }>(
    allDocuments(space.spaceId!)
  )
  useFresh(allDocuments(space.spaceId!), useIsFocused())
  const pull = usePull(q)
  const { menu, sheet } = useDocMenu(true)
  const { nodes, title } = useMemo(() => {
    const tree = spaceDocumentTrees({
      documents: q.data?.documents ?? [],
      docs: noDocs,
      sort: "updated",
      live: true,
    }).archived
    const node = folder ? findTreeNode(tree, folder) : undefined
    return {
      // A Doc can share its name with a folder. It leads what's inside.
      nodes: !folder
        ? tree
        : node?.format
          ? [{ ...node, isFolder: false }, ...node.children]
          : (node?.children ?? []),
      title: folder ? (node?.label ?? folder) : "Archived",
    }
  }, [q.data, folder])
  const rowOf = (node: TreeNode) =>
    node.isFolder
      ? folderRow(space, node.path, node.label, !!node.format)
      : docRow(
          space.spaceId!,
          {
            path: node.path,
            title: node.label,
            formatId: node.format?.id ?? "",
          },
          space.title
        )
  return (
    <>
      <Top title={space.title + " / " + title} back={() => nav.goBack()} />
      <FlatList
        renderScrollComponent={renderPageScroll}
        data={nodes}
        refreshControl={<Refresh {...pull} />}
        contentContainerStyle={listStyle}
        keyExtractor={(node) => (node.isFolder ? "f:" : "d:") + node.path}
        ItemSeparatorComponent={IconDivider}
        ListEmptyComponent={
          q.data ? (
            <Empty icon={Archive} title="Nothing archived" />
          ) : q.isError ? (
            <Failure retry={() => void q.refetch()} />
          ) : (
            <Busy />
          )
        }
        renderItem={({ item }) => {
          const row = rowOf(item)
          return (
            <WorkRow
              icon={item.isFolder ? Folder : docIcon(row.format, item.path)}
              tone={item.isFolder ? c.folder : undefined}
              title={item.label}
              at={nodeTime(item) || undefined}
              onPress={() =>
                item.isFolder
                  ? nav.push("Archived", { space, folder: item.path })
                  : openDoc(nav, row)
              }
              onLongPress={() => menu(row)}
            />
          )
        }}
      />
      {sheet}
    </>
  )
}

export function Archived(props: Screen<"Archived">) {
  const { space, folder } = props.route.params ?? {}
  return space ? (
    <ArchivedDocs space={space} folder={folder} nav={props.navigation} />
  ) : (
    <ArchivedSpaces {...props} />
  )
}
