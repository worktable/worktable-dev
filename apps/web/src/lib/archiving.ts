import type { DocumentSummary } from "@worktable/types"
import { datedSegment } from "@/lib/tree"

/** Local midnight `offset` days from today. */
export function dayFromToday(offset: number): Date {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() + offset)
  return date
}

export interface ArchivingItem {
  spaceId: string
  spaceName?: string
  document: Pick<DocumentSummary, "path" | "title" | "format" | "archiveOn">
}

/** Calendar days from today to a date, in the reader's time zone. */
export function daysUntil(iso: string): number {
  const date = new Date(iso)
  date.setHours(0, 0, 0, 0)
  return Math.round((date.getTime() - dayFromToday(0).getTime()) / 86_400_000)
}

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
