import type { ReactNode } from "react"
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import { GlassView, isGlassEffectAPIAvailable } from "expo-glass-effect"
import type { LucideIcon } from "lucide-react-native"
import { useColors } from "./theme"

/** From iOS 26, what floats over a page is made of glass. */
export const glassy = Platform.OS === "ios" && isGlassEffectAPIAvailable()

/**
 * What floats over a page: glass where the phone has it, and a raised surface
 * elsewhere. `style` needs the radius.
 */
export function Floating({
  touch = false,
  dark,
  style,
  children,
}: {
  /** It answers a finger itself, as a button does. */
  touch?: boolean
  /** It is over a photo, whatever the phone looks like. */
  dark?: boolean
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const c = useColors()
  if (glassy)
    return (
      <GlassView
        isInteractive={touch}
        colorScheme={(dark ?? c.dark) ? "dark" : "light"}
        style={style}
      >
        {children}
      </GlassView>
    )
  return (
    <View
      style={[
        {
          backgroundColor: dark ? "#1c1c1e" : c.raised,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: dark ? "#ffffff26" : c.edge,
          elevation: 3,
          shadowColor: "#000",
          shadowOpacity: 0.12,
          shadowRadius: 10,
          shadowOffset: { width: 0, height: 3 },
        },
        style,
      ]}
    >
      {children}
    </View>
  )
}

/** A round button over a page. */
export function FloatingButton({
  icon: Icon,
  label,
  onPress,
  dark,
  style,
}: {
  icon: LucideIcon
  label: string
  onPress: () => void
  dark?: boolean
  style?: StyleProp<ViewStyle>
}) {
  const c = useColors()
  return (
    <Floating touch dark={dark} style={[{ borderRadius: 22 }, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        hitSlop={4}
        onPress={onPress}
        style={({ pressed }) => ({
          width: 44,
          height: 44,
          alignItems: "center",
          justifyContent: "center",
          opacity: pressed && !glassy ? 0.6 : 1,
        })}
      >
        <Icon size={21} color={dark ? "#fff" : c.ink} strokeWidth={1.9} />
      </Pressable>
    </Floating>
  )
}
