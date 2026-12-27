import { ChevronLeft, ChevronRight } from "lucide-react"
import { useCallback, useRef, type ReactNode } from "react"
import { cn } from "@worktable/ui/lib/utils"
import { useScrollFadeX } from "@worktable/ui/hooks/use-scroll-fade-x"

const arrowClass =
  "pointer-events-none absolute top-1/2 flex size-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border border-card-border bg-card text-muted-foreground opacity-0 shadow-sm transition-opacity duration-200 hover:text-foreground"

/**
 * Items in one sideways row. An edge with more past it fades, in place of a
 * scroll bar. A pointer that can hover also gets an arrow there, since a
 * mouse cannot scroll sideways.
 */
export function FadeRow({
  bleed = false,
  className,
  children,
}: {
  /** Runs to both edges of a phone's page. */
  bleed?: boolean
  /** The row's own classes, such as its items' width. */
  className?: string
  children: ReactNode
}) {
  const row = useRef<HTMLDivElement | null>(null)
  const fade = useScrollFadeX<HTMLDivElement>(2)
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      row.current = node
      fade(node)
    },
    [fade]
  )
  const turn = (direction: 1 | -1) =>
    row.current?.scrollBy({
      left: direction * row.current.clientWidth * 0.8,
      behavior: "smooth",
    })
  return (
    <div className={cn("group/fade relative min-w-0", bleed && "-mx-4")}>
      <div
        ref={ref}
        // A row with more to show keeps its own swipes; one without lets
        // them through to what holds it.
        className={cn(
          "fade-row -my-1 snap-x scrollbar-none overflow-x-auto py-1 data-[scroll-left]:overscroll-x-contain data-[scroll-right]:overscroll-x-contain",
          bleed && "scroll-px-4"
        )}
      >
        <div
          className={cn(
            "flex w-max gap-3 [&>*]:shrink-0 [&>*]:snap-start",
            bleed && "px-4",
            className
          )}
        >
          {children}
        </div>
      </div>
      {/* Tab already walks the items themselves. */}
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        onClick={() => turn(-1)}
        className={cn(
          arrowClass,
          "left-1 [@media(hover:hover)]:group-has-[[data-scroll-left]]/fade:group-hover/fade:pointer-events-auto [@media(hover:hover)]:group-has-[[data-scroll-left]]/fade:group-hover/fade:opacity-100"
        )}
      >
        <ChevronLeft className="size-4" />
      </button>
      <button
        type="button"
        aria-hidden
        tabIndex={-1}
        onClick={() => turn(1)}
        className={cn(
          arrowClass,
          "right-1 [@media(hover:hover)]:group-has-[[data-scroll-right]]/fade:group-hover/fade:pointer-events-auto [@media(hover:hover)]:group-has-[[data-scroll-right]]/fade:group-hover/fade:opacity-100"
        )}
      >
        <ChevronRight className="size-4" />
      </button>
    </div>
  )
}
