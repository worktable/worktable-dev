import { guestSpace } from "@/lib/guest-space"
import { Archive, Copy, Hash, RotateCcw, Trash } from "lucide-react"
import { toast } from "@worktable/ui/components/sonner"
import type { RecordFile } from "@worktable/types"
import type { RecordPeekActions } from "@/components/records/record-peek"
import type { PageOverflowAction } from "@/hooks/use-page-meta"
import { copyText } from "@/lib/clipboard"

/** What can be done with a whole record, for its menu. */
export function recordActions(
  record: RecordFile,
  actions: RecordPeekActions
): PageOverflowAction[] {
  const archived = Boolean(record.archive)
  const items: PageOverflowAction[] = [
    {
      id: "copy-id",
      label: "Copy Record ID",
      icon: Hash,
      onSelect: () => {
        void copyText(record.id).then(
          () => toast.success("Copied record ID"),
          () => toast.error("Couldn’t copy the record ID. Try again.")
        )
      },
    },
    {
      id: "duplicate",
      label: "Duplicate",
      icon: Copy,
      disabled: actions.readOnly,
      onSelect: () => actions.onDuplicate(record),
    },
    archived
      ? {
          id: "restore",
          label: "Restore",
          icon: RotateCcw,
          disabled: actions.readOnly,
          onSelect: () => actions.onRestore(record.id),
        }
      : {
          id: "archive",
          label: "Archive",
          icon: Archive,
          disabled: actions.readOnly,
          onSelect: () => actions.onArchive(record.id),
        },
    {
      id: "delete",
      label: "Delete",
      icon: Trash,
      tone: "destructive",
      separatorBefore: true,
      disabled: actions.readOnly,
      onSelect: () => actions.onDelete(record.id),
    },
  ]
  return guestSpace ? items.filter((item) => item.id !== "delete") : items
}
