import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react"
import { reducedMotion } from "@worktable/ui/lib/motion"

const SLIDE_MS = 200
/** How far a finger goes before it is clear where it is going. */
const SLOP = 10
/** The browser's own way back starts at the edge. */
const EDGE = 18

type Touch = {
  id: number
  x: number
  y: number
  way: "across" | "down" | null
  moved: number
  last: number
  at: number
  /** When it began to move, and how fast it goes. */
  since: number
  speed: number
}

/**
 * Things to go through one at a time, on a touch screen: a swipe brings in
 * the one beside it, under the finger. For a list that changes while it is
 * open; for views of one thing there is `SwipeTabs`.
 *
 * `handlers` go on what the finger is on, with `touch-action: pan-y` or none,
 * and `track` on what moves in it. While `moving`, put what is on either side
 * beside it, a `gap` away.
 */
export function useSwipe({
  at,
  previous,
  next,
  gap = 0,
  can,
  pulled,
}: {
  /** What is in view. Once it changes, the track stands still again. */
  at: string
  previous?: () => void
  next?: () => void
  gap?: number
  /** Whether a touch that starts here may move it. */
  can?: (target: Element) => boolean
  /** Pulled down and let go. */
  pulled?: () => void
}) {
  const track = useRef<HTMLDivElement>(null)
  const touch = useRef<Touch | null>(null)
  const sliding = useRef<{ timer: number; then: () => void } | null>(null)
  const [movingAt, setMovingAt] = useState<string>()

  const stand = useCallback(() => {
    if (sliding.current) window.clearTimeout(sliding.current.timer)
    sliding.current = null
    if (!track.current) return
    track.current.style.transition = ""
    track.current.style.transform = ""
  }, [])
  useLayoutEffect(() => stand, [at, stand])

  const put = (way: Touch["way"], by: number) => {
    if (track.current)
      track.current.style.transform =
        way === "down" ? `translateY(${by}px)` : `translateX(${by}px)`
  }
  const slide = (way: Touch["way"], to: number, then: () => void) => {
    if (track.current && !reducedMotion()) {
      track.current.style.transition = `transform ${SLIDE_MS}ms cubic-bezier(0.33, 1, 0.68, 1)`
      put(way, to)
      sliding.current = { timer: window.setTimeout(then, SLIDE_MS), then }
    } else then()
  }
  const back = (way: Touch["way"]) =>
    slide(way, 0, () => {
      stand()
      setMovingAt(undefined)
    })

  const end = (event: PointerEvent, taken: boolean) => {
    const state = touch.current
    if (!state || state.id !== event.pointerId) return
    touch.current = null
    const { way, moved, speed } = state
    if (!way) return
    // The last move alone says little on a busy phone.
    const quick =
      event.timeStamp - state.at < 120 &&
      Math.max(
        Math.abs(speed),
        speed * moved > 0 ? Math.abs(moved) / (state.at - state.since || 1) : 0
      ) > 0.3
    if (way === "down")
      return !taken && moved > 0 && (quick ? speed > 0 : moved > 90)
        ? pulled?.()
        : back(way)
    const width = event.currentTarget.clientWidth
    const go = moved > 0 ? previous : next
    const onward = quick ? speed > 0 === moved > 0 : Math.abs(moved) > width / 4
    if (taken || !go || !onward) return back(way)
    slide(way, Math.sign(moved) * (width + gap), () => {
      go()
      // Where that led nowhere, what was in view comes back.
      sliding.current = {
        timer: window.setTimeout(() => {
          stand()
          setMovingAt(undefined)
        }, 1000),
        then: () => {},
      }
    })
  }

  return {
    track,
    moving: movingAt === at,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLElement>) => {
        if (event.pointerType === "mouse") return
        // React also tells of touches in a dialog that was opened from here.
        if (!event.currentTarget.contains(event.target as Node)) return
        if (!event.isPrimary) {
          // A second finger zooms.
          const way = touch.current?.way
          touch.current = null
          if (way) back(way)
          return
        }
        // Quicker than the slide: that one is done, and this one goes on.
        const { current } = sliding
        if (current) {
          window.clearTimeout(current.timer)
          current.then()
        }
        const { clientX: x, clientY: y } = event
        if (x < EDGE || x > window.innerWidth - EDGE) return
        if (can && !can(event.target as Element)) return
        touch.current = {
          id: event.pointerId,
          x,
          y,
          way: null,
          moved: 0,
          last: 0,
          at: event.timeStamp,
          since: event.timeStamp,
          speed: 0,
        }
      },
      onPointerMove: (event: PointerEvent<HTMLElement>) => {
        const state = touch.current
        if (!state || state.id !== event.pointerId) return
        const across = event.clientX - state.x
        const down = event.clientY - state.y
        if (!state.way) {
          if (
            Math.abs(across) > SLOP &&
            Math.abs(across) > Math.abs(down) * 1.4
          )
            state.way = "across"
          else if (pulled && down > SLOP && down > Math.abs(across))
            state.way = "down"
          else {
            if (Math.abs(down) > SLOP) touch.current = null
            return
          }
          // From where it was clear, so that nothing jumps. A busy phone tells
          // of it only once the finger is well on its way.
          state.x += Math.sign(across) * SLOP
          state.y += SLOP
        }
        if (state.way === "across" && movingAt !== at) setMovingAt(at)
        const by =
          state.way === "across"
            ? event.clientX - state.x
            : event.clientY - state.y
        if (event.timeStamp > state.at)
          state.speed = (by - state.last) / (event.timeStamp - state.at)
        state.last = by
        state.at = event.timeStamp
        // There is nothing that way: it gives a little and comes back.
        const free = state.way === "down" ? by > 0 : by > 0 ? previous : next
        state.moved = free ? by : by / 4
        put(state.way, state.moved)
      },
      onPointerUp: (event: PointerEvent<HTMLElement>) => end(event, false),
      onPointerCancel: (event: PointerEvent<HTMLElement>) => end(event, true),
    },
  }
}
