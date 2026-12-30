import { useEffect, useState } from "react"
import { Text, View } from "react-native"
import { setStringAsync } from "expo-clipboard"
import Archive from "lucide-react-native/icons/archive"
import ArchiveRestore from "lucide-react-native/icons/archive-restore"
import Clock from "lucide-react-native/icons/clock-3"
import Copy from "lucide-react-native/icons/copy"
import FolderOpen from "lucide-react-native/icons/folder-open"
import FolderInput from "lucide-react-native/icons/folder-input"
import House from "lucide-react-native/icons/house"
import Infinite from "lucide-react-native/icons/infinity"
import LinkIcon from "lucide-react-native/icons/link"
import Pencil from "lucide-react-native/icons/pencil"
import Pin from "lucide-react-native/icons/pin"
import PinOff from "lucide-react-native/icons/pin-off"
import SearchIcon from "lucide-react-native/icons/search"
import Trash from "lucide-react-native/icons/trash-2"
import type {
  DocumentListItem,
  DocumentSummary,
  ResolvedStartHerePin,
} from "../../../packages/types/src/documents"
import {
  spaceDocumentIndex,
  type FolderOperation,
} from "../../web/src/lib/space-document-tree"
import { Actions, acts } from "./actions"
import { Alert } from "./alert"
import { useHomePins } from "./arrange"
import { dateOf } from "./dates"
import { request } from "./device"
import {
  itemOf,
  leaf,
  nounOf,
  spacePinLimit,
  titled,
  useDocChanges,
  type DocItem,
  type Moved,
} from "./docs"
import type { Row } from "./model"
import { MoveForm } from "./MoveForm"
import { NameForm } from "./Naming"
import { notice } from "./Notice"
import {
  docAt,
  documentsAt,
  spaceAt,
  useRead,
  useSession,
  useSpaces,
} from "./session"
import { Busy, Failure } from "./states"
import { Action, layout as s, Option, Sheet, useColors } from "./ui"

const noDocs: never[] = []
type View_ = "rename" | "move" | "delete"

/** What someone should know before something is gone for good. */
function DeleteForm({
  item,
  close,
  remove,
}: {
  item: DocItem
  close: () => void
  remove: (keep?: string[]) => void
}) {
  const c = useColors()
  const { origin } = useSession()
  // A folder on its own takes what's in it, whoever else uses that.
  const asks = !item.folder || !!item.holder
  const [uses, know] = useState<
    { path: string; usedBy: string[] }[] | "failed" | undefined
  >(asks ? undefined : [])
  const [tries, again] = useState(0)
  const [keeping, keep] = useState(true)
  useEffect(() => {
    if (!asks) return
    let here = true
    know(undefined)
    request<{ items: { path: string; usedBy: string[] }[] }>(
      origin,
      documentsAt(item.spaceId) + "/uses?path=" + encodeURIComponent(item.path)
    ).then(
      ({ items }) => here && know(items),
      () => here && know("failed")
    )
    return () => {
      here = false
    }
  }, [asks, origin, item.spaceId, item.path, tries])
  if (!uses) return <Busy />
  if (uses === "failed")
    return (
      <Failure
        title="Couldn’t check what uses this"
        retry={() => again(tries + 1)}
      />
    )
  const usedBy = uses.find(({ path }) => path === item.path)?.usedBy ?? []
  const inside = uses.filter(({ path }) => path !== item.path)
  const shared = inside.filter((use) => use.usedBy.length)
  const says = [
    item.folder && !item.holder && "Everything in this folder is deleted too.",
    usedBy.length > 0 &&
      `Used in ${usedBy.map(leaf).join(", ")}, which will show it as missing.`,
    inside.length > 0 &&
      (inside.length === 1
        ? "The item in its folder is deleted too."
        : `The ${inside.length} items in its folder are deleted too.`),
    "This can’t be undone.",
  ].filter(Boolean)
  return (
    <>
      <View style={[s.inset, { gap: 8, paddingTop: 6 }]}>
        {says.map((line) => (
          <Text key={String(line)} style={[s.body, { color: c.muted }]}>
            {line}
          </Text>
        ))}
      </View>
      {shared.length > 0 && (
        <Option
          label="Keep Files Used Elsewhere"
          detail={shared.map(({ path }) => leaf(path)).join(", ")}
          on={keeping}
          onPress={() => keep(!keeping)}
        />
      )}
      <View
        style={[s.row, s.inset, { justifyContent: "flex-end", paddingTop: 14 }]}
      >
        <Action label="Cancel" tone={c.muted} onPress={close} />
        <Action
          outline
          icon={Trash}
          label="Delete"
          tone={c.warning}
          onPress={() => {
            close()
            // Keeping what's used elsewhere is what the server does unasked.
            remove(inside.length && !keeping ? [] : undefined)
          }}
        />
      </View>
    </>
  )
}

/**
 * Everything that can be done with a Doc, a file or a folder, the same wherever
 * it is listed.
 */
export function DocSheet({
  parent,
  searchSpace,
  row,
  archived = false,
  close,
  moved,
  gone,
}: {
  row: Row
  archived?: boolean
  parent?: { name: string; open: () => void }
  searchSpace?: () => void
  close: () => void
  /** It has another path now, for a screen that is open on it. */
  moved?: (to: Exclude<Moved, { problem: string }>) => void
  /** It isn't here any more. */
  gone?: () => void
}) {
  const [view, show] = useState<View_>()
  const { origin } = useSession()
  const item = itemOf(row)
  const { spaceId, path, folder } = item
  const changes = useDocChanges()
  const home = useHomePins()
  const space = useSpaces().rows.find((space) => space.spaceId === spaceId)
  const documents = useRead<{ documents: DocumentListItem[] }>(
    documentsAt(spaceId)
  ).data?.documents
  const pins = useRead<{ pins?: ResolvedStartHerePin[] }>(
    spaceAt(spaceId),
    !folder
  ).data?.pins
  const noun = nounOf(item)
  const back = () => show(undefined)
  if (view === "rename") {
    const name = titled(item) ? row.title : leaf(path)
    return (
      <Sheet title={"Rename " + noun} close={close} back={back}>
        <NameForm
          label={titled(item) ? "Title" : "Name"}
          value={name}
          max={200}
          check={(name) =>
            !titled(item) && name.includes("/")
              ? "A name can’t have a slash in it."
              : undefined
          }
          save={async (name) => {
            const to = await changes.rename(item, name)
            if (to.problem !== undefined) return to.problem
            moved?.(to)
          }}
          close={close}
        />
      </Sheet>
    )
  }
  if (view === "move")
    return (
      <MoveForm
        item={item}
        close={close}
        back={back}
        move={async (to) => {
          const at = await changes.move(item, to)
          if (at.problem !== undefined) return at.problem
          moved?.(at)
        }}
      />
    )
  if (view === "delete")
    return (
      <Sheet
        title={`Delete ${noun}?`}
        sub={row.title}
        close={close}
        back={back}
      >
        <DeleteForm
          item={item}
          close={close}
          remove={(keep) =>
            void changes.remove(item, keep).then((done) => done && gone?.())
          }
        />
      </Sheet>
    )
  const summary = documents?.find(
    (entry): entry is DocumentSummary =>
      entry.kind === "document" && entry.path === path
  )
  const temporary = summary?.lifetime === "temporary"
  const mine = !space?.readOnly
  const can = (operation: FolderOperation) =>
    mine &&
    (!folder ||
      !documents ||
      spaceDocumentIndex({ documents, docs: noDocs }).folderSupports(
        path,
        operation
      ))
  const onHome = home.pinned(row)
  const here = !!pins?.some((pin) => pin.path === path)
  return (
    <Sheet title={row.title} sub={row.detail || undefined} close={close}>
      <Actions
        close={close}
        of={acts(
          parent && { icon: FolderOpen, label: parent.name, run: parent.open },
          searchSpace && {
            icon: SearchIcon,
            label: "Search This Space",
            run: searchSpace,
          },
          {
            icon: LinkIcon,
            label: "Copy Link",
            run: () => void setStringAsync(origin + row.path),
          },
          titled(item) && {
            icon: Copy,
            label: "Copy Markdown",
            run: async () => {
              try {
                const { markdown } = await request<{ markdown: string }>(
                  origin,
                  docAt(spaceId, path) + "?format=markdown"
                )
                await setStringAsync(markdown)
                notice("Copied as Markdown")
              } catch {
                Alert.alert("Couldn’t copy this Doc")
              }
            },
          },
          !archived &&
            can("move") && {
              icon: Pencil,
              label: "Rename",
              leads: true,
              run: () => show("rename"),
            },
          !archived &&
            can("move") && {
              icon: FolderInput,
              label: "Move",
              leads: true,
              run: () => show("move"),
            },
          !archived &&
            !folder &&
            home.available && {
              icon: onHome ? PinOff : House,
              label: onHome ? "Unpin From Home" : "Pin To Home",
              detail: !onHome && home.full ? "Home is full" : undefined,
              disabled: !onHome && home.full,
              run: () => void home.toggle(row),
            },
          !archived &&
            !folder &&
            mine && {
              icon: here ? PinOff : Pin,
              label: here ? "Unpin From Space" : "Pin in Space",
              detail:
                !here && (pins?.length ?? 0) >= spacePinLimit
                  ? "The Space is full"
                  : undefined,
              disabled: !pins || (!here && pins.length >= spacePinLimit),
              run: () => void changes.pin(item, pins ?? []),
            },
          !archived &&
            !folder &&
            mine && {
              icon: temporary ? Infinite : Clock,
              label: temporary ? "Keep" : "Make Temporary",
              detail:
                temporary && summary.archiveOn
                  ? "Archives " + dateOf(summary.archiveOn)
                  : undefined,
              disabled: !summary,
              run: () => void changes.keep(item, temporary),
            },
          can("archive") &&
            (archived
              ? {
                  icon: ArchiveRestore,
                  label: "Restore",
                  run: () => void changes.restore(item),
                }
              : {
                  icon: Archive,
                  label: "Archive",
                  run: () =>
                    void changes.archive(item).then((done) => done && gone?.()),
                }),
          can("delete") && {
            icon: Trash,
            label: "Delete",
            danger: true,
            leads: true,
            run: () => show("delete"),
          }
        )}
      />
    </Sheet>
  )
}

/** Holding a Doc, a file or a folder anywhere it is listed. */
export function useDocMenu(archived = false) {
  const [row, pick] = useState<Row>()
  return {
    menu: pick,
    sheet: row ? (
      <DocSheet row={row} archived={archived} close={() => pick(undefined)} />
    ) : null,
  }
}
