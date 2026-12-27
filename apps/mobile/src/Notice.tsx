import { useEffect, useState } from "react"
import {
  AccessibilityInfo,
  Animated,
  Pressable,
  Text,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { layout as s, useColors } from "./ui"

type Said = { text: string; undo?: () => void }
let show: (said: Said) => void = () => {}

/** Says that something was done when the screen itself doesn't show it. */
export function notice(text: string, undo?: () => void) {
  show({ text, undo })
  AccessibilityInfo.announceForAccessibility(text)
}

export function Notices() {
  const c = useColors(),
    insets = useSafeAreaInsets()
  const [said, set] = useState<Said>()
  const [seen] = useState(() => new Animated.Value(0))
  useEffect(() => {
    show = set
    return () => {
      show = () => {}
    }
  }, [])
  useEffect(() => {
    if (!said) return
    const fade = (toValue: number) =>
      Animated.timing(seen, { toValue, duration: 160, useNativeDriver: true })
    fade(1).start()
    const gone = setTimeout(
      () => fade(0).start(({ finished }) => finished && set(undefined)),
      said.undo ? 5000 : 2500
    )
    return () => clearTimeout(gone)
  }, [said, seen])
  if (!said) return null
  return (
    <Animated.View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 16,
        right: 16,
        // Clear of the tabs and of a thread's composer.
        bottom: insets.bottom + 76,
        alignItems: "center",
        opacity: seen,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: 48,
          paddingLeft: 18,
          paddingRight: said.undo ? 6 : 18,
          borderRadius: 24,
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
        <Text style={[s.label, { color: c.ink, flexShrink: 1 }]}>
          {said.text}
        </Text>
        {said.undo && (
          <Pressable
            accessibilityRole="button"
            onPress={() => {
              set(undefined)
              said.undo?.()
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
