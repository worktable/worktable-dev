import { setStringAsync } from "expo-clipboard"
import Archive from "lucide-react-native/icons/archive"
import ArchiveRestore from "lucide-react-native/icons/archive-restore"
import Clock from "lucide-react-native/icons/clock-3"
import Infinite from "lucide-react-native/icons/infinity"
import LinkIcon from "lucide-react-native/icons/link"
import Pencil from "lucide-react-native/icons/pencil"
import { THREAD_TITLE_MAX_LENGTH } from "../../../packages/types/src/constants"
import { acts } from "./actions"
import { threadPath } from "./model"
import { NameForm } from "./Naming"
import { useSession, type Conversation } from "./session"
import { useThreadChanges } from "./thread-changes"

/** What can be done with a thread, wherever it is listed or open. */
export function useThreadActs({
  t,
  kept,
  archived,
  change = true,
  rename,
}: {
  /** Its title is the one a rename expects to replace. */
  t: Conversation
  kept: boolean
  archived: boolean
  /** Whether this person can change it. */
  change?: boolean
  rename: () => void
}) {
  const { origin } = useSession()
  const { lifetime } = useThreadChanges(t)
  const now = { kept, archived }
  return acts(
    {
      icon: LinkIcon,
      label: "Copy Link",
      run: () => void setStringAsync(origin + threadPath(t.id, t.space)),
    },
    change && { icon: Pencil, label: "Rename", leads: true, run: rename },
    change &&
      archived && {
        icon: ArchiveRestore,
        label: "Restore",
        run: () => void lifetime("temporary", now),
      },
    change &&
      !archived && {
        icon: kept ? Clock : Infinite,
        label: kept ? "Make Temporary" : "Keep",
        run: () => void lifetime(kept ? "temporary" : "kept", now),
      },
    change &&
      !archived && {
        icon: Archive,
        label: "Archive",
        run: () => void lifetime("archived", now),
      }
  )
}

/** Its name, to be changed inside the Sheet that led here. */
export function RenameThread({
  t,
  close,
}: {
  t: Conversation
  close: () => void
}) {
  const { rename } = useThreadChanges(t)
  return (
    <NameForm
      label="Thread name"
      value={t.title}
      max={THREAD_TITLE_MAX_LENGTH}
      save={(title) => void rename(title, t.title)}
      close={close}
    />
  )
}
