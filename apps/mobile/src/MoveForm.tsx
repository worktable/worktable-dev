import { useMemo, useState } from "react"
import { Text } from "react-native"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import CornerLeftUp from "lucide-react-native/icons/corner-left-up"
import Folder from "lucide-react-native/icons/folder"
import FolderPlus from "lucide-react-native/icons/folder-plus"
import type { DocumentListItem } from "../../../packages/types/src/documents"
import type { SpaceFile as SpaceSettings } from "../../../packages/types/src/index"
import {
  destinationFolders,
  folderSegment,
  parentFolder,
} from "../../web/src/lib/item-paths"
import {
  findTreeNode,
  getDocOrder,
  getDocSort,
  spaceDocumentTrees,
} from "../../web/src/lib/space-document-tree"
import { folderLabel } from "../../web/src/lib/space-files"
import { nounOf, type DocItem } from "./docs"
import { NameForm } from "./Naming"
import { documentsAt, useRead, useSpaces } from "./session"
import { SpaceChoices } from "./SpaceChoices"
import { Busy, Failure } from "./states"
import {
  Action,
  Choice,
  Divider,
  layout as s,
  RowLink,
  Sheet,
  SpaceIcon,
  useColors,
} from "./ui"

const noDocs: never[] = []

/**
 * Picks where something goes, a folder at a time, the way a phone's own files
 * do. A Doc or a file can go to another Space; a folder stays in its own.
 */
export function MoveForm({
  item,
  move,
  close,
  back,
}: {
  item: DocItem
  /** Answers with what went wrong. */
  move: (to: {
    spaceId: string
    folder: string
    label: string
  }) => Promise<string | undefined>
  close: () => void
  back?: () => void
}) {
  const c = useColors()
  const home = parentFolder(item.path)
  const [space, setSpace] = useState(item.spaceId)
  const [folder, enter] = useState(home)
  /** Folders named here, which exist once something moves into them. */
  const [named, name] = useState<Record<string, string>>({})
  const [view, show] = useState<"spaces" | "new">()
  const [busy, moving] = useState(false)
  const [problem, report] = useState<string>()
  const spaces = useSpaces()
  const row = spaces.rows.find((row) => row.spaceId === space)
  const q = useRead<{ documents: DocumentListItem[] }>(documentsAt(space))
  const tree = useMemo(() => {
    const settings = (spaces.data?.spaces as SpaceSettings[] | undefined)?.find(
      (entry) => entry.id === space
    )
    return spaceDocumentTrees({
      documents: q.data?.documents ?? [],
      docs: noDocs,
      sort: settings ? getDocSort(settings) : "custom",
      order: settings && getDocOrder(settings),
      live: true,
    }).active
  }, [q.data, spaces.data, space])
  const folders = useMemo(
    () => destinationFolders(tree, space === item.spaceId ? item.path : "\0"),
    [tree, space, item]
  )
  const nameOf = (path: string) =>
    path
      ? (named[path] ?? findTreeNode(tree, path)?.label ?? folderLabel(path))
      : (row?.title ?? "Space")
  const go = (to: string) => {
    enter(to)
    report(undefined)
  }
  if (view === "spaces")
    return (
      <Sheet title="Move to Space" close={close} back={() => show(undefined)}>
        <SpaceChoices
          editable
          chosen={space}
          pick={(row) => {
            show(undefined)
            setSpace(row.spaceId!)
            go(row.spaceId === item.spaceId ? home : "")
          }}
        />
      </Sheet>
    )
  if (view === "new")
    return (
      <Sheet
        title="New Folder"
        sub={"In " + nameOf(folder)}
        close={close}
        back={() => show(undefined)}
      >
        <NameForm
          label="Folder name"
          max={64}
          action="Create"
          check={(name) =>
            folderSegment(name) ? undefined : "Use some letters or numbers."
          }
          save={(typed) => {
            const segment = folderSegment(typed)
            const path = folder ? folder + "/" + segment : segment
            // One that is there already keeps the name it has.
            if (!findTreeNode(tree, path)) name({ ...named, [path]: typed })
            go(path)
          }}
          close={() => show(undefined)}
        />
      </Sheet>
    )
  const here = folders.filter(({ node }) => parentFolder(node.path) === folder)
  const same = space === item.spaceId && folder === home
  return (
    <Sheet
      title={"Move " + nounOf(item)}
      sub={item.title}
      close={() => {
        if (!busy) close()
      }}
      back={busy ? undefined : back}
      footer={
        <>
          {!!problem && (
            <Text
              accessibilityRole="alert"
              style={[s.detail, { color: c.warning, paddingBottom: 8 }]}
            >
              {problem}
            </Text>
          )}
          <Action
            primary
            label={
              busy
                ? "Moving…"
                : same
                  ? "Already Here"
                  : `Move to ${nameOf(folder)}`
            }
            disabled={busy || same || !q.data}
            onPress={() => {
              moving(true)
              void move({
                spaceId: space,
                folder,
                label:
                  space !== item.spaceId && folder
                    ? `${nameOf(folder)} in ${nameOf("")}`
                    : nameOf(folder),
              }).then((failed) => {
                if (!failed) return close()
                moving(false)
                report(failed)
              })
            }}
          />
        </>
      }
    >
      {folder ? (
        <RowLink
          icon={CornerLeftUp}
          title={nameOf(folder)}
          detail={"In " + nameOf(parentFolder(folder))}
          onPress={() => go(parentFolder(folder))}
        />
      ) : (
        row && (
          <RowLink
            leading={<SpaceIcon row={row} />}
            title={row.title}
            trailing={
              !item.folder && (
                <Text style={[s.detail, { color: c.focus }]}>Change Space</Text>
              )
            }
            onPress={() => !item.folder && show("spaces")}
          />
        )
      )}
      <Divider from="none" />
      {!q.data ? (
        q.isError ? (
          <Failure retry={() => void q.refetch()} />
        ) : (
          <Busy />
        )
      ) : (
        here.map(({ node }) => (
          <RowLink
            key={node.path}
            icon={Folder}
            tone={c.folder}
            title={node.label}
            trailing={<ChevronRight size={18} color={c.muted} />}
            onPress={() => go(node.path)}
          />
        ))
      )}
      <Choice
        icon={FolderPlus}
        label="New Folder"
        onPress={() => show("new")}
      />
    </Sheet>
  )
}
