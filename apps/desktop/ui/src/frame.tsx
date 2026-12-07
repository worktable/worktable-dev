import type { ReactNode } from "react"
import { useScrollFade } from "@worktable/ui/hooks/use-scroll-fade"
import { cn } from "@worktable/ui/lib/utils"

const enter = {
  forward: "animate-in fade-in-0 slide-in-from-right-3 duration-200",
  back: "animate-in fade-in-0 slide-in-from-left-3 duration-200",
  replace: "animate-in fade-in-0 duration-150",
} as const

/**
 * The window: a drag strip beside the traffic lights over a scrolling page.
 * Each screen gets its own scroller, so it starts at the top and its edge
 * fades are measured for its own content.
 */
export function Frame({
  screen,
  children,
  overlay,
}: {
  screen: string
  children: ReactNode
  overlay?: ReactNode
}) {
  return (
    <>
      <div
        data-tauri-drag-region
        aria-hidden="true"
        className="fixed inset-x-0 top-0 left-24 z-[1000] h-7 select-none"
      />
      <Scroller key={screen}>{children}</Scroller>
      {overlay}
    </>
  )
}

function Scroller({ children }: { children: ReactNode }) {
  const scrollRef = useScrollFade<HTMLElement>()
  return (
    <main ref={scrollRef} className="scroll-fade h-full overflow-auto">
      {children}
    </main>
  )
}

/**
 * One screen. `focused` centers a single-purpose state such as progress,
 * update and recovery; `choice` gives setup pages their wider measure.
 */
export function Page({
  children,
  layout,
  direction,
  labelledBy,
  className,
}: {
  children: ReactNode
  layout: "focused" | "choice"
  direction: keyof typeof enter
  labelledBy: string
  className?: string
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      className={cn(
        "mx-auto flex min-h-full w-full flex-col justify-center px-[clamp(28px,7vw,76px)] pt-[clamp(76px,10vh,116px)] pb-16",
        layout === "focused"
          ? "max-w-[680px] items-center text-center"
          : "max-w-[1040px]",
        enter[direction],
        className
      )}
    >
      {children}
    </section>
  )
}
