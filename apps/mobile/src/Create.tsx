import { useEffect, useState } from "react"
import { ActivityIndicator, StyleSheet, Text, View } from "react-native"
import { getDocumentAsync } from "expo-document-picker"
import { launchImageLibraryAsync } from "expo-image-picker"
import AppWindow from "lucide-react-native/icons/app-window"
import Database from "lucide-react-native/icons/database"
import FileText from "lucide-react-native/icons/file-text"
import Folder from "lucide-react-native/icons/folder"
import FolderInput from "lucide-react-native/icons/folder-input"
import FolderPlus from "lucide-react-native/icons/folder-plus"
import Image from "lucide-react-native/icons/image"
import Pencil from "lucide-react-native/icons/pencil"
import SquarePen from "lucide-react-native/icons/square-pen"
import StickyNote from "lucide-react-native/icons/sticky-note"
import UploadIcon from "lucide-react-native/icons/upload"
import type { LucideIcon } from "lucide-react-native"
import {
  MAX_WIDGET_NAME_LENGTH,
  sanitizeWidgetName,
  validateWidgetName,
} from "../../web/src/lib/new-items"
import { acts, type Act, type AnyAct } from "./actions"
import { Alert } from "./alert"
import { useCreate, type Made, type Place, type Upload } from "./creating"
import { leaf } from "./docs"
import { Floating } from "./Glass"
import { ActionSheet, backToMenu } from "./Menu"
import { documentPath, type Row } from "./model"
import { NameForm } from "./Naming"
import type { Nav } from "./navigation"
import { notice } from "./Notice"
import { useRead, useSession, useSpaces, type Workspace } from "./session"
import { SpaceChoices } from "./SpaceChoices"
import { Busy } from "./states"
import { refresh } from "./routes"
import { why } from "./device"
import { useWrite } from "./write"
import { useQueryClient } from "@tanstack/react-query"
import { useArrangement } from "./arrange"
import { Icons } from "./Look"
import { symbol } from "./pictures"
import { Groups } from "./SpaceSheet"
import { Choice, layout as s, radius, Sheet, sheetGone, useColors } from "./ui"

/** What is named before it is made, and the words that go with it. */
const kinds = {
  drawing: { label: "Drawing", icon: Pencil, name: "Name", max: 200 },
  html: {
    label: "HTML Doc",
    icon: AppWindow,
    name: "Name",
    max: MAX_WIDGET_NAME_LENGTH,
  },
  collection: {
    label: "Record Collection",
    icon: Database,
    name: "Name",
    max: 120,
  },
} satisfies Record<
  string,
  { label: string; icon: LucideIcon; name: string; max: number }
>
type Kind = keyof typeof kinds
type From = "files" | "photos"
/** What can be made, or brought, once it has a Space. */
type Wanted = Kind | From | "doc"

const wrong: Partial<Record<Kind, (name: string) => string | undefined>> = {
  html: (name) =>
    /[/]/.test(name)
      ? "A name can’t have a slash in it."
      : (validateWidgetName(sanitizeWidgetName(name)) ?? undefined),
}

async function choose(from: From): Promise<Upload[]> {
  if (from === "files") {
    const { assets } = await getDocumentAsync({
      copyToCacheDirectory: true,
      multiple: true,
    })
    return assets?.map(({ uri, name }) => ({ uri, name })) ?? []
  }
  const { assets } = await launchImageLibraryAsync({
    mediaTypes: ["images"],
    quality: 1,
    allowsMultipleSelection: true,
  })
  return (
    assets?.map(({ uri, fileName }) => ({
      uri,
      name: fileName || leaf(uri) || "Photo.jpg",
    })) ?? []
  )
}

/**
 * Everything that can be made, in the Space or folder that is open. From
 * elsewhere it asks which Space, and only for what goes in one.
 */
export function CreateSheet({
  nav,
  space: here,
  folder = "",
  title = "Create",
  close,
}: {
  nav: Pick<Nav, "push">
  space?: Row
  folder?: string
  title?: string
  close: () => void
}) {
  const c = useColors()
  const { workspace } = useSession()
  const saved = useRead<Workspace>("workspace").data ?? workspace
  const spaces = useSpaces()
  const create = useCreate()
  const [wants, want] = useState<Wanted>()
  const [space, pick] = useState(here)
  // A new Space, and which part of it is being chosen.
  const [part, turnTo] = useState<"name" | "icon" | "group">()
  const [draft, setDraft] = useState<SpaceDraft>({ name: "", icon: "folder" })
  const [sending, send] = useState<{ index: number; count: number }>()

  async function bring(from: From, row: Row) {
    const at = { space: row.spaceId!, folder }
    let files: Upload[]
    try {
      await sheetGone()
      files = await choose(from)
    } catch {
      close()
      return Alert.alert("Couldn’t open the selected file")
    }
    if (!files.length) return close()
    const count = files.length
    const { paths, problem } = await create.files(at, files, (index) =>
      send({ index, count })
    )
    close()
    if (problem)
      Alert.alert(
        problem,
        paths.length ? `Uploaded ${paths.length} of ${count} files.` : undefined
      )
    if (!paths.length) return
    if (count === 1)
      nav.push("Web", {
        path: documentPath(at.space, paths[0]),
        title: leaf(paths[0]!),
      })
    else if (!problem) notice(`${paths.length} files uploaded`)
  }
  async function write(row: Row) {
    const made = await create.doc({ space: row.spaceId!, folder })
    close()
    if (made.problem !== undefined) return Alert.alert(made.problem)
    nav.push("Web", { path: made.path, title: made.title, created: true })
  }
  /** Goes on with what was chosen, now that it has a Space. */
  const go = (what: Wanted, row?: Row) => {
    want(what)
    if (!row) return
    pick(row)
    if (what === "files" || what === "photos") void bring(what, row)
    else if (what === "doc") void write(row)
  }

  if (sending)
    return (
      <Sheet title="Uploading" close={() => undefined}>
        <Busy />
        <Text
          accessibilityLiveRegion="polite"
          style={[
            s.detail,
            { color: c.muted, textAlign: "center", paddingBottom: 16 },
          ]}
        >
          {sending.index + 1} of {sending.count}
        </Text>
      </Sheet>
    )
  if (part)
    return (
      <Sheet
        title={
          part === "icon" ? "Icon" : part === "group" ? "Group" : "New Space"
        }
        close={close}
        back={
          part === "name"
            ? backToMenu(() => turnTo(undefined))
            : () => turnTo("name")
        }
      >
        {part === "icon" ? (
          <Icons
            chosen={draft.icon}
            tint={{ soft: c.selected, ink: c.focus }}
            pick={(icon) => {
              setDraft({ ...draft, icon })
              turnTo("name")
            }}
          />
        ) : part === "group" ? (
          <Groups
            chosen={draft.group}
            pick={(group) => {
              setDraft({ ...draft, group })
              turnTo("name")
            }}
          />
        ) : (
          <NewSpace
            draft={draft}
            change={(patch) => setDraft((held) => ({ ...held, ...patch }))}
            choose={turnTo}
            close={close}
            opened={(row) => nav.push("Space", { row })}
          />
        )}
      </Sheet>
    )
  if (wants && !space)
    return (
      <Sheet
        title="Choose a Space"
        close={close}
        back={backToMenu(() => want(undefined))}
      >
        <SpaceChoices editable pick={(row) => go(wants, row)} />
      </Sheet>
    )
  if (wants && space && wants in kinds) {
    const kind = wants as Kind
    const { label, name: ask, max } = kinds[kind]
    const make: (at: Place, name: string) => Promise<Made> = create[kind]
    return (
      <Sheet
        title={"New " + label}
        sub={"In " + (folder ? title : space.title)}
        close={close}
        back={backToMenu(() => {
          want(undefined)
          pick(here)
        })}
      >
        <NameForm
          label={ask}
          max={max}
          action="Create"
          optional={kind === "drawing"}
          check={wrong[kind]}
          save={async (name) => {
            const made = await make({ space: space.spaceId!, folder }, name)
            if (made.problem !== undefined) return made.problem
            nav.push("Web", { path: made.path, title: made.title })
          }}
          close={close}
        />
      </Sheet>
    )
  }
  // The phone's own picker is open, or a Doc is on its way.
  if (wants) return <Waiting />
  const canMake = here
    ? !here.readOnly
    : spaces.rows.some((row) => !row.readOnly)
  const item = (kind: Kind): Act => ({
    icon: kinds[kind].icon,
    label: kinds[kind].label,
    leads: true,
    run: () => go(kind, here),
  })
  const add: AnyAct | false = canMake && {
    icon: UploadIcon,
    label: "Upload",
    of: [
      {
        icon: Image,
        label: "Photos",
        leads: true,
        run: () => go("photos", here),
      },
      {
        icon: FileText,
        label: "Files",
        leads: true,
        run: () => go("files", here),
      },
    ],
  }
  return (
    <ActionSheet
      title={here ? title : undefined}
      close={close}
      big={acts<AnyAct>(
        !here && {
          icon: StickyNote,
          label: "Note",
          run: () => nav.push("Capture", { item: null }),
        },
        {
          icon: SquarePen,
          label: "Thread",
          run: () => nav.push("New", { space: here?.spaceId }),
        },
        canMake && {
          icon: FileText,
          label: "Doc",
          leads: true,
          run: () => go("doc", here),
        },
        !!here && add
      )}
      of={acts<AnyAct>(
        !here && add,
        canMake && saved.storageVersion === 2 && item("drawing"),
        canMake && item("html"),
        canMake && !folder && item("collection"),
        !here && {
          icon: FolderPlus,
          label: "Space",
          leads: true,
          run: () => turnTo("name"),
        }
      )}
    />
  )
}

/** Shows that something is on its way, once that takes longer than a moment. */
function Waiting() {
  const c = useColors()
  const [long, wait] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => wait(true), 700)
    return () => clearTimeout(timer)
  }, [])
  return long ? (
    <View
      accessibilityLabel="Loading"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, s.center]}
    >
      <Floating style={{ borderRadius: radius.card, padding: 18 }}>
        <ActivityIndicator color={c.focus} />
      </Floating>
    </View>
  ) : null
}

type SpaceDraft = { name: string; icon: string; group?: string }

function NewSpace({
  draft,
  change,
  choose,
  close,
  opened,
}: {
  draft: SpaceDraft
  change: (patch: Partial<SpaceDraft>) => void
  choose: (part: "icon" | "group") => void
  close: () => void
  opened: (row: Row) => void
}) {
  const cache = useQueryClient()
  const write = useWrite()
  const { arrangement, move } = useArrangement()
  const groups = arrangement?.groups ?? []
  const { icon, group } = draft
  return (
    <NameForm
      label="Space name"
      max={100}
      action="Create"
      draft={draft.name}
      typed={(name) => change({ name })}
      close={close}
      save={async (name) => {
        try {
          const done = await write<{ spaceId: string }>({
            route: "spaces",
            body: { name, icon },
          })
          const { spaceId } = done!.value
          refresh(cache, "spaces", "workspace")
          if (group) move(spaceId, group)
          opened({
            kind: "space",
            spaceId,
            title: name,
            detail: "",
            symbol: icon,
            path: "/spaces/" + encodeURIComponent(spaceId),
          })
        } catch (error) {
          return why(error, "Couldn’t create this Space. Try again.")
        }
      }}
    >
      <Choice
        icon={symbol(icon) ?? Folder}
        label="Icon"
        onPress={() => choose("icon")}
      />
      {groups.length > 0 && (
        <Choice
          icon={FolderInput}
          label="Group"
          detail={groups.find(({ id }) => id === group)?.name}
          onPress={() => choose("group")}
        />
      )}
    </NameForm>
  )
}
