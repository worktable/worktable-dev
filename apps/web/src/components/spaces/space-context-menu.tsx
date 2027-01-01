import { useState, type ReactNode } from "react"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "@worktable/ui/components/dropdown-menu"
import {
  Share2,
  Eye,
  MoreVertical,
  Pencil,
  Trash,
  Archive,
  RotateCcw,
  FolderOpen,
  LayoutGrid,
  Check,
  Smile,
  ArrowUpDown,
  ArrowDownAZ,
  Clock3,
  GripVertical,
  Pin,
  PinOff,
  FolderPlus,
  Users,
} from "lucide-react"
import type { PersonalGroup } from "@worktable/types"
import { updateDocOrder, type SpaceView } from "@/lib/api"
import { sortedGroups } from "@/lib/personal-navigation"
import { useSpaceSharing } from "@/lib/queries"
import { getDocSort } from "@/lib/space-document-tree"
import { spaceRights, useSpaceChanges } from "@/lib/space-changes"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import type { DocSortMode } from "@/lib/tree"
import { NewSubmenu } from "@/components/spaces/space-new-menu"
import { SpaceDialogHost, type SpaceDialog } from "./space-dialog-host"

// ── Context Menu Button ──────────────────────────────────────

interface SpaceContextMenuProps {
  space: SpaceView
  /** Creation choices, listed first where the row has no + of its own. */
  newItems?: ReactNode
  /**
   * The person's own arrangement, when they have one: pinning and groups
   * change only their sidebar, so they need no Space permission.
   */
  personal?: {
    pinned: boolean
    groups: readonly PersonalGroup[]
    groupId: string | null
    onTogglePin: () => void
    onChangeGroup: (groupId: string | null) => void
    onNewGroup: () => void
  }
  /** Whether the sidebar lists this Space's archived docs, on this device. */
  showArchived?: { on: boolean; onToggle: () => void }
}

const DOC_SORT_OPTIONS: {
  mode: DocSortMode
  label: string
  icon: typeof Check
}[] = [
  { mode: "custom", label: "Custom Order", icon: GripVertical },
  { mode: "alphabetical", label: "Alphabetical", icon: ArrowDownAZ },
  { mode: "updated", label: "Last Updated", icon: Clock3 },
]

export function SpaceContextMenuButton({
  space,
  newItems,
  personal,
  showArchived,
}: SpaceContextMenuProps) {
  const [open, setOpen] = useState<SpaceDialog | null>(null)
  const { available } = useSpaceSharing(space.id)
  const { change, archive, restore } = useSpaceChanges(space.id)
  const archived = Boolean(getSpaceArchiveInfo(space))
  const rights = spaceRights(space)
  const docSort = getDocSort(space)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`Actions for ${space.name}`}
          className="flex size-9 items-center justify-center rounded-md text-sidebar-foreground/30 transition-colors hover:bg-sidebar-hover hover:text-sidebar-foreground data-[popup-open]:bg-sidebar-accent data-[popup-open]:text-sidebar-foreground sm:size-6"
          render={<button type="button" />}
        >
          <MoreVertical className="h-3.5 w-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={4} className="min-w-48">
          {newItems && <NewSubmenu>{newItems}</NewSubmenu>}
          {available && !archived && (
            <DropdownMenuItem onClick={() => setOpen("share")}>
              <Share2 className="mr-2 size-4" />
              Share
            </DropdownMenuItem>
          )}
          {personal && (
            <>
              <DropdownMenuItem onClick={personal.onTogglePin}>
                {personal.pinned ? (
                  <PinOff className="mr-2 h-4 w-4" />
                ) : (
                  <Pin className="mr-2 h-4 w-4" />
                )}
                {personal.pinned ? "Unpin" : "Pin"}
              </DropdownMenuItem>
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>
                  <FolderOpen className="mr-2 h-4 w-4" />
                  Change Group
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  <DropdownMenuItem
                    onClick={() => personal.onChangeGroup(null)}
                  >
                    <LayoutGrid className="mr-2 h-4 w-4" />
                    None
                    {!personal.groupId && (
                      <Check className="ml-auto h-3.5 w-3.5 text-primary" />
                    )}
                  </DropdownMenuItem>
                  {sortedGroups(personal.groups).map((group) => (
                    <DropdownMenuItem
                      key={group.id}
                      onClick={() => personal.onChangeGroup(group.id)}
                    >
                      <FolderOpen className="mr-2 h-4 w-4" />
                      <span className="min-w-0 truncate">{group.name}</span>
                      {personal.groupId === group.id && (
                        <Check className="ml-auto h-3.5 w-3.5 text-primary" />
                      )}
                    </DropdownMenuItem>
                  ))}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={personal.onNewGroup}>
                    <FolderPlus className="mr-2 h-4 w-4" />
                    New Group
                  </DropdownMenuItem>
                </DropdownMenuSubContent>
              </DropdownMenuSub>
              <DropdownMenuSeparator />
            </>
          )}
          {rights.manageAccess && (
            <DropdownMenuItem onClick={() => setOpen("access")}>
              <Users className="mr-2 h-4 w-4" />
              Manage Access
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={!rights.administer}
            onClick={() => setOpen("rename")}
          >
            <Pencil className="mr-2 h-4 w-4" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!rights.administer}
            onClick={() => setOpen("look")}
          >
            <Smile className="mr-2 h-4 w-4" />
            Icon and Color
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={!rights.edit}>
              <ArrowUpDown className="mr-2 h-4 w-4" />
              Sort
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              {DOC_SORT_OPTIONS.map(({ mode, label, icon: Icon }) => (
                <DropdownMenuItem
                  key={mode}
                  onClick={() =>
                    void change(
                      () => updateDocOrder(space.id, { sort: mode }),
                      "Failed to change sort order"
                    )
                  }
                >
                  <Icon className="mr-2 h-4 w-4" />
                  {label}
                  {docSort === mode && (
                    <Check className="ml-auto h-3.5 w-3.5 text-primary" />
                  )}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          {showArchived && (
            <DropdownMenuItem onClick={showArchived.onToggle}>
              <Eye className="mr-2 h-4 w-4" />
              Show Archived
              {showArchived.on && (
                <Check className="ml-auto h-3.5 w-3.5 text-primary" />
              )}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            disabled={!rights.administer}
            onClick={() => void (archived ? restore() : archive())}
          >
            {archived ? (
              <RotateCcw className="mr-2 h-4 w-4" />
            ) : (
              <Archive className="mr-2 h-4 w-4" />
            )}
            {archived ? "Restore" : "Archive"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            disabled={!rights.administer}
            onClick={() => setOpen("delete")}
          >
            <Trash className="mr-2 h-4 w-4" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <SpaceDialogHost space={space} open={open} close={() => setOpen(null)} />
    </>
  )
}
