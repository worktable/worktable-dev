import {
  createContext,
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
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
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
  const [shown, setShown] = useState(false)
  const [y] = useState(() => new Animated.Value(0))
  const drag = PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && g.dy > Math.abs(g.dx),
    onPanResponderMove: (_, g) => y.setValue(Math.max(0, g.dy)),
    onPanResponderRelease: (_, g) => {
      if (g.dy > 70 || g.vy > 1) close()
      else Animated.spring(y, { toValue: 0, useNativeDriver: true }).start()
    },
    onPanResponderTerminate: () => y.setValue(0),
  })
  return (
    <Modal
      transparent
      animationType="slide"
      navigationBarTranslucent
      onShow={() => setShown(true)}
      onRequestClose={close}
      statusBarTranslucent
    >
      <KeyboardAvoidingView
        behavior="padding"
        style={{
          flex: 1,
          justifyContent: "flex-end",
          backgroundColor: c.backdrop,
        }}
      >
        <Pressable
          accessibilityLabel="Close"
          accessibilityRole="button"
          onPress={close}
          style={StyleSheet.absoluteFill}
        />
        <Animated.View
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
          <View {...drag.panHandlers}>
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
          <ScrollView keyboardShouldPersistTaps="handled">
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
