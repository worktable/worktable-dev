import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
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
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native"
import { useIsFocused } from "@react-navigation/native"
import type { LucideIcon } from "lucide-react-native"
import Check from "lucide-react-native/icons/check"
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context"
import { PressRow } from "./controls"
import { layout, radius } from "./layout"
import { ease, useStill } from "./motion"
import { useColors } from "./theme"

/**
 * Android draws what is open over a screen on top of every other screen too, so
 * a notification that leads elsewhere has to close it.
 */
function useCloseOnLeave(close: () => void) {
  const here = useIsFocused()
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    if (!here) latest.current()
  }, [here])
}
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
  return (
    <Modal
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
    >
      <SafeAreaProvider style={{ backgroundColor: dark ? "#000000" : c.paper }}>
        <SafeAreaView style={layout.fill}>{children}</SafeAreaView>
      </SafeAreaProvider>
    </Modal>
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
const SheetShown = createContext(false)
/** A sheet's first field, ready to type in once the sheet is up. */
export function SheetField(props: ComponentProps<typeof TextInput>) {
  const c = useColors()
  const field = useRef<Field>(null)
  useKeyboard(field, useContext(SheetShown))
  return (
    <TextInput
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

export function Sheet({
  title,
  sub,
  close,
  children,
}: {
  title?: string
  /** A few words under the title, such as an address. */
  sub?: string
  close: () => void
  children: ReactNode
}) {
  const c = useColors(),
    insets = useSafeAreaInsets()
  useCloseOnLeave(close)
  const still = useStill()
  const [shown, setShown] = useState(false)
  // How far down it is: 0 when open, its own height when out of sight. The
  // shade behind it follows, and stays where it is.
  const below = useWindowDimensions().height
  const [y] = useState(() => new Animated.Value(below))
  const [height, measure] = useState(0)
  const ready = shown && height > 0
  const settle = (toValue: number, done?: () => void) =>
    Animated.timing(y, {
      toValue,
      duration: still ? 0 : 240,
      easing: ease,
      useNativeDriver: true,
    }).start(({ finished }) => finished && done?.())
  const [opened, open] = useState(false)
  if (ready && !opened) open(true)
  useLayoutEffect(() => {
    if (!opened) return
    y.setValue(height)
    settle(0)
    // Only as it opens: what it holds can change its height later.
  }, [opened])
  const leave = () => settle(height, close)
  const pull = (can: () => boolean) =>
    PanResponder.create({
      // A Modal takes every touch as it starts, unless something in it does.
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) =>
        can() && g.dy > 8 && g.dy > Math.abs(g.dx),
      onPanResponderMove: (_, g) => can() && y.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (can() && (g.dy > 70 || (g.dy > 8 && g.vy > 1))) leave()
        else settle(0)
      },
      onPanResponderTerminate: () => settle(0),
    }).panHandlers
  // All of it can be pulled down, unless that scrolls it or is in a field.
  const [room, setRoom] = useState(0)
  const [needs, setNeeds] = useState(0)
  const scrolls = needs > room + 1
  const top = pull(() => true)
  const rest = pull(() => !scrolls && !Keyboard.isVisible())
  return (
    <Modal
      transparent
      animationType="fade"
      navigationBarTranslucent
      onShow={() => setShown(true)}
      onRequestClose={leave}
      statusBarTranslucent
    >
      <KeyboardAvoidingView
        behavior="padding"
        style={{
          flex: 1,
          justifyContent: "flex-end",
        }}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: c.backdrop,
              opacity: y.interpolate({
                inputRange: [0, height || below],
                outputRange: [1, 0],
                extrapolate: "clamp",
              }),
            },
          ]}
        >
          <Pressable
            accessibilityLabel="Close"
            accessibilityRole="button"
            onPress={leave}
            style={layout.fill}
          />
        </Animated.View>
        <Animated.View
          {...rest}
          onLayout={(event) => measure(event.nativeEvent.layout.height)}
          style={{
            transform: [{ translateY: y }],
            paddingHorizontal: Math.max(insets.left, insets.right),
            maxHeight: "85%",
            backgroundColor: c.card,
            borderTopLeftRadius: radius.sheet,
            borderTopRightRadius: radius.sheet,
            paddingBottom: Math.max(16, insets.bottom),
            borderColor: c.line,
            borderTopWidth: StyleSheet.hairlineWidth,
          }}
        >
          <View {...top}>
            <View
              style={{
                width: 38,
                height: 4,
                alignSelf: "center",
                backgroundColor: c.edge,
                borderRadius: 5,
                marginTop: 9,
                marginBottom: 10,
              }}
            />
            {!!title && (
              <View style={[layout.inset, { marginTop: 6, marginBottom: 10 }]}>
                <Text style={[layout.title, { color: c.ink }]}>{title}</Text>
                {!!sub && (
                  <Text style={[layout.detail, { color: c.muted }]}>{sub}</Text>
                )}
              </View>
            )}
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            scrollEnabled={scrolls}
            onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
            onContentSizeChange={(_, tall) => setNeeds(tall)}
          >
            <SheetShown value={shown}>{children}</SheetShown>
          </ScrollView>
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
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
  return (
    <PressRow
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[layout.item, { gap: 14, opacity: disabled ? 0.45 : 1 }]}
    >
      <Icon color={danger ? color : c.muted} size={22} strokeWidth={1.8} />
      <Text style={[layout.label, { color, flexShrink: 1 }]}>{label}</Text>
      {!!detail && (
        <Text
          style={[layout.detail, { color: c.muted, marginLeft: "auto" }]}
          numberOfLines={1}
        >
          {detail}
        </Text>
      )}
    </PressRow>
  )
}

/** One of several, where a check marks the one in use. */
export function Option({
  label,
  leading,
  on,
  onPress,
}: {
  label: string
  leading?: ReactNode
  on: boolean
  onPress: () => void
}) {
  const c = useColors()
  return (
    <PressRow
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={layout.item}
    >
      {leading}
      <Text style={[layout.label, layout.fill, { color: c.ink }]}>{label}</Text>
      {on && <Check size={20} color={c.focus} strokeWidth={2.2} />}
    </PressRow>
  )
}
