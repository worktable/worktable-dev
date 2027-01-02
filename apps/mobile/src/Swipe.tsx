import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import { Animated, Platform, useWindowDimensions, View } from "react-native"
import { Covered, useCovers } from "./covered"
import { layout } from "./layout"
import { ease, useStill } from "./motion"

// A finger on something that scrolls sideways by itself.
let elsewhere = false
/** For what scrolls sideways inside a `Swipe`, so its swipe stays its own. */
export const ownSwipe: Pick<
  ComponentProps<typeof View>,
  "onTouchStart" | "onTouchEnd" | "onTouchCancel"
> = {
  onTouchStart: () => {
    elsewhere = true
  },
  onTouchEnd: () => {
    elsewhere = false
  },
  onTouchCancel: () => {
    elsewhere = false
  },
}

/**
 * For what does nothing with a touch, in a Modal: that takes what nothing in it
 * does, and a `Swipe` in there then never hears of it. Goes inside what
 * scrolls, never around it, which would stop it.
 */
export const takesTouch: Pick<
  ComponentProps<typeof View>,
  "onStartShouldSetResponder"
> = { onStartShouldSetResponder: () => true }

// Something that scrolls takes a touch after this far itself: before that on
// an iPhone, where it would keep it, and after it on Android.
const slop = Platform.OS === "ios" ? 8 : 14

/** When the finger did it. A busy phone tells of it late. */
const when = ({ timestamp }: { timestamp?: number }) => timestamp || Date.now()

type Seat = {
  at: string
  /** Its place in the row. It keeps it, so going on moves nothing in sight. */
  place: number
  previous?: string
  next?: string
  /** On its way out. */
  leaving?: { key: string; place: number }
}

/**
 * Things to go through one at a time: a swipe brings in the one beside it,
 * under the finger, and so does anything else that changes `at`. For a list
 * that changes while it is open; for views of one thing there is `SwipeTabs`.
 */
export function Swipe({
  at,
  previous,
  next,
  go,
  locked = false,
  gap = 0,
  page,
}: {
  at: string
  previous?: string
  next?: string
  go: (key: string) => void
  /** Another gesture or the keyboard has the page. */
  locked?: boolean
  /** Kept between one and the next while they move. */
  gap?: number
  /** Also asked for one that has just gone, until it is out of sight. */
  page: (key: string) => ReactNode
}) {
  const width = useWindowDimensions().width + gap
  const still = useStill()
  const covers = useCovers()
  // Where the row is, in places: 1.5 is halfway to the one after the first.
  const [x] = useState(() => new Animated.Value(0))
  // Those beside it are made once this one has settled.
  const [near, bringNear] = useState(false)
  const [kept, keep] = useState<Seat>({ at, place: 0, previous, next })
  let seat = kept
  if (kept.at !== at) {
    // One that comes back wasn't beside the last, but the last is beside it.
    const way =
      at === kept.previous || next === kept.at
        ? -1
        : at === kept.next || previous === kept.at
          ? 1
          : 0
    seat = {
      at,
      place: kept.place + way,
      previous,
      next,
      leaving: way ? { key: kept.at, place: kept.place } : undefined,
    }
  } else if (kept.previous !== previous || kept.next !== next)
    seat = { ...kept, previous, next }
  if (seat !== kept) keep(seat)
  const { place, leaving } = seat

  const settle = (to: number, quick = false) => {
    const done = () => {
      keep((seat) =>
        seat.leaving && seat.place === to
          ? { ...seat, leaving: undefined }
          : seat
      )
      bringNear(true)
    }
    if (still) {
      x.setValue(to)
      return done()
    }
    Animated.timing(x, {
      toValue: to,
      duration: quick ? 180 : 240,
      easing: ease,
      useNativeDriver: true,
    }).start(({ finished }) => finished && done())
  }
  const settled = useRef(place)
  useEffect(() => {
    if (settled.current === place) return
    settled.current = place
    settle(place, true)
  }, [place])
  useEffect(() => {
    const timer = setTimeout(() => bringNear(true), 400)
    return () => clearTimeout(timer)
  }, [])

  // Where the finger came down, where the row was then, and how fast it goes.
  const finger = useRef({
    x: 0,
    y: 0,
    place: 0,
    last: 0,
    at: 0,
    since: 0,
    speed: 0,
  })
  const moved = (pageX: number) => {
    const by = finger.current.place - (pageX - finger.current.x) / width - place
    // There is nothing that way: it gives a little and comes back.
    return (by < 0 ? previous : next) ? Math.max(-1, Math.min(1, by)) : by / 4
  }
  const follow = (event: { pageX: number; timestamp?: number }) => {
    const { last, at } = finger.current
    const now = when(event)
    if (now > at) finger.current.speed = (event.pageX - last) / (now - at)
    finger.current.last = event.pageX
    finger.current.at = now
  }
  const hold = {
    onStartShouldSetResponderCapture: ({ nativeEvent }) => {
      const { pageX: x, pageY: y } = nativeEvent
      const at = when(nativeEvent)
      if (nativeEvent.touches.length < 2)
        finger.current = { x, y, place, last: x, at, since: at, speed: 0 }
      return false
    },
    onMoveShouldSetResponderCapture: ({ nativeEvent }) => {
      const across = Math.abs(nativeEvent.pageX - finger.current.x)
      const along = Math.abs(nativeEvent.pageY - finger.current.y)
      return (
        !locked &&
        !covers.current &&
        !elsewhere &&
        nativeEvent.touches.length < 2 &&
        across > slop &&
        across > along * 1.5
      )
    },
    onResponderTerminationRequest: () => false,
    onResponderGrant: ({ nativeEvent }) => {
      bringNear(true)
      // From where it was clear, not from here: a busy phone tells of it only
      // once the finger is well on its way.
      finger.current.x += Math.sign(nativeEvent.pageX - finger.current.x) * slop
      finger.current.last = finger.current.x
      x.stopAnimation((now) => {
        finger.current.place = now
      })
    },
    onResponderMove: ({ nativeEvent }) => {
      follow(nativeEvent)
      x.setValue(place + moved(nativeEvent.pageX))
    },
    onResponderRelease: ({ nativeEvent }) => {
      // A busy phone skips the last moves of a quick one, or guesses them.
      const late = when(nativeEvent) - finger.current.at >= 120
      const missed = Math.abs(nativeEvent.pageX - finger.current.last) > slop
      if (late && missed) follow(nativeEvent)
      else finger.current.last = nativeEvent.pageX
      const { x, last, at, since, speed } = finger.current
      const by = moved(last)
      const to = by < 0 ? previous : next
      // One that stopped before it let go isn't thrown.
      // The last move alone says little on a busy phone.
      const thrown =
        when(nativeEvent) - at < 120 &&
        Math.max(
          Math.abs(speed),
          speed * (last - x) > 0 ? Math.abs(last - x) / (at - since || 1) : 0
        ) > 0.3
      const onward = speed < 0 === by > 0
      if (to && (thrown ? onward : Math.abs(by) > 1 / 4)) go(to)
      else settle(place)
    },
    onResponderTerminate: () => settle(place),
  } satisfies ComponentProps<typeof View>

  const pages: { key: string; place: number }[] = [{ key: at, place }]
  if (leaving) pages.push(leaving)
  if (near) {
    if (previous && leaving?.place !== place - 1)
      pages.push({ key: previous, place: place - 1 })
    if (next && leaving?.place !== place + 1)
      pages.push({ key: next, place: place + 1 })
  }
  return (
    <View {...hold} style={[layout.fill, { overflow: "hidden" }]}>
      {pages
        .filter((one, i) => pages.findIndex((p) => p.key === one.key) === i)
        .sort((a, b) => a.place - b.place)
        .map(({ key, place: own }) => (
          // Each moves by itself. Android gives a touch only to what is
          // inside what holds it, so a row that moves as one would lose it.
          <Animated.View
            key={key}
            accessibilityElementsHidden={key !== at}
            importantForAccessibility={
              key === at ? "auto" : "no-hide-descendants"
            }
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              transform: [
                {
                  translateX: x.interpolate({
                    inputRange: [own - 1, own + 1],
                    outputRange: [width, -width],
                  }),
                },
              ],
            }}
          >
            <Covered value={covers}>{page(key)}</Covered>
          </Animated.View>
        ))}
    </View>
  )
}
