import { useEffect, useState, useSyncExternalStore } from "react"
import {
  AccessibilityInfo,
  Animated,
  Pressable,
  Text,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { radius, layout as s } from "./layout"
import { useColors } from "./theme"

type Said = { text: string; undo?: () => void; top?: boolean; going?: boolean }
let said: Said | undefined
let timer: ReturnType<typeof setTimeout> | undefined
/** Where it can show, what covers the rest last: a sheet, then the screen. */
let hosts: readonly symbol[] = []
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((listener) => listener())
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function put(next: Said | undefined) {
  said = next
  changed()
}
function leave() {
  clearTimeout(timer)
  if (!said) return
  put({ ...said, going: true })
  timer = setTimeout(() => put(undefined), fade)
}
const fade = 160

/**
 * Says that something was done when the screen itself doesn't show it. At the
 * `top` it is clear of the next thing to answer and who asks it.
 */
export function notice(text: string, undo?: () => void, top = false) {
  clearTimeout(timer)
  put({ text, undo, top })
  timer = setTimeout(leave, undo ? 5000 : 2500)
  AccessibilityInfo.announceForAccessibility(text)
}

/** Shows what is said. One stands in every Modal, which covers the others. */
export function Notices() {
  const c = useColors(),
    insets = useSafeAreaInsets()
  const [me] = useState(() => Symbol())
  useEffect(() => {
    hosts = [...hosts, me]
    changed()
    return () => {
      hosts = hosts.filter((host) => host !== me)
      changed()
    }
  }, [me])
  const now = useSyncExternalStore(subscribe, () =>
    hosts.at(-1) === me ? said : undefined
  )
  const [seen] = useState(() => new Animated.Value(0))
  const on = !!now && !now.going
  useEffect(() => {
    Animated.timing(seen, {
      toValue: on ? 1 : 0,
      duration: fade,
      useNativeDriver: true,
    }).start()
  }, [on, seen])
  if (!now) return null
  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        // Over the title in a screen's bar, between its buttons, or clear of
        // the tabs and a thread's composer. The app starts below the clock.
        ...(now.top
          ? { top: 2, left: 44, right: 100 }
          : { bottom: insets.bottom + 76, left: 16, right: 16 }),
        alignItems: now.top ? "flex-start" : "center",
        opacity: seen,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: 48,
          paddingLeft: 18,
          paddingRight: now.undo ? 6 : 18,
          borderRadius: radius.sheet,
          borderWidth: 1,
          borderColor: c.line,
          backgroundColor: c.raised,
          elevation: 4,
          shadowColor: "#000",
          shadowOpacity: 0.16,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 3 },
        }}
      >
        <Text
          numberOfLines={now.top ? 1 : undefined}
          style={[s.label, { color: c.ink, flexShrink: 1 }]}
        >
          {now.text}
        </Text>
        {now.undo && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              leave()
              now.undo?.()
            }}
            style={{ minHeight: 48, justifyContent: "center", padding: 12 }}
          >
            <Text style={[s.label, { color: c.focus }]}>Undo</Text>
          </Pressable>
        )}
      </View>
    </Animated.View>
  )
}

let paint: (color?: string) => void = () => {}

/** Carries a bar at the foot of the screen on under the phone's own. */
export function useFoot(color: string | false) {
  useEffect(() => {
    if (!color) return
    paint(color)
    return () => paint()
  }, [color])
}

export function Foot() {
  const { bottom } = useSafeAreaInsets()
  const [backgroundColor, set] = useState<string>()
  useEffect(() => {
    paint = set
    return () => {
      paint = () => {}
    }
  }, [])
  if (!backgroundColor) return null
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        right: 0,
        bottom: 0,
        left: 0,
        // One more, or the screen shows as a line between the two.
        height: bottom + 1,
        backgroundColor,
      }}
    />
  )
}

let dim: (on: boolean) => void = () => {}

/** While a web dialog is open, dims the strip behind the clock with the page. */
export function useDimmedClock(on: boolean) {
  useEffect(() => {
    if (!on) return
    dim(true)
    return () => dim(false)
  }, [on])
}

export function Clock() {
  const c = useColors(),
    insets = useSafeAreaInsets()
  const [on, set] = useState(false)
  useEffect(() => {
    dim = set
    return () => {
      dim = () => {}
    }
  }, [])
  if (!on) return null
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        left: 0,
        height: insets.top,
        backgroundColor: c.backdrop,
      }}
    />
  )
}
