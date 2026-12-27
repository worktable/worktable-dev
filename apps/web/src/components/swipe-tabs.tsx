import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@worktable/ui/components/tabs"
import { cn } from "@worktable/ui/lib/utils"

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
 * Tabs for a phone, side by side: a swipe moves between them and the line
 * under the names follows the finger. The names stay at the top of the page
 * while it scrolls. A tab's content mounts when it first comes into view.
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
  // Which name is lit while a finger is between pages.
  const [near, setNear] = useState(index)
  const root = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLSpanElement>(null)
  const live = useRef({ index, touching: false, moving: false, first: true })
  const change = useRef(onValueChange)
  const values = useRef(tabs)
  useLayoutEffect(() => {
    change.current = onValueChange
    values.current = tabs
  })

  const pages = () => [...(track.current?.children ?? [])] as HTMLElement[]

  /** At rest, the page is as tall as the tab it shows. */
  const rest = useCallback(() => {
    const element = track.current
    const page = pages()[live.current.index]
    if (!element || !page) return
    element.style.height = `${page.offsetHeight}px`
  }, [])

  /**
   * While pages move, the ones coming in line up with what is on screen, so
   * swiping from far down one tab shows the top of the next.
   */
  const lift = useCallback(() => {
    const element = track.current
    if (!element || live.current.moving) return
    live.current.moving = true
    const scroller = scrollerOf(element)
    const names = root.current!.firstElementChild!.getBoundingClientRect()
    const past = Math.max(0, names.bottom - element.getBoundingClientRect().top)
    element.style.height = `${Math.max(
      ...pages().map((page) => page.offsetHeight),
      past + scroller.clientHeight
    )}px`
    pages().forEach((page, position) => {
      page.style.transform =
        position === live.current.index ? "" : `translateY(${past}px)`
    })
  }, [])

  /** The pages have stopped on `next`. */
  const settle = useCallback(
    (next: number) => {
      const element = track.current
      if (!element) return
      const changed = next !== live.current.index
      live.current.moving = false
      live.current.index = next
      setNear(next)
      for (const page of pages()) page.style.transform = ""
      if (changed) {
        // The new page starts at its top, with the names where they were.
        const names = root.current!.firstElementChild!.getBoundingClientRect()
        const past = names.bottom - element.getBoundingClientRect().top
        if (past > 0) scrollerOf(element).scrollTop -= past
      }
      rest()
      const tab = values.current[next]
      if (changed && tab) change.current(tab.value)
    },
    [rest]
  )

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
      if (line.current) {
        line.current.style.transform = `translateX(${at * 100}%)`
      }
      if (Math.abs(at - live.current.index) > 0.005) lift()
      if (live.current.moving) {
        setNear(Math.round(at))
        setSeen((before) => {
          const now = [Math.floor(at + 0.005), Math.ceil(at - 0.005)]
          return now.every((page) => before.has(page))
            ? before
            : new Set([...before, ...now])
        })
      }
      arm()
    }
    const down = () => {
      live.current.touching = true
    }
    const up = (event: TouchEvent) => {
      live.current.touching = event.touches.length > 0
      arm()
    }
    element.addEventListener("scroll", onScroll, { passive: true })
    element.addEventListener("touchstart", down, { passive: true })
    element.addEventListener("touchend", up, { passive: true })
    element.addEventListener("touchcancel", up, { passive: true })
    const sizes = new ResizeObserver(() => {
      if (!live.current.moving) rest()
    })
    for (const page of pages()) sizes.observe(page)
    return () => {
      window.clearTimeout(timer)
      element.removeEventListener("scroll", onScroll)
      element.removeEventListener("touchstart", down)
      element.removeEventListener("touchend", up)
      element.removeEventListener("touchcancel", up)
      sizes.disconnect()
    }
  }, [lift, rest, settle])

  // A turned phone keeps its page.
  useEffect(() => {
    const element = track.current
    if (!element) return
    const width = new ResizeObserver(() => {
      if (live.current.moving) return
      element.scrollLeft = live.current.index * element.clientWidth
    })
    width.observe(element)
    return () => width.disconnect()
  }, [])

  // The address names the tab: on arrival it is simply there, and after
  // that the pages move to it.
  useLayoutEffect(() => {
    const element = track.current
    if (!element) return
    if (live.current.first) {
      live.current.first = false
      element.scrollLeft = index * element.clientWidth
      if (line.current) {
        line.current.style.transform = `translateX(${index * 100}%)`
      }
      rest()
      return
    }
    if (index === live.current.index) return
    show(element, index)
  }, [index, rest])

  return (
    <Tabs
      ref={root}
      value={tabs[near]?.value ?? value}
      onValueChange={(next) => {
        const to = tabs.findIndex((tab) => tab.value === next)
        if (!track.current || to === -1) return
        setSeen((before) => new Set([...before, to]))
        show(track.current, to)
      }}
      className="gap-0"
    >
      <TabsList
        variant="line"
        aria-label={label}
        className="sticky top-0 z-20 -mx-4 w-auto gap-0 border-b border-border bg-background px-4 py-0 group-data-horizontal/tabs:h-11"
      >
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab.value}
            value={tab.value}
            className="h-11 rounded-none text-[0.9375rem] after:hidden data-active:font-semibold"
          >
            {tab.label}
          </TabsTrigger>
        ))}
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-4 bottom-[-1px] h-0.5"
        >
          <span
            ref={line}
            className="block h-full rounded-full bg-primary"
            style={{ width: `${100 / tabs.length}%` }}
          />
        </span>
      </TabsList>
      <div
        ref={track}
        className="-mx-4 flex snap-x snap-mandatory scrollbar-none items-start overflow-x-auto overflow-y-hidden overscroll-x-contain"
      >
        {tabs.map((tab, position) => (
          <TabsContent
            key={tab.value}
            value={tab.value}
            keepMounted
            // Its neighbours stay laid out, so a swipe has somewhere to go.
            hidden={false}
            className={cn(
              "min-h-[60dvh] w-full flex-none snap-start snap-always px-4 pt-7",
              className
            )}
          >
            {seen.has(position) && tab.content}
          </TabsContent>
        ))}
      </div>
    </Tabs>
  )
}

function show(track: HTMLElement, index: number) {
  track.scrollTo({
    left: index * track.clientWidth,
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
  })
}
