import { useEffect } from "react"
import { useNavigate, useSearch } from "@tanstack/react-router"
import {
  Archive,
  Pencil,
  RotateCcw,
  Share2,
  Smile,
  Trash,
  Users,
} from "lucide-react"
import { useSetPageMeta, type PageOverflowAction } from "@/hooks/use-page-meta"
import { useStableCallback } from "@/hooks/use-stable-callback"
import type { SpaceView } from "@/lib/api"
import { useSpaceSharing } from "@/lib/queries"
import { spaceRights, useSpaceChanges } from "@/lib/space-changes"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import { SpaceDialogHost, type SpaceDialog } from "./space-dialog-host"

/** What can be done with the open Space, in the header's menu like any page's. */
export function SpaceOptions({
  space,
  open,
  setOpen,
}: {
  space: SpaceView
  open: SpaceDialog | null
  setOpen: (dialog: SpaceDialog | null) => void
}) {
  const setPageMeta = useSetPageMeta()
  const navigate = useNavigate()
  // An agent that gathered a Space sends its person here to share it.
  const asked = useSearch({ strict: false, select: (search) => search.share })
  const { available } = useSpaceSharing(space.id)
  const { archive, restore } = useSpaceChanges(space.id)
  const putAway = useStableCallback(() => void archive())
  const bringBack = useStableCallback(() => void restore())

  const archived = Boolean(getSpaceArchiveInfo(space))
  const canShare = available && !archived
  const { administer, manageAccess } = spaceRights(space)
  useEffect(() => {
    const opens = (dialog: SpaceDialog) => () => setOpen(dialog)
    const actions: (PageOverflowAction | false)[] = [
      canShare && {
        id: "share",
        label: "Share",
        icon: Share2,
        onSelect: opens("share"),
      },
      manageAccess && {
        id: "access",
        label: "Manage Access",
        icon: Users,
        onSelect: opens("access"),
      },
      administer && {
        id: "rename",
        label: "Rename",
        icon: Pencil,
        onSelect: opens("rename"),
      },
      administer && {
        id: "look",
        label: "Icon and Color",
        icon: Smile,
        onSelect: opens("look"),
      },
      administer &&
        (archived
          ? {
              id: "restore",
              label: "Restore",
              icon: RotateCcw,
              onSelect: bringBack,
            }
          : {
              id: "archive",
              label: "Archive",
              icon: Archive,
              onSelect: putAway,
            }),
      administer && {
        id: "delete",
        label: "Delete",
        icon: Trash,
        tone: "destructive",
        separatorBefore: true,
        onSelect: opens("delete"),
      },
    ]
    setPageMeta({ overflowActions: actions.filter((action) => !!action) })
    return () => setPageMeta(null)
  }, [
    setPageMeta,
    setOpen,
    canShare,
    archived,
    administer,
    manageAccess,
    putAway,
    bringBack,
  ])

  const close = () => {
    setOpen(null)
    if (asked)
      void navigate({
        to: ".",
        search: (search) => ({ ...search, share: undefined }),
        replace: true,
      })
  }
  return (
    <SpaceDialogHost
      space={space}
      open={open ?? (asked && canShare ? "share" : null)}
      close={close}
    />
  )
}
