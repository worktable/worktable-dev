import { useState } from "react"
import { Text, View } from "react-native"
import { setStringAsync } from "expo-clipboard"
import SearchIcon from "lucide-react-native/icons/search"
import Archive from "lucide-react-native/icons/archive"
import ArchiveRestore from "lucide-react-native/icons/archive-restore"
import ArrowUpDown from "lucide-react-native/icons/arrow-up-down"
import Eye from "lucide-react-native/icons/eye"
import FolderInput from "lucide-react-native/icons/folder-input"
import LinkIcon from "lucide-react-native/icons/link"
import Pencil from "lucide-react-native/icons/pencil"
import Pin from "lucide-react-native/icons/pin"
import PinOff from "lucide-react-native/icons/pin-off"
import Plus from "lucide-react-native/icons/plus"
import SlidersHorizontal from "lucide-react-native/icons/sliders-horizontal"
import Smile from "lucide-react-native/icons/smile"
import Trash from "lucide-react-native/icons/trash-2"
import type { SpaceFile as SpaceSettings } from "../../../packages/types/src/index"
import { sortedGroups } from "../../web/src/lib/navigation-changes"
import { getDocSort } from "../../web/src/lib/space-document-tree"
import { Actions, acts, type Act } from "./actions"
import { useArrangement } from "./arrange"
import { Look } from "./Look"
import type { Row } from "./model"
import { NameForm } from "./Naming"
import type { Nav } from "./navigation"
import { useSession, useSpaces } from "./session"
import { useSpaceChanges } from "./space-changes"
import { Action, Choice, layout as s, Option, Sheet, useColors } from "./ui"

const sorts = [
  ["custom", "Custom Order"],
  ["alphabetical", "Alphabetical"],
  ["updated", "Last Updated"],
] as const
const groupMax = 60
/** Someone's own groups, to put a Space in one. */
export function Groups({
  chosen,
  pick,
}: {
  chosen?: string
  pick: (group?: string) => void
}) {
  const groups = sortedGroups(useArrangement().arrangement?.groups ?? [])
  return (
    <>
      {groups.map(({ id, name }) => (
        <Option
          key={id}
          label={name}
          on={id === chosen}
          onPress={() => pick(id)}
        />
      ))}
      <Option
        label="No Group"
        on={!groups.some(({ id }) => id === chosen)}
        onPress={() => pick()}
      />
    </>
  )
}

type View_ = "group" | "new" | "rename" | "look" | "sort" | "delete"

/** Everything that can be done with a Space, wherever it is shown. */
export function SpaceSheet({
  row: shown,
  nav,
  archived = false,
  close,
  gone,
}: {
  row: Row
  nav: Pick<Nav, "push">
  archived?: boolean
  close: () => void
  /** It isn't in use any more, for a screen that is open on it. */
  gone?: () => void
}) {
  const c = useColors()
  const { origin } = useSession()
  const spaces = useSpaces()
  const { arrangement, pin, move, group } = useArrangement()
  const changes = useSpaceChanges()
  const [view, show] = useState<View_>()
  const id = shown.spaceId!
  // What was just changed shows here too.
  const row = spaces.rows.find((row) => row.spaceId === id) ?? shown
  const back = () => show(undefined)
  if (view === "new")
    return (
      <Sheet title="New Group" close={close} back={() => show("group")}>
        <NameForm
          label="Group name"
          max={groupMax}
          action="Create"
          save={(name) => group(name, id)}
          close={close}
        />
      </Sheet>
    )
  if (view === "group" && arrangement) {
    return (
      <Sheet title="Move to Group" sub={row.title} close={close} back={back}>
        <Groups
          chosen={arrangement.spaceGroups[id]}
          pick={(group) => {
            close()
            move(id, group)
          }}
        />
        <Choice icon={Plus} label="New Group" onPress={() => show("new")} />
      </Sheet>
    )
  }
  if (view === "rename")
    return (
      <Sheet title="Rename Space" close={close} back={back}>
        <NameForm
          label="Space name"
          value={row.title}
          max={100}
          save={(name) => void changes.rename(id, name)}
          close={close}
        />
      </Sheet>
    )
  if (view === "look")
    return (
      <Sheet title="Icon and Color" sub={row.title} close={close} back={back}>
        <Look row={row} />
      </Sheet>
    )
  const settings = (spaces.data?.spaces as SpaceSettings[] | undefined)?.find(
    (entry) => entry.id === id
  )
  const sort = settings ? getDocSort(settings) : "custom"
  if (view === "sort")
    return (
      <Sheet title="Sort" sub={row.title} close={close} back={back}>
        {sorts.map(([value, label]) => (
          <Option
            key={value}
            label={label}
            on={value === sort}
            onPress={() => {
              close()
              void changes.sort(id, value)
            }}
          />
        ))}
      </Sheet>
    )
  if (view === "delete")
    return (
      <Sheet title="Delete Space?" sub={row.title} close={close} back={back}>
        <Text style={[s.body, s.inset, { color: c.muted, paddingTop: 6 }]}>
          Everything in it moves to the trash.
        </Text>
        <View
          style={[
            s.row,
            s.inset,
            { justifyContent: "flex-end", paddingTop: 14 },
          ]}
        >
          <Action label="Cancel" tone={c.muted} onPress={close} />
          <Action
            outline
            icon={Trash}
            label="Delete"
            tone={c.warning}
            onPress={() => {
              close()
              void changes.remove(id).then((done) => done && gone?.())
            }}
          />
        </View>
      </Sheet>
    )
  const pinned = arrangement?.pins.includes(id)
  const manage = !row.fixed
  return (
    <Sheet title={row.title} close={close}>
      <Actions
        close={close}
        of={acts(
          !archived && {
            icon: SearchIcon,
            label: "Search This Space",
            run: () => nav.push("Search", { space: id }),
          },
          !archived &&
            !!arrangement && {
              icon: pinned ? PinOff : Pin,
              label: pinned ? "Unpin" : "Pin",
              run: () => pin(id),
            },
          !archived &&
            !!arrangement && {
              icon: FolderInput,
              label: "Move to Group",
              leads: true,
              run: () => show("group"),
            },
          {
            icon: LinkIcon,
            label: "Copy Link",
            run: () => void setStringAsync(origin + row.path),
          },
          !archived &&
            manage && {
              icon: Pencil,
              label: "Rename",
              leads: true,
              run: () => show("rename"),
            },
          !archived &&
            manage && {
              icon: Smile,
              label: "Icon and Color",
              leads: true,
              run: () => show("look"),
            },
          !archived &&
            !row.readOnly && {
              icon: ArrowUpDown,
              label: "Sort",
              detail: sorts.find(([value]) => value === sort)?.[1],
              leads: true,
              run: () => show("sort"),
            },
          !archived && {
            icon: Eye,
            label: "Show Archived",
            run: () => nav.push("Archived", { space: row }),
          },
          {
            icon: SlidersHorizontal,
            label: "Space Details",
            run: () => nav.push("Web", { path: row.path, title: row.title }),
          },
          manage &&
            (archived
              ? {
                  icon: ArchiveRestore,
                  label: "Restore",
                  run: () => void changes.restore(id),
                }
              : {
                  icon: Archive,
                  label: "Archive",
                  run: () =>
                    void changes.archive(id).then((done) => done && gone?.()),
                }),
          manage && {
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

/** Someone's own group of Spaces. */
export function GroupSheet({
  group,
  close,
}: {
  group: { id: string; title: string }
  close: () => void
}) {
  const { rename, ungroup } = useArrangement()
  const [naming, name] = useState(false)
  const of: Act[] = [
    { icon: Pencil, label: "Rename", leads: true, run: () => name(true) },
    { icon: Trash, label: "Remove Group", run: () => ungroup(group.id) },
  ]
  return (
    <Sheet
      title={naming ? "Rename Group" : group.title}
      back={naming ? () => name(false) : undefined}
      close={close}
    >
      {naming ? (
        <NameForm
          label="Group name"
          value={group.title}
          max={groupMax}
          save={(name) => rename(group.id, name)}
          close={close}
        />
      ) : (
        <Actions of={of} close={close} />
      )}
    </Sheet>
  )
}
