import {
  Drawer,
  DrawerContent,
  DrawerTitle,
} from "@worktable/ui/components/drawer"
import { ArchivingRow } from "@/components/home/archiving"
import { archivingDayName, type ArchivingGroup } from "@/lib/archiving"

/** What archives this week, by day, each with Keep. */
export default function ArchivingSheet({
  groups,
  open,
  onOpenChange,
}: {
  groups: ArchivingGroup[]
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const days = [...new Set(groups.map((group) => group.day))]
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent aria-describedby={undefined}>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pt-2 pb-[max(env(safe-area-inset-bottom),1.5rem)]">
          <DrawerTitle className="mb-4 text-lg font-semibold">
            Archiving
          </DrawerTitle>
          {days.length === 0 && (
            <p className="pb-4 text-sm text-muted-foreground">
              Nothing archives this week.
            </p>
          )}
          {days.map((day) => (
            <section key={day} className="mb-4">
              <h3 className="text-[0.8125rem] font-semibold text-muted-foreground">
                {archivingDayName(day, true)}
              </h3>
              <ul className="divide-y divide-border/60">
                {groups
                  .filter((group) => group.day === day)
                  .map((group) => (
                    <ArchivingRow key={group.key} group={group} />
                  ))}
              </ul>
            </section>
          ))}
        </div>
      </DrawerContent>
    </Drawer>
  )
}
