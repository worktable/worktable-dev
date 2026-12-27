import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react"
import { AccessibilityInfo, Animated, Easing, View } from "react-native"

let still = false
const listeners = new Set<() => void>()
function setStill(next: boolean) {
  still = next
  listeners.forEach((listener) => listener())
}
void AccessibilityInfo.isReduceMotionEnabled().then(setStill, () => {})
AccessibilityInfo.addEventListener("reduceMotionChanged", setStill)
/** Whether this phone is set to keep motion down. */
export const useStill = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    () => still
  )

export const ease = Easing.bezier(0.33, 1, 0.68, 1)
/**
 * The web app's one motion for a conversation: a row opens and closes in
 * place, its height and opacity together, so nothing around it jumps.
 */
export function Presence({
  open,
  enter = false,
  hold = 0,
  children,
}: {
  open: boolean
  /** Opens as it first appears, instead of being there already. */
  enter?: boolean
  /** Waits this long before closing. */
  hold?: number
  children: ReactNode
}) {
  const calm = useStill()
  const [progress] = useState(() => new Animated.Value(open && !enter ? 1 : 0))
  const [height, measure] = useState(0)
  // At rest and open, it takes whatever height its content has.
  const [rest, settle] = useState<"open" | "closed" | null>(
    open ? (enter ? null : "open") : "closed"
  )
  const target = useRef(enter ? !open : open)
  const measured = height > 0
  useEffect(() => {
    if (target.current === open || (open && !measured)) {
      if (open) settle((rest) => (rest === "closed" ? null : rest))
      return
    }
    const timer = setTimeout(
      () => {
        target.current = open
        settle(null)
        Animated.timing(progress, {
          toValue: open ? 1 : 0,
          duration: calm ? 0 : 180,
          easing: ease,
          useNativeDriver: false,
        }).start(({ finished }) => {
          if (finished) settle(open ? "open" : "closed")
        })
      },
      open ? 0 : hold
    )
    return () => clearTimeout(timer)
  }, [open, hold, measured, calm, progress])
  if (rest === "closed" && !open) return null
  return (
    <Animated.View
      style={
        rest === "open"
          ? undefined
          : {
              overflow: "hidden",
              opacity: progress,
              height: progress.interpolate({
                inputRange: [0, 1],
                outputRange: [0, height],
              }),
            }
      }
    >
      {/* While the box is folded or moving, what's in it is laid out apart from
          it: inside a box with no height it would have none either. */}
      <View
        style={
          rest === "open"
            ? undefined
            : { position: "absolute", top: 0, left: 0, right: 0 }
        }
        onLayout={(event) => measure(event.nativeEvent.layout.height)}
      >
        {children}
      </View>
    </Animated.View>
  )
}

/** Comes in over the same moment, as a read avatar does when it moves on. */
export function FadeIn({
  children,
  grow = false,
}: {
  children: ReactNode
  /** Takes the room that is left, for what is set at its bottom. */
  grow?: boolean
}) {
  const calm = useStill()
  const [shown] = useState(() => new Animated.Value(calm ? 1 : 0))
  useEffect(() => {
    Animated.timing(shown, {
      toValue: 1,
      duration: 180,
      easing: ease,
      useNativeDriver: true,
    }).start()
  }, [shown])
  return (
    <Animated.View style={{ opacity: shown, flexGrow: grow ? 1 : 0 }}>
      {children}
    </Animated.View>
  )
}

// typing-dot in packages/ui/src/styles/conversation.css, sampled
// along the way: up by 30% of it, back by 60%, then still.
const swell = Easing.bezier(0.42, 0, 0.58, 1)
const steps = Array.from({ length: 41 }, (_, index) => index / 40)
const dots = [0, 0.125, 0.25].map((delay) =>
  steps.map((step) => {
    const at = (step - delay + 1) % 1
    return at < 0.3
      ? swell(at / 0.3)
      : at < 0.6
        ? 1 - swell((at - 0.3) / 0.3)
        : 0
  })
)
/** Three dots: an agent holds its turn. */
export function TypingDots({
  color,
  size = 6,
  gap = 4,
}: {
  color: string
  size?: number
  gap?: number
}) {
  const calm = useStill()
  const [time] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (calm) return
    const loop = Animated.loop(
      Animated.timing(time, {
        toValue: 1,
        duration: 1200,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    )
    loop.start()
    return () => loop.stop()
  }, [time, calm])
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap }}>
      {dots.map((lift, index) => (
        <Animated.View
          key={index}
          style={{
            width: size,
            height: size,
            borderRadius: size / 2,
            backgroundColor: color,
            opacity: calm
              ? 0.6
              : time.interpolate({
                  inputRange: steps,
                  outputRange: lift.map((value) => 0.3 + 0.7 * value),
                }),
            transform: [
              {
                translateY: calm
                  ? 0
                  : time.interpolate({
                      inputRange: steps,
                      outputRange: lift.map((value) => -2 * value),
                    }),
              },
            ],
          }}
        />
      ))}
    </View>
  )
}
