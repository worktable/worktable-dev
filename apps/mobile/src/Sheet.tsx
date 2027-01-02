import {
  useContext,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
  type RefObject,
} from "react"
import {
  Animated,
  Keyboard,
  Modal,
  PanResponder,
  Platform,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native"
import { useNavigation } from "@react-navigation/native"
import { StatusBar } from "expo-status-bar"
import type { LucideIcon } from "lucide-react-native"
import Check from "lucide-react-native/icons/check"
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context"
import { PressRow, TextField } from "./controls"
import { useCover } from "./covered"
import { layout, useFit, useLarge } from "./layout"
import { ease, useStill } from "./motion"
import { Notices } from "./Notice"
import { anyWay, SheetShown, useCloseOnLeave } from "./over"
import { useColors } from "./theme"

export { Sheet } from "./Drawer"
export { sheetGone } from "./over"

/** An iPhone has no Back key, so a swipe from the edge goes back instead. */
function useEdgeSwipe(close: () => void) {
  const { width } = useWindowDimensions()
  const [x] = useState(() => new Animated.Value(0))
  const still = useStill()
  const settle = (toValue: number, done?: () => void) =>
    Animated.timing(x, {
      toValue,
      duration: still ? 0 : 200,
      easing: ease,
      useNativeDriver: true,
    }).start(({ finished }) => finished && done?.())
  const left = () => {
    close()
    // Closing can lead back to what was here before, in the same screen.
    setTimeout(() => x.setValue(0), 100)
  }
  const edge = PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, g) => x.setValue(Math.max(0, g.dx)),
    onPanResponderRelease: (_, g) => {
      if (g.dx > width / 3 || (g.dx > 20 && g.vx > 0.5)) settle(width, left)
      else settle(0)
    },
    onPanResponderTerminate: () => settle(0),
  }).panHandlers
  return {
    moved: { transform: [{ translateX: x }] },
    edge: Platform.OS === "ios" && (
      <View
        {...edge}
        style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: 16 }}
      />
    ),
  }
}
/**
 * Touches in a Modal also reach what opened it. Without this around it, a swipe
 * across an open photo replies to the message the photo is in.
 */
const keepSwipes = PanResponder.create({
  onMoveShouldSetPanResponder: (_, g) => g.dx > 16 && g.dx > Math.abs(g.dy) * 2,
  onPanResponderTerminationRequest: () => false,
}).panHandlers

export function FullScreen({
  close,
  children,
  dark = false,
}: {
  close: () => void
  children: ReactNode
  dark?: boolean
}) {
  const c = useColors()
  useCloseOnLeave(close)
  useCover()
  const swipe = useEdgeSwipe(close)
  const screen = useNavigation()
  // Under a see-through screen, an iPhone takes its clock's color from the one below.
  useEffect(() => {
    if (Platform.OS !== "ios" || !dark) return
    screen.setOptions({ statusBarStyle: "light" })
    return () =>
      screen.setOptions({ statusBarStyle: c.dark ? "light" : "dark" })
  }, [screen, dark, c.dark])
  return (
    <View {...keepSwipes} style={{ position: "absolute" }}>
      <Modal
        animationType="slide"
        // What it covers shows beside it as it is swiped away.
        transparent={Platform.OS === "ios"}
        supportedOrientations={anyWay}
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={close}
      >
        {dark && <StatusBar style="light" />}
        <Animated.View style={[layout.fill, swipe.moved]}>
          <SafeAreaProvider
            style={{ backgroundColor: dark ? "#000000" : c.paper }}
          >
            <SafeAreaView style={layout.fill}>{children}</SafeAreaView>
            {swipe.edge}
            <Notices modal />
          </SafeAreaProvider>
        </Animated.View>
      </Modal>
    </View>
  )
}
/**
 * Puts the cursor in a field and brings the keyboard up. Android ignores a
 * field that asks before its screen is on the window, so this asks again.
 */
export function useKeyboard(field: RefObject<Field | null>, on: boolean) {
  useEffect(() => {
    if (!on) return
    const id = requestAnimationFrame(() => field.current?.focus())
    // Long enough for a keyboard on its way up, which asking again would stop.
    let tries = 0
    const again = setInterval(() => {
      if (++tries >= 2) clearInterval(again)
      if (Keyboard.isVisible() || !field.current?.isFocused()) return
      field.current.blur()
      field.current.focus()
    }, 800)
    return () => {
      cancelAnimationFrame(id)
      clearInterval(again)
    }
  }, [on])
}
type Field = ComponentRef<typeof TextInput>
/** A sheet's first field, ready to type in once the sheet is up. */
export function SheetField(props: ComponentProps<typeof TextInput>) {
  const c = useColors()
  const field = useRef<Field>(null)
  useKeyboard(field, useContext(SheetShown))
  return (
    <TextField
      ref={field}
      selectionColor={c.focus}
      placeholderTextColor={c.muted}
      accessibilityLabel={props.placeholder}
      {...props}
      style={[
        layout.field,
        { backgroundColor: c.raised, color: c.ink, borderColor: c.edge },
        props.style,
      ]}
    />
  )
}

export function Choice({
  icon: Icon,
  label,
  detail,
  onPress,
  danger = false,
  disabled = false,
}: {
  icon: LucideIcon
  label: string
  /** A few words about it, such as how many comments are open. */
  detail?: string
  onPress: () => void
  danger?: boolean
  disabled?: boolean
}) {
  const c = useColors(),
    color = danger ? c.warning : c.ink
  const large = useLarge()
  const fit = useFit()
  const words = (
    <>
      <Text
        maxFontSizeMultiplier={fit(label, 16, 68)}
        style={[layout.label, { color, flexShrink: 1 }]}
      >
        {label}
      </Text>
      {!!detail && (
        <Text
          style={[
            layout.detail,
            { color: c.muted },
            !large && { marginLeft: "auto" },
          ]}
          numberOfLines={large ? 2 : 1}
        >
          {detail}
        </Text>
      )}
    </>
  )
  return (
    <PressRow
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[layout.item, { gap: 14, opacity: disabled ? 0.45 : 1 }]}
    >
      <Icon color={danger ? color : c.muted} size={22} />
      {large ? <View style={layout.fill}>{words}</View> : words}
    </PressRow>
  )
}

/** One of several, where a check marks the one in use. */
export function Option({
  label,
  detail,
  leading,
  on,
  onPress,
}: {
  label: string
  /** A few words under it, such as what it's about. */
  detail?: string
  leading?: ReactNode
  on: boolean
  onPress: () => void
}) {
  const c = useColors()
  const fit = useFit()
  return (
    <PressRow
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={[layout.item, { gap: 14 }]}
    >
      {leading}
      <View style={layout.fill}>
        <Text
          maxFontSizeMultiplier={fit(label, 16, leading ? 116 : 66)}
          style={[layout.label, { color: c.ink }]}
        >
          {label}
        </Text>
        {!!detail && (
          <Text numberOfLines={2} style={[layout.detail, { color: c.muted }]}>
            {detail}
          </Text>
        )}
      </View>
      {on && <Check size={20} color={c.focus} strokeWidth={2.4} />}
    </PressRow>
  )
}
