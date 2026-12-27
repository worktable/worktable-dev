import { lazy, Suspense, useState, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import type { ActivityActor, DocumentSummary } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
} from "@worktable/ui/components/collapsible"
import { cn } from "@worktable/ui/lib/utils"
import { HelpIcon } from "@/components/help/help"
import { useActorName } from "@/lib/queries"

/** Names a part of Home or Space Home; everything under it is smaller. */
export const sectionHeading =
  "text-[1.0625rem] leading-6 font-semibold text-foreground"

// A day's docs with Keep, loaded when a day is first pointed at or opened,
// so Home does not carry the list and its popover for everyone.
const ArchivingDay = lazy(() => import("./archiving-day"))

/** Opens the rest of a list in place, and folds it again. */
export function MoreButton({
  count,
  open,
  onToggle,
  className,
}: {
  count: number
  open: boolean
  onToggle: () => void
  className?: string
}) {
  return (
    <Button
      variant="outline"
      size="xs"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "rounded-full px-3 tabular-nums [-webkit-tap-highlight-color:transparent] active:bg-surface-hover",
        className
      )}
    >
      {open ? "Show Less" : `${count} More`}
      <ChevronDown
        className={cn(
          "text-muted-foreground transition-transform duration-250",
          open && "rotate-180"
        )}
      />
    </Button>
  )
}

/** The rest of a list, which slides open and shut. */
export function Reveal({
  open,
  className,
  children,
}: {
  open: boolean
  /** The panel's own, such as room at its sides for its rows' hover. */
  className?: string
  children: ReactNode
}) {
  return (
    <Collapsible open={open}>
      <CollapsibleContent className={className}>{children}</CollapsibleContent>
    </Collapsible>
  )
}

// ── Two weeks at a glance ──────────────────────────────────

const LEVELS = [
  "bg-[color-mix(in_oklch,var(--foreground)_5%,transparent)]",
  "bg-[color-mix(in_oklch,var(--foreground)_15%,transparent)]",
  "bg-[color-mix(in_oklch,var(--foreground)_30%,transparent)]",
  "bg-[color-mix(in_oklch,var(--foreground)_50%,transparent)]",
  "bg-[color-mix(in_oklch,var(--foreground)_76%,transparent)]",
] as const

function level(count: number): number {
  if (count <= 0) return 0
  if (count <= 2) return 1
  if (count <= 5) return 2
  if (count <= 12) return 3
  return 4
}

/** Local midnight `offset` days from today. */
function dayFromToday(offset: number): Date {
  const date = new Date()
  date.setHours(0, 0, 0, 0)
  date.setDate(date.getDate() + offset)
  return date
}

function dayName(date: Date, today: boolean): string {
  return today
    ? "Today"
    : date.toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
      })
}

/** A small label over the thing the pointer is on. */
const tipClass =
  "pointer-events-none absolute z-20 flex flex-col gap-0.5 rounded-md bg-foreground px-2.5 py-1.5 text-xs leading-4 whitespace-nowrap text-background"

/** Shows `label` over its child while the pointer is on it. */
export function Tip({
  label,
  align = "center",
  children,
}: {
  label: string
  /** `start` keeps the label inside a card's left edge. */
  align?: "center" | "start"
  children: ReactNode
}) {
  return (
    <span className="group/tip relative flex">
      {children}
      <span
        role="tooltip"
        className={cn(
          tipClass,
          // It eases in rather than appearing at once.
          "invisible bottom-full mb-2 translate-y-1 opacity-0 transition-[opacity,translate,visibility] duration-150 ease-out group-hover/tip:visible group-hover/tip:translate-y-0 group-hover/tip:opacity-100",
          align === "start" ? "-left-1" : "left-1/2 -translate-x-1/2"
        )}
      >
        {label}
      </span>
    </span>
  )
}

/**
 * Docs touched on each of the last days, oldest first; the last is today.
 * Pointing at a day says which day, how much, and who.
 */
export function Tracker({
  days,
  who,
  className,
}: {
  days: number[]
  who?: ActivityActor[][]
  /** Its width; the squares fill it. */
  className?: string
}) {
  const nameOf = useActorName()
  const [hovered, setHovered] = useState<number | null>(null)
  const count = hovered === null ? 0 : (days[hovered] ?? 0)
  const names =
    hovered === null ? [] : (who?.[hovered] ?? []).map((actor) => nameOf(actor))
  return (
    <span
      className={cn("relative grid gap-[3px]", className)}
      style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
      onPointerLeave={() => setHovered(null)}
    >
      {days.map((dayCount, index) => (
        <span
          key={index}
          onPointerEnter={() => setHovered(index)}
          className={cn("aspect-square rounded-[3px]", LEVELS[level(dayCount)])}
        />
      ))}
      {hovered !== null && (
        <span
          role="tooltip"
          className={cn(
            tipClass,
            // Under the row, so the place's name stays readable. It fades in
            // once, then glides along the row with the pointer.
            "top-full mt-2 animate-in transition-[left,translate] duration-150 ease-out fade-in-0"
          )}
          // Its own anchor moves with the day, so it stays inside the card
          // at either end of the row.
          style={{
            left: `${((hovered + 0.5) / days.length) * 100}%`,
            translate: `${-((hovered + 0.5) / days.length) * 100}% 0`,
          }}
        >
          <span className="opacity-70">
            {dayName(
              dayFromToday(hovered - (days.length - 1)),
              hovered === days.length - 1
            )}
          </span>
          {count > 0 && (
            <span>
              <span className="font-medium">
                {count} {count === 1 ? "doc" : "docs"}
              </span>
              {names.length > 0 && ` · ${names.join(", ")}`}
            </span>
          )}
        </span>
      )}
    </span>
  )
}

// ── Archiving ──────────────────────────────────────────────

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

/**
 * How many temporary docs archive today and on each of the six days after.
 * A day with docs opens them, with Keep.
 */
export function ArchivingWeek({
  items,
  className,
  children,
}: {
  items: ArchivingItem[]
  className?: string
  /** What archives, listed under the days. */
  children?: ReactNode
}) {
  const days = Array.from({ length: 7 }, (_, index) => ({
    date: dayFromToday(index),
    items: [] as ArchivingItem[],
  }))
  for (const item of items) {
    if (!item.document.archiveOn) continue
    // Docs archive within the hour of coming due, so one already due leaves
    // today.
    days[Math.max(0, daysUntil(item.document.archiveOn))]?.items.push(item)
  }
  const [open, setOpen] = useState<{
    time: number
    anchor: HTMLElement
  } | null>(null)
  if (days.every((day) => day.items.length === 0)) return null
  return (
    <section aria-labelledby="archiving-heading" className={className}>
      <h2
        id="archiving-heading"
        className={cn(sectionHeading, "mb-2.5 flex items-center gap-1.5")}
      >
        Archiving
        <HelpIcon
          entry="archiving"
          label="About Archiving"
          className="-my-1.5"
        />
      </h2>
      <div className="flex gap-1.5">
        {days.map((day, index) => {
          const count = day.items.length
          const label = dayName(day.date, index === 0)
          const cell = cn(
            "flex size-7 items-center justify-center rounded-md text-[0.72rem] font-medium tabular-nums",
            count === 0
              ? LEVELS[0]
              : count > 4
                ? cn(LEVELS[2], "text-foreground")
                : cn(LEVELS[1], "text-foreground")
          )
          return (
            <div
              key={day.date.getTime()}
              className="flex flex-col items-center gap-1.5"
            >
              {count === 0 ? (
                <Tip label={label}>
                  <span className={cell} />
                </Tip>
              ) : (
                <Tip
                  label={`${label} · ${count} ${count === 1 ? "doc" : "docs"}`}
                >
                  <button
                    type="button"
                    aria-label={`${label}: ${count} archiving`}
                    aria-expanded={open?.time === day.date.getTime()}
                    // The list loads when a day is first pointed at or opened.
                    onPointerEnter={() => void import("./archiving-day")}
                    onClick={(event) =>
                      setOpen({
                        time: day.date.getTime(),
                        anchor: event.currentTarget,
                      })
                    }
                    className={cn(
                      cell,
                      "cursor-pointer outline-1 outline-offset-1 outline-transparent transition-[outline-color] duration-200 ease-out hover:outline-foreground/30 focus-visible:outline-2 focus-visible:outline-ring aria-expanded:outline-foreground/40"
                    )}
                  >
                    {count}
                  </button>
                </Tip>
              )}
              {open?.time === day.date.getTime() && (
                <Suspense fallback={null}>
                  <ArchivingDay
                    label={label}
                    items={day.items}
                    anchor={open.anchor}
                    onClose={() => setOpen(null)}
                  />
                </Suspense>
              )}
              <span className="text-[0.66rem] leading-none text-muted-foreground">
                {day.date.toLocaleDateString(undefined, { weekday: "narrow" })}
              </span>
            </div>
          )
        })}
      </div>
      {children}
    </section>
  )
}
