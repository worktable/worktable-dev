import { Link } from "@tanstack/react-router"
import { ChevronRight, Clock3, Folder } from "lucide-react"
import { lazy, Suspense, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@worktable/ui/components/button"
import { toast } from "@worktable/ui/components/sonner"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { ArchivingWeek } from "@/components/home/home-cards"
import { activityQueryKeys } from "@/lib/activity"
import {
  archivingDayName,
  archivingGroups,
  type ArchivingGroup,
  type ArchivingItem,
} from "@/lib/archiving"
import { documentQueryKeys } from "@/lib/documents-queries"
import { setDocumentLifetime } from "@/lib/lifetime"
import { leave } from "@worktable/ui/lib/motion"

const ArchivingSheet = lazy(() => import("./archiving-sheet"))

/** Folders named under the week before the rest wait behind their day. */
const GROUPS = 4

/** Keeps every doc in a group, then refreshes the lists that show them. */
function useKeepGroup() {
  const queryClient = useQueryClient()
  return async (group: ArchivingGroup, row: HTMLElement | null) => {
    const paths = group.items.map((item) => item.document.path)
    let failed = 0
    // A few at a time: a folder can hold many.
    for (let index = 0; index < paths.length; index += 4) {
      const results = await Promise.allSettled(
        paths
          .slice(index, index + 4)
          .map((path) => setDocumentLifetime(group.spaceId, path, "durable"))
      )
      failed += results.filter((result) => result.status === "rejected").length
    }
    const back = failed > 0 ? undefined : await leave(row)
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: documentQueryKeys.list(group.spaceId),
        exact: true,
      }),
      queryClient.invalidateQueries({ queryKey: activityQueryKeys.all }),
    ])
    window.setTimeout(() => back?.(), 150)
    if (failed > 0) toast.error("Couldn’t keep everything. Try again.")
    else
      toast.success(
        paths.length === 1
          ? "Kept. It won’t archive."
          : "Kept. They won’t archive."
      )
  }
}

export function ArchivingRow({
  group,
  when,
}: {
  group: ArchivingGroup
  /** The day, where the list is not already split by day. */
  when?: string
}) {
  const keep = useKeepGroup()
  const [keeping, setKeeping] = useState(false)
  const row = useRef<HTMLLIElement>(null)
  const name = "min-w-0 flex-1 truncate hover:text-primary-text"
  return (
    <li
      ref={row}
      className="flex min-h-10 min-w-0 items-center gap-2.5 text-[0.8125rem]"
    >
      {group.folder ? (
        <Folder className="size-4 shrink-0 text-primary/60" />
      ) : (
        <DocumentFormatIcon
          formatId={group.items[0]!.document.format.id}
          name={group.items[0]!.document.path}
          className="size-4 shrink-0 text-muted-foreground"
        />
      )}
      {group.folder ? (
        <Link
          to="/spaces/$spaceId/folders/$"
          params={{ spaceId: group.spaceId, _splat: group.folder }}
          className={name}
        >
          {group.label}
        </Link>
      ) : (
        <Link
          to="/spaces/$spaceId/documents/$"
          params={{
            spaceId: group.spaceId,
            _splat: group.items[0]!.document.path,
          }}
          className={name}
        >
          {group.label}
        </Link>
      )}
      <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
        {when ?? (group.folder ? group.items.length : null)}
      </span>
      <Button
        size="xs"
        variant="outline"
        disabled={keeping}
        onClick={() => {
          setKeeping(true)
          void keep(group, row.current).finally(() => setKeeping(false))
        }}
      >
        Keep
      </Button>
    </li>
  )
}

/** The week's archiving beside the page: how much each day, then what. */
export function ArchivingSection({
  items,
  className,
}: {
  items: ArchivingItem[]
  className?: string
}) {
  const groups = archivingGroups(items)
  if (groups.length === 0) return null
  return (
    <ArchivingWeek items={items} className={className}>
      <ul className="mt-2.5">
        {groups.slice(0, GROUPS).map((group) => (
          <ArchivingRow
            key={group.key}
            group={group}
            when={archivingDayName(group.day)}
          />
        ))}
      </ul>
    </ArchivingWeek>
  )
}

/** On a phone: one line that opens the week's list. */
export function ArchivingLine({ items }: { items: ArchivingItem[] }) {
  const [open, setOpen] = useState(false)
  const [asked, setAsked] = useState(false)
  const groups = archivingGroups(items)
  const count = groups.reduce((sum, group) => sum + group.items.length, 0)
  if (count === 0 && !open) return null
  return (
    <>
      {count > 0 && (
        <button
          type="button"
          onClick={() => {
            setAsked(true)
            setOpen(true)
          }}
          className="flex min-h-12 w-full items-center gap-2.5 border-t border-border pt-3 text-left text-sm text-muted-foreground"
        >
          <Clock3 className="size-4 shrink-0" />
          <span className="flex-1">
            {count} {count === 1 ? "Doc archives" : "Docs archive"} this week
          </span>
          <ChevronRight className="size-4 shrink-0" />
        </button>
      )}
      {asked && (
        <Suspense fallback={null}>
          <ArchivingSheet groups={groups} open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </>
  )
}
