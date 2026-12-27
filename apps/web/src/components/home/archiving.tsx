import { Link } from "@tanstack/react-router"
import { ChevronRight, Clock3, Folder } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@worktable/ui/components/button"
import { toast } from "@worktable/ui/components/sonner"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { daysUntil, type ArchivingItem } from "@/components/home/home-cards"
import { useIsMobile } from "@/hooks/use-mobile"
import { activityQueryKeys } from "@/lib/activity"
import { documentQueryKeys } from "@/lib/documents-queries"
import { setDocumentLifetime } from "@/lib/lifetime"
import { datedSegment } from "@/lib/tree"

const ArchivingSheet = lazy(() => import("./archiving-sheet"))

/** Docs that archive on one day from one folder, or one doc on its own. */
export interface ArchivingGroup {
  key: string
  /** Days from today. */
  day: number
  spaceId: string
  label: string
  /** The folder, when more than one doc in it archives that day. */
  folder?: string
  items: ArchivingItem[]
}

/** What archives today and on the six days after, a folder at a time. */
export function archivingGroups(items: ArchivingItem[]): ArchivingGroup[] {
  const byKey = new Map<string, ArchivingItem[]>()
  for (const item of items) {
    if (!item.document.archiveOn) continue
    // One already due leaves within the hour, so it counts as today.
    const day = Math.max(0, daysUntil(item.document.archiveOn))
    if (day > 6) continue
    const slash = item.document.path.lastIndexOf("/")
    const key =
      slash === -1
        ? `${day}\n${item.spaceId}\n\n${item.document.path}`
        : `${day}\n${item.spaceId}\n${item.document.path.slice(0, slash)}`
    byKey.set(key, [...(byKey.get(key) ?? []), item])
  }
  return [...byKey]
    .map(([key, group]): ArchivingGroup => {
      const [day, spaceId, folder] = key.split("\n") as [string, string, string]
      const lead = group[0]!.document
      return {
        key,
        day: Number(day),
        spaceId,
        items: group,
        ...(group.length > 1
          ? { folder, label: datedSegment(folder.split("/").at(-1)!).label }
          : { label: lead.title }),
      }
    })
    .sort((a, b) => a.day - b.day || b.items.length - a.items.length)
}

/** Keeps every doc in a group, then refreshes the lists that show them. */
function useKeepGroup() {
  const queryClient = useQueryClient()
  return async (group: ArchivingGroup) => {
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
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: documentQueryKeys.list(group.spaceId),
        exact: true,
      }),
      queryClient.invalidateQueries({ queryKey: activityQueryKeys.all }),
    ])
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
  const name = "min-w-0 flex-1 truncate hover:text-primary-text"
  return (
    <li className="flex min-h-10 min-w-0 items-center gap-2.5 text-[0.8125rem]">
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
          void keep(group).finally(() => setKeeping(false))
        }}
      >
        Keep
      </Button>
    </li>
  )
}

/** The weekday something archives, "Today" and "Tomorrow" by name. */
export function archivingDayName(day: number, long = false): string {
  if (day === 0) return "Today"
  if (day === 1) return "Tomorrow"
  const date = new Date()
  date.setDate(date.getDate() + day)
  return date.toLocaleDateString(undefined, {
    weekday: long ? "long" : "short",
  })
}

/**
 * What archives this week, as one line. It opens the list in place, or over
 * the page on a phone.
 */
export function ArchivingLine({
  items,
  className,
}: {
  items: ArchivingItem[]
  className?: string
}) {
  const isMobile = useIsMobile()
  const [open, setOpen] = useState(false)
  const [asked, setAsked] = useState(false)
  const groups = archivingGroups(items)
  const count = groups.reduce((sum, group) => sum + group.items.length, 0)
  if (count === 0 && !(open && isMobile)) return null
  return (
    <section
      aria-label="Archiving"
      className={cn("border-t border-border pt-2", className)}
    >
      {count > 0 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setAsked(true)
            setOpen((value) => !value)
          }}
          className="flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-md text-left text-[0.8125rem] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Clock3 className="size-4 shrink-0" />
          <span className="flex-1">
            {count} {count === 1 ? "Doc archives" : "Docs archive"} this week
          </span>
          <ChevronRight
            className={cn(
              "size-4 shrink-0 transition-transform",
              open && !isMobile && "rotate-90"
            )}
          />
        </button>
      )}
      {open && !isMobile && (
        <ul>
          {groups.map((group) => (
            <ArchivingRow
              key={group.key}
              group={group}
              when={archivingDayName(group.day)}
            />
          ))}
        </ul>
      )}
      {asked && isMobile && (
        <Suspense fallback={null}>
          <ArchivingSheet groups={groups} open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </section>
  )
}
