import { useEffect, useState } from "react"
import {
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import Check from "lucide-react-native/icons/check"
import { useSpot } from "./anchor"
import type { PickProps } from "./actions"
import { PressRow } from "./controls"
import { useCover } from "./covered"
import { layout, radius } from "./layout"
import { ease, useStill } from "./motion"
import { anyWay, useCloseOnLeave } from "./over"
import { useColors } from "./theme"

// Android's menus. `Menu.ios.tsx` has the iPhone's.

/** What can be done with a thing comes up from the bottom, near the thumb. */
export { ActionCard as ActionSheet } from "./actions"
/** Android's drawer stays open from step to step, so each leads back. */
export const backToMenu = (back: () => void): (() => void) | undefined => back

const gap = 4
const margin = 8

/** One of a few, in a small menu at the button that opened it. */
export function Pick({ title, of, close }: PickProps) {
  const c = useColors()
  const still = useStill()
  const insets = useSafeAreaInsets()
  const screen = useWindowDimensions()
  const at = useSpot()
  useCloseOnLeave(close)
  useCover()
  const [size, measure] = useState<{ width: number; height: number }>()
  const [grown] = useState(() => new Animated.Value(0))
  const ready = !!at && !!size
  const to = (toValue: number, done?: () => void) =>
    Animated.timing(grown, {
      toValue,
      duration: still ? 0 : toValue ? 160 : 90,
      easing: ease,
      useNativeDriver: true,
    }).start(({ finished }) => finished && done?.())
  useEffect(() => {
    if (ready) to(1)
  }, [ready])
  const leave = () => to(0, close)
  const floor = screen.height - insets.bottom - margin
  const under = at ? at.y + at.height + gap : 0
  // Over the button when there is more room there.
  const up =
    !!at &&
    !!size &&
    under + size.height > floor &&
    at.y - insets.top > floor - under
  const room = at
    ? (up ? at.y - gap - insets.top : floor - under) - margin
    : undefined
  const left = at
    ? Math.max(
        margin,
        Math.min(at.x, screen.width - (size?.width ?? 0) - margin)
      )
    : 0
  return (
    <Modal
      transparent
      supportedOrientations={anyWay}
      animationType="none"
      navigationBarTranslucent
      statusBarTranslucent
      onRequestClose={leave}
    >
      <Pressable
        accessibilityLabel="Close"
        accessibilityRole="button"
        onPress={leave}
        style={StyleSheet.absoluteFill}
      />
      <Animated.View
        accessibilityRole="menu"
        accessibilityLabel={title}
        onLayout={({ nativeEvent: { layout } }) =>
          measure({ width: layout.width, height: layout.height })
        }
        style={{
          position: "absolute",
          left,
          ...(up && at
            ? { bottom: screen.height - at.y + gap }
            : { top: under }),
          minWidth: 200,
          maxWidth: screen.width - 2 * margin,
          maxHeight: room,
          borderRadius: radius.card,
          borderWidth: c.dark ? 1 : 0,
          borderColor: c.line,
          backgroundColor: c.raised,
          elevation: 8,
          overflow: "hidden",
          opacity: grown,
          transformOrigin: [
            at ? at.x + at.width / 2 - left : 0,
            up ? "100%" : 0,
            0,
          ],
          transform: [
            {
              scale: grown.interpolate({
                inputRange: [0, 1],
                outputRange: [0.85, 1],
              }),
            },
          ],
        }}
      >
        <ScrollView contentContainerStyle={{ paddingVertical: 6 }}>
          {of.map(({ label, detail, on, run }) => (
            <PressRow
              key={label}
              accessibilityRole="menuitem"
              accessibilityState={{ selected: on }}
              onPress={() => {
                close()
                run()
              }}
              style={[layout.row, { minHeight: 48, paddingHorizontal: 14 }]}
            >
              <View style={{ flexGrow: 1, flexShrink: 1 }}>
                <Text style={[layout.label, { color: on ? c.focus : c.ink }]}>
                  {label}
                </Text>
                {!!detail && (
                  <Text style={[layout.detail, { color: c.muted }]}>
                    {detail}
                  </Text>
                )}
              </View>
              <View style={{ width: 20, marginLeft: 6 }}>
                {on && <Check size={20} color={c.focus} strokeWidth={2.4} />}
              </View>
            </PressRow>
          ))}
        </ScrollView>
      </Animated.View>
    </Modal>
  )
}
