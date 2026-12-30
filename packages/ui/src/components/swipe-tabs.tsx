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
import { useScrollFadeX } from "@worktable/ui/hooks/use-scroll-fade-x"
import { reducedMotion } from "@worktable/ui/lib/motion"
import { cn } from "@worktable/ui/lib/utils"

export interface SwipeTab {
  value: string
  label: ReactNode
  content: ReactNode
  /** The tab's name in the speed tests. */
  perf?: string
}

/** How long the row rests on a page before that page counts as chosen. */
const SETTLE_MS = 80

const scrolls = (element: Element) =>
  /auto|scroll/.test(getComputedStyle(element).overflowY)

/** What scrolls the page the tabs are on. */
function scrollerOf(element: HTMLElement): HTMLElement {
  let parent = element.parentElement
  while (parent && !scrolls(parent)) parent = parent.parentElement
  return parent ?? document.documentElement
}

/** What scrolls inside a page that scrolls by itself. */
function scrollerIn(page: HTMLElement | undefined): HTMLElement | undefined {
  return [...(page?.querySelectorAll<HTMLElement>("*") ?? [])].find(
    (element) => element.scrollHeight > element.clientHeight && scrolls(element)
  )
}

/**
 * Tabs side by side: a swipe moves between them, and the names and the line
 * under them follow the finger. A tab's content mounts when it first comes
 * into view, and stays.
 *
 * On a page, the names stay at its top while it scrolls, and each tab keeps
 * its place. With `panes`, for a panel or sheet of a set height, each tab
 * scrolls its own content under names that don't move.
 */
export function SwipeTabs({
  tabs,
  value,
  onValueChange,
  label,
  panes = false,
  actions,
  locked = false,
  className,
  pageClassName,
}: {
  tabs: SwipeTab[]
  value: string
  onValueChange: (value: string) => void
  label: string
  /** Each tab fills the height there is and scrolls by itself. */
  panes?: boolean
  /** Buttons beside the names. */
  actions?: ReactNode
  /** One thing has taken over the tab shown: no names, and no swipe. */
  locked?: boolean
  className?: string
  /** Each tab's page. */
  pageClassName?: string
}) {
  const index = Math.max(
    0,
    tabs.findIndex((tab) => tab.value === value)
  )
  const open = tabs[index]?.value ?? value
  const order = tabs.map((tab) => tab.value).join("\n")
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set([open]))
  const id = useId()
  const bar = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement | null>(null)
  const names = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const line = useRef<HTMLSpanElement>(null)
  const live = useRef({
    index,
    open: null as string | null,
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
    /** How much of the names shows, and how far they can move. */
    room: { shown: 0, most: 0 },
    /** Where a move began, and how far the names then were from their place. */
    from: { at: index, off: 0 },
  })
  const latest = useRef({ tabs, onValueChange })
  useLayoutEffect(() => {
    latest.current = { tabs, onValueChange }
  })

  const fade = useScrollFadeX<HTMLDivElement>()
  // The pinned bar draws the fade under its names. Keep the page mask off
  // them without matching the whole tab subtree on each frame of a swipe.
  useLayoutEffect(() => {
    if (panes || locked) return
    const main = bar.current?.closest<HTMLElement>("main.scroll-fade")
    if (!main) return
    main.style.setProperty("--sf-top-size", "0px")
    return () => {
      main.style.removeProperty("--sf-top-size")
    }
  }, [panes, locked])

  const stripRef = useCallback(
    (node: HTMLDivElement | null) => {
      strip.current = node
      fade(node)
    },
    [fade]
  )

  const pages = () => [...(track.current?.children ?? [])] as HTMLElement[]
  const labels = () => [
    ...(names.current?.querySelectorAll<HTMLElement>("[data-tab-label]") ?? []),
  ]
  /** The pages in the row now, by their place among the tabs. */
  const inRow = () =>
    pages().flatMap((page, position) => (page.hidden ? [] : [position]))

  /** The pages on screen, one or two, and how far it is from one to the other. */
  const view = useCallback(() => {
    const element = track.current
    const { index } = live.current
    if (!element) return { from: index, to: index, part: 0 }
    const row = inRow()
    const at = Math.min(
      Math.max(element.scrollLeft / (element.clientWidth || 1), 0),
      row.length - 1
    )
    const from = row[Math.floor(at)] ?? 0
    const to = row[Math.ceil(at)] ?? from
    return { from, to, part: at - Math.floor(at) }
  }, [])

  /** Where the row is, as a place among the tabs: 1.5 is halfway to the third. */
  const place = useCallback(() => {
    const { from, to, part } = view()
    return from + (to - from) * part
  }, [view])

  /** Every page back in the row, with `at` in view. */
  const stand = useCallback((at: number) => {
    const element = track.current
    if (!element) return
    for (const page of pages()) page.hidden = false
    element.scrollLeft = at * element.clientWidth
  }, [])

  const between = (at: number) => {
    const { places } = live.current
    const from = Math.min(Math.max(Math.floor(at), 0), places.length - 1)
    const a = places[from]
    const b = places[from + 1] ?? a
    const part = Math.min(Math.max(at - from, 0), 1)
    return a && b
      ? {
          left: a.left + (b.left - a.left) * part,
          width: a.width + (b.width - a.width) * part,
        }
      : null
  }

  /** How far the names move along to center the one at `at`. */
  const centered = (at: number) => {
    const { room } = live.current
    const name = between(at)
    if (!name) return 0
    const left = name.left + name.width / 2 - room.shown / 2
    return Math.min(Math.max(left, 0), room.most)
  }

  /** Lights the names, and moves the line, for a place between pages. */
  const paint = useCallback((at: number) => {
    const name = between(at)
    if (!name || !line.current || !strip.current) return
    const { from, goal, room } = live.current
    line.current.style.width = `${name.width}px`
    line.current.style.transform = `translateX(${name.left}px)`
    labels().forEach((element, position) => {
      const lit = Math.max(0, 1 - Math.abs(at - position))
      element.style.setProperty("--lit", `${Math.round(lit * 100)}%`)
    })
    if (room.most > 0) {
      // From where the names were left, to the new name in the middle.
      const way = Math.abs((goal ?? from.at + 1) - from.at) || 1
      const left = Math.max(0, 1 - Math.abs(at - from.at) / way)
      strip.current.scrollLeft = centered(at) + from.off * left
    }
  }, [])

  /** At rest, the row is as tall as the page it shows. */
  const rest = useCallback(() => {
    const element = track.current
    const page = pages()[live.current.index]
    if (panes || !element || !page) return
    const tall = page.offsetHeight
    if (element.offsetHeight !== tall) element.style.height = `${tall}px`
  }, [panes])

  /**
   * As pages start to move, the ones coming in line up with what is on
   * screen: where they were left, or their top when the names are not yet
   * at the top of the page.
   */
  const lift = useCallback(() => {
    const element = track.current
    const state = live.current
    if (!element || !bar.current || state.moving) return
    state.moving = true
    state.from = {
      at: state.index,
      off: (strip.current?.scrollLeft ?? 0) - centered(state.index),
    }
    if (panes) return
    state.past = Math.max(
      0,
      bar.current.getBoundingClientRect().bottom -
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
  }, [panes])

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
      if (pages().some((page) => page.hidden)) stand(next)
      if (!panes) {
        for (const page of pages()) page.style.transform = ""
        if (changed) {
          scrollerOf(element).scrollTop += (state.kept[next] ?? 0) - state.past
        }
        rest()
      }
      const tab = latest.current.tabs[next]
      if (changed && tab) latest.current.onValueChange(tab.value)
    },
    [panes, rest, stand]
  )

  /** Slides to a page. One further off comes in beside the page shown. */
  const go = useCallback(
    (to: number) => {
      const element = track.current
      const tab = latest.current.tabs[to]
      if (!element || !tab) return
      const state = live.current
      setSeen((before) =>
        before.has(tab.value) ? before : new Set([...before, tab.value])
      )
      if (state.moving) stand(place())
      else {
        lift()
        const [low, high] = [
          Math.min(state.index, to),
          Math.max(state.index, to),
        ]
        pages().forEach((page, position) => {
          page.hidden = position > low && position < high
        })
        element.scrollLeft = inRow().indexOf(state.index) * element.clientWidth
      }
      state.goal = to
      element.scrollTo({
        left: inRow().indexOf(to) * element.clientWidth,
        behavior: reducedMotion() ? "auto" : "smooth",
      })
    },
    [lift, place, stand]
  )

  useEffect(() => {
    const element = track.current
    if (!element) return
    let timer = 0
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
      if (Math.abs(at - live.current.index) > 0.005) lift()
      paint(at)
      // A finger can bring in any page beside the one it is on.
      if (live.current.moving && live.current.goal === null) {
        const { from, to, part } = view()
        const shown = [part < 0.995 ? from : to, part > 0.005 ? to : from]
        setSeen((before) => {
          const now = shown.flatMap(
            (position) => latest.current.tabs[position]?.value ?? []
          )
          return now.every((tab) => before.has(tab))
            ? before
            : new Set([...before, ...now])
        })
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
  }, [lift, order, paint, place, rest, settle, view])

  // The address, or whatever else holds the tabs, names the one shown: they
  // start on it, and move to it when it changes from outside. Tabs that come
  // or go around it don't move it.
  useLayoutEffect(() => {
    const state = live.current
    const before = state.open
    state.open = open
    if (before !== null && before !== open) {
      if (index !== state.index) go(index)
    } else if (index !== state.index) {
      state.index = index
      stand(index)
    }
  }, [go, index, open, stand])

  // The names move when the phone turns or their font arrives; a turned
  // phone keeps its page. The observer also reports the first sizes, after
  // the browser's own layout and before it paints. Reading them here would
  // lay out the whole page while it is still mounting.
  useLayoutEffect(() => {
    const element = track.current
    const row = names.current
    if (!element || !row) return
    const measure = () => {
      const state = live.current
      const left = row.getBoundingClientRect().left
      state.places = labels().map((name) => {
        const box = name.getBoundingClientRect()
        return { left: box.left - left, width: box.width }
      })
      const shown = strip.current?.clientWidth ?? 0
      state.room = { shown, most: Math.max(0, row.offsetWidth - shown) }
      if (state.moving) return
      element.scrollLeft = state.index * element.clientWidth
      state.from = { at: state.index, off: 0 }
      paint(state.index)
    }
    const sizes = new ResizeObserver(measure)
    sizes.observe(element)
    for (const name of labels()) sizes.observe(name)
    return () => sizes.disconnect()
  }, [order, paint])

  return (
    <div
      className={cn(
        "flex flex-col",
        panes && "h-full min-h-0 flex-1",
        className
      )}
    >
      <div
        ref={bar}
        data-sticky-tabs={!panes && !locked ? "" : undefined}
        className={cn(
          "flex h-11 shrink-0 items-center",
          panes ? "pe-3" : "sticky top-0 z-20 -mx-4 bg-background",
          locked && "hidden"
        )}
      >
        <div
          ref={stripRef}
          className="scroll-fade-x min-w-0 flex-1 scrollbar-none overflow-x-auto overflow-y-hidden"
        >
          {/* Not the kit's own tabs: they check on their names as they mount,
              which lays out the whole page once more before it shows. */}
          <div
            ref={names}
            role="tablist"
            aria-label={label}
            onKeyDown={(event) => {
              const all = [
                ...event.currentTarget.querySelectorAll<HTMLElement>(
                  "[role=tab]"
                ),
              ]
              const at = all.indexOf(event.target as HTMLElement)
              const to = {
                ArrowLeft: (at - 1 + all.length) % all.length,
                ArrowRight: (at + 1) % all.length,
                Home: 0,
                End: all.length - 1,
              }[event.key]
              if (at === -1 || to === undefined) return
              if (event.ctrlKey || event.metaKey || event.altKey) return
              event.preventDefault()
              all[to]?.focus()
            }}
            className={cn(
              "relative inline-flex h-11 w-max min-w-full items-center",
              panes ? "px-2" : "justify-center px-4"
            )}
          >
            {tabs.map((tab, position) => (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={position === index}
                tabIndex={position === index ? 0 : -1}
                id={`${id}-tab-${tab.value}`}
                aria-controls={`${id}-page-${tab.value}`}
                data-perf={tab.perf}
                // The tab already open goes back to its top, or to itself
                // while another is on its way in.
                onClick={() => {
                  const state = live.current
                  if (position !== state.index || state.moving)
                    return go(position)
                  const scroller = panes
                    ? scrollerIn(pages()[position])
                    : scrollerOf(bar.current!)
                  scroller?.scrollTo({
                    top: 0,
                    behavior: reducedMotion() ? "auto" : "smooth",
                  })
                }}
                className={cn(
                  "inline-flex h-11 items-center justify-center border border-transparent px-1.5 text-[0.9375rem] font-medium whitespace-nowrap outline-none [-webkit-tap-highlight-color:transparent] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset",
                  !panes && "flex-1"
                )}
              >
                <span
                  data-tab-label
                  className="inline-flex items-center gap-1.5 px-1 text-[color-mix(in_oklch,var(--foreground)_var(--lit),var(--muted-foreground))]"
                  style={
                    {
                      "--lit": position === index ? "100%" : "0%",
                    } as CSSProperties
                  }
                >
                  {tab.label}
                </span>
              </button>
            ))}
            <span
              ref={line}
              aria-hidden
              className="pointer-events-none absolute bottom-0 left-0 h-0.5 rounded-full bg-primary"
            />
          </div>
        </div>
        {actions && (
          <div className="flex shrink-0 items-center gap-1">{actions}</div>
        )}
      </div>
      <div
        ref={track}
        className={cn(
          "flex snap-x snap-mandatory scrollbar-none overflow-x-auto overflow-y-hidden overscroll-x-contain",
          panes ? "min-h-0 flex-1" : "-mx-4 items-start",
          locked && "overflow-x-hidden"
        )}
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
              "w-full flex-none snap-start snap-always text-sm",
              panes ? "min-h-0 overflow-hidden" : "min-h-[60dvh] px-4 pt-7",
              pageClassName
            )}
          >
            {seen.has(tab.value) && tab.content}
          </div>
        ))}
      </div>
    </div>
  )
}
