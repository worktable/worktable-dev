import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react"
import { Tabs, TabsList, TabsTrigger } from "@worktable/ui/components/tabs"
import { cn } from "@worktable/ui/lib/utils"
import { reducedMotion } from "@/lib/motion"

export interface SwipeTab {
  value: string
  label: string
  content: ReactNode
}

/** How long the row rests on a page before that page counts as chosen. */
const SETTLE_MS = 80

/** What scrolls the page the tabs are on. */
function scrollerOf(element: HTMLElement): HTMLElement {
  let parent = element.parentElement
  while (parent) {
    if (/auto|scroll/.test(getComputedStyle(parent).overflowY)) return parent
    parent = parent.parentElement
  }
  return document.documentElement
}

/**
 * Tabs for a phone, side by side: a swipe moves between them, and the names
 * and the line under them follow the finger. The names stay at the top of
 * the page while it scrolls, and each page keeps its place. A tab's content
 * mounts when it first comes into view.
 */
export function SwipeTabs({
  tabs,
  value,
  onValueChange,
  label,
  className,
}: {
  tabs: SwipeTab[]
  value: string
  onValueChange: (value: string) => void
  label: string
  /** Each page's own classes. */
  className?: string
}) {
  const index = Math.max(
    0,
    tabs.findIndex((tab) => tab.value === value)
  )
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set([index]))
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const names = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLSpanElement>(null)
  const live = useRef({
    index,
    first: true,
    touching: false,
    moving: false,
    /** The page a tap is on its way to. */
    goal: null as number | null,
    /** How far the page has scrolled past the names, as a move starts. */
    past: 0,
    /** How far down each page was left. */
    kept: [] as number[],
    /** Where each name sits in the row. */
    places: [] as { left: number; width: number }[],
  })
  const latest = useRef({ tabs, onValueChange })
  useLayoutEffect(() => {
    latest.current = { tabs, onValueChange }
  })

  const pages = () => [...(track.current?.children ?? [])] as HTMLElement[]
  const labels = () => [
    ...(names.current?.querySelectorAll<HTMLElement>("[data-tab-label]") ?? []),
  ]

  /** Lights the names, and moves the line, for a place between pages. */
  const paint = useCallback((at: number) => {
    const { places } = live.current
    const from = Math.min(Math.max(Math.floor(at), 0), places.length - 1)
    const a = places[from]
    if (!a || !line.current) return
    const b = places[from + 1] ?? a
    const part = Math.min(Math.max(at - from, 0), 1)
    line.current.style.width = `${a.width + (b.width - a.width) * part}px`
    line.current.style.transform = `translateX(${a.left + (b.left - a.left) * part}px)`
    labels().forEach((name, position) => {
      const lit = Math.max(0, 1 - Math.abs(at - position))
      name.style.setProperty("--lit", `${Math.round(lit * 100)}%`)
    })
  }, [])

  /** At rest, the row is as tall as the page it shows. */
  const rest = useCallback(() => {
    const page = pages()[live.current.index]
    if (track.current && page) {
      track.current.style.height = `${page.offsetHeight}px`
    }
  }, [])

  /**
   * As pages start to move, the ones coming in line up with what is on
   * screen: where they were left, or their top when the names are not yet
   * at the top of the page.
   */
  const lift = useCallback(() => {
    const element = track.current
    if (!element || !names.current || live.current.moving) return
    const state = live.current
    state.moving = true
    state.past = Math.max(
      0,
      names.current.getBoundingClientRect().bottom -
        element.getBoundingClientRect().top
    )
    if (state.past === 0) state.kept = []
    state.kept[state.index] = state.past
    const down = pages().map((_, position) =>
      position === state.index ? 0 : state.past - (state.kept[position] ?? 0)
    )
    element.style.height = `${Math.max(
      state.past + scrollerOf(element).clientHeight,
      ...pages().map((page, position) => page.offsetHeight + down[position]!)
    )}px`
    pages().forEach((page, position) => {
      page.style.transform = down[position]
        ? `translateY(${down[position]}px)`
        : ""
    })
  }, [])

  /** The pages have stopped on `next`. */
  const settle = useCallback(
    (next: number) => {
      const element = track.current
      if (!element) return
      const state = live.current
      const changed = next !== state.index
      state.moving = false
      state.goal = null
      state.index = next
      for (const page of pages()) page.style.transform = ""
      if (changed) {
        scrollerOf(element).scrollTop += (state.kept[next] ?? 0) - state.past
      }
      rest()
      const tab = latest.current.tabs[next]
      if (changed && tab) latest.current.onValueChange(tab.value)
    },
    [rest]
  )

  const go = useCallback((to: number) => {
    const element = track.current
    if (!element) return
    live.current.goal = to
    setSeen((before) => (before.has(to) ? before : new Set([...before, to])))
    element.scrollTo({
      left: to * element.clientWidth,
      behavior: reducedMotion() ? "auto" : "smooth",
    })
  }, [])

  useEffect(() => {
    const element = track.current
    if (!element) return
    let timer = 0
    const place = () => element.scrollLeft / (element.clientWidth || 1)
    const arm = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        const at = place()
        if (live.current.touching || !live.current.moving) return
        if (Math.abs(at - Math.round(at)) < 0.02) settle(Math.round(at))
      }, SETTLE_MS)
    }
    const onScroll = () => {
      const at = place()
      paint(at)
      if (Math.abs(at - live.current.index) > 0.005) lift()
      if (live.current.moving) {
        // A tap passes over the pages between without filling them.
        if (live.current.goal === null) {
          setSeen((before) => {
            const now = [Math.floor(at + 0.005), Math.ceil(at - 0.005)].filter(
              (page) => page >= 0 && page < latest.current.tabs.length
            )
            return now.every((page) => before.has(page))
              ? before
              : new Set([...before, ...now])
          })
        }
      }
      arm()
    }
    const down = () => {
      live.current.touching = true
      live.current.goal = null
    }
    const up = (event: TouchEvent) => {
      live.current.touching = event.touches.length > 0
      arm()
    }
    element.addEventListener("scroll", onScroll, { passive: true })
    element.addEventListener("touchstart", down, { passive: true })
    element.addEventListener("touchend", up, { passive: true })
    element.addEventListener("touchcancel", up, { passive: true })
    const heights = new ResizeObserver(() => {
      if (!live.current.moving) rest()
    })
    for (const page of pages()) heights.observe(page)
    return () => {
      window.clearTimeout(timer)
      element.removeEventListener("scroll", onScroll)
      element.removeEventListener("touchstart", down)
      element.removeEventListener("touchend", up)
      element.removeEventListener("touchcancel", up)
      heights.disconnect()
    }
  }, [lift, paint, rest, settle])

  // The names move when the phone turns or their font arrives; a turned
  // phone keeps its page.
  useLayoutEffect(() => {
    const element = track.current
    const row = names.current
    if (!element || !row) return
    const measure = () => {
      const left = row.getBoundingClientRect().left
      live.current.places = labels().map((name) => {
        const box = name.getBoundingClientRect()
        return { left: box.left - left, width: box.width }
      })
      if (live.current.moving) return
      element.scrollLeft = live.current.index * element.clientWidth
      paint(live.current.index)
    }
    measure()
    const sizes = new ResizeObserver(measure)
    sizes.observe(element)
    for (const name of labels()) sizes.observe(name)
    return () => sizes.disconnect()
  }, [paint])

  // The address names the tab: the pages start on it, and move to it when
  // it changes from outside.
  useLayoutEffect(() => {
    if (live.current.first) {
      live.current.first = false
      rest()
    } else if (index !== live.current.index) go(index)
  }, [go, index, rest])

  return (
    <Tabs
      ref={root}
      value={tabs[index]?.value ?? value}
      onValueChange={(next) => {
        const to = tabs.findIndex((tab) => tab.value === next)
        if (to !== -1) go(to)
      }}
      className="gap-0"
    >
      <TabsList
        ref={names}
        variant="line"
        aria-label={label}
        className="sticky top-0 z-20 -mx-4 w-auto gap-0 border-b border-border bg-background px-4 py-0 group-data-horizontal/tabs:h-11"
      >
        {tabs.map((tab, position) => (
          <TabsTrigger
            key={tab.value}
            value={tab.value}
            id={`${id}-tab-${tab.value}`}
            aria-controls={`${id}-page-${tab.value}`}
            // The tab already open goes back to its top.
            onClick={() => {
              if (position !== live.current.index || live.current.moving) return
              scrollerOf(names.current!).scrollTo({
                top: 0,
                behavior: reducedMotion() ? "auto" : "smooth",
              })
            }}
            className="h-11 rounded-none text-[0.9375rem] [-webkit-tap-highlight-color:transparent] after:hidden"
          >
            <span
              data-tab-label
              className="px-1 text-[color-mix(in_oklch,var(--foreground)_var(--lit),var(--muted-foreground))]"
              style={
                { "--lit": position === index ? "100%" : "0%" } as CSSProperties
              }
            >
              {tab.label}
            </span>
          </TabsTrigger>
        ))}
        <span
          ref={line}
          aria-hidden
          className="pointer-events-none absolute bottom-[-1px] left-0 h-0.5 rounded-full bg-primary"
        />
      </TabsList>
      <div
        ref={track}
        className="-mx-4 flex snap-x snap-mandatory scrollbar-none items-start overflow-x-auto overflow-y-hidden overscroll-x-contain"
      >
        {tabs.map((tab, position) => (
          // Not the kit's own panel: it marks both pages as they change, which
          // restyles everything on them in the middle of a swipe.
          <div
            key={tab.value}
            role="tabpanel"
            id={`${id}-page-${tab.value}`}
            aria-labelledby={`${id}-tab-${tab.value}`}
            inert={position !== index}
            className={cn(
              "min-h-[60dvh] w-full flex-none snap-start snap-always px-4 pt-7 text-sm",
              className
            )}
          >
            {seen.has(position) && tab.content}
          </div>
        ))}
      </div>
    </Tabs>
  )
}
