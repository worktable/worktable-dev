import { useEffect, useState, useSyncExternalStore } from "react"
import {
  AccessibilityInfo,
  Animated,
  Platform,
  Pressable,
  Text,
  View,
} from "react-native"
import { useIsFocused } from "@react-navigation/native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useKeyboardHeight } from "./KeyboardRoom"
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

/** What stands at the bottom of the screen in front, over the phone's edge. */
let standing: readonly { height: number; place: boolean }[] = []
/**
 * Keeps a notice clear of what a screen has at its bottom, such as the tab bar
 * or the message box. `height` doesn't count what the phone covers itself. On a
 * `place` nothing waits for an answer there, so a notice is never over its name.
 */
export function useClearance(height: number, place = false) {
  const front = useIsFocused()
  useEffect(() => {
    if (!front || !height) return
    const mine = { height, place }
    standing = [...standing, mine]
    changed()
    return () => {
      standing = standing.filter((other) => other !== mine)
      changed()
    }
  }, [front, height, place])
}

/** Shows what is said. One stands in every Modal, which covers the others. */
export function Notices({ modal = false }: { modal?: boolean }) {
  const c = useColors(),
    insets = useSafeAreaInsets(),
    keyboard = useKeyboardHeight()
  const clear = useSyncExternalStore(subscribe, () =>
    modal ? 64 : Math.max(0, ...standing.map(({ height }) => height))
  )
  const place = useSyncExternalStore(
    subscribe,
    () => !modal && standing.some((one) => one.place)
  )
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
  const top = now.top && !place
  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        // Over the title in a screen's bar, between its buttons, or clear of
        // what stands at the bottom.
        ...(top
          ? {
              top: insets.top + (Platform.OS === "ios" ? 0 : 4),
              left: Platform.OS === "ios" ? 68 : 56,
              right: Platform.OS === "ios" ? 68 : 104,
            }
          : {
              bottom: Math.max(insets.bottom, keyboard) + clear + 12,
              left: 16,
              right: 16,
            }),
        // As wide as the title can be, so that none of it shows beside this.
        alignItems: top ? "stretch" : "center",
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
          numberOfLines={top ? 1 : undefined}
          maxFontSizeMultiplier={top ? 1.3 : undefined}
          style={[
            s.label,
            { color: c.ink, flexShrink: 1, flexGrow: top ? 1 : 0 },
          ]}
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
            <Text
              maxFontSizeMultiplier={top ? 1.3 : undefined}
              style={[s.label, { color: c.focus }]}
            >
              Undo
            </Text>
          </Pressable>
        )}
      </View>
    </Animated.View>
  )
}

let dim: (height: number) => void = () => {}

/**
 * While a web dialog dims its page, dims the bar and the clock over it too.
 * `height` is how far down they go.
 */
export function useDimmedBar(height: number) {
  useEffect(() => {
    if (!height) return
    dim(height)
    return () => dim(0)
  }, [height])
}

/** Stands over every screen, as the phone's own bars can't be dimmed. */
export function DimmedBar() {
  const c = useColors()
  const [height, set] = useState(0)
  useEffect(() => {
    dim = set
    return () => {
      dim = () => {}
    }
  }, [])
  if (!height) return null
  return (
    <View
      // Back still closes the dialog.
      pointerEvents="none"
      style={{
        position: "absolute",
        top: 0,
        right: 0,
        left: 0,
        height,
        backgroundColor: c.backdrop,
      }}
    />
  )
}
