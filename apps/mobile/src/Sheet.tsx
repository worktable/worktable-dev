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
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native"
import { useIsFocused, useNavigation } from "@react-navigation/native"
import { StatusBar } from "expo-status-bar"
import type { LucideIcon } from "lucide-react-native"
import Check from "lucide-react-native/icons/check"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context"
import { Action, PressRow, TextField } from "./controls"
import { Covered, useCover, useCovers } from "./covered"
import { glassy } from "./Glass"
import { layout, radius, useFit, useLarge } from "./layout"
import { ease, useStill } from "./motion"
import { Notices } from "./Notice"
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
/** The ways up a phone can be held. A Modal alone keeps an iPhone upright. */
const anyWay: ComponentProps<typeof Modal>["supportedOrientations"] = [
  "portrait",
  "portrait-upside-down",
  "landscape",
]
/**
 * An iPhone opens a picker from what is on top, and loses it if that is a sheet
 * on its way out. This is long enough for one to be gone.
 */
export const sheetGone = () =>
  new Promise<void>((done) =>
    Platform.OS === "ios" ? setTimeout(done, 500) : done()
  )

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
const SheetShown = createContext(false)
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

/** From iOS 26, a sheet stands clear of the edges. */
const gap = glassy ? 8 : 0
const corner = glassy ? 34 : Platform.OS === "android" ? 28 : radius.sheet
/** As round as a phone with a round screen, so the space beside it is even. */
const nested = 54

/**
 * What comes up over a screen. One that leads on, such as from a menu to a name
 * to type, stays the same Sheet with other things in it, so it doesn't close
 * and open again.
 */
export function Sheet({
  title,
  sub,
  close,
  back,
  footer,
  children,
}: {
  title?: string
  /** A few words under the title, such as an address. */
  sub?: string
  close: () => void
  /** To what led here, inside the same Sheet. */
  back?: () => void
  /** Stays in sight under what scrolls. */
  footer?: ReactNode
  children: ReactNode
}) {
  const c = useColors(),
    insets = useSafeAreaInsets()
  const round = glassy && insets.bottom ? nested : corner
  useCloseOnLeave(close)
  useCover()
  const covers = useCovers()
  const large = useLarge()
  const fit = useFit()
  const still = useStill()
  const [shown, setShown] = useState(false)
  // How far down it is: 0 when open, its own height when out of sight. The
  // shade behind it follows, and stays where it is.
  const { width, height: below } = useWindowDimensions()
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
  const [arrived, arrive] = useState(false)
  const rise = () => settle(0, () => arrive(true))
  const [opened, open] = useState(false)
  if (ready && !opened) open(true)
  useLayoutEffect(() => {
    if (!opened) return
    y.setValue(height + gap)
    rise()
    // Only as it opens: what it holds can change its height later.
  }, [opened])
  const leave = () => settle(height + gap, close)
  const pull = (can: () => boolean) =>
    PanResponder.create({
      // A Modal takes every touch as it starts, unless something in it does.
      // An iPhone doesn't scroll what is under a touch taken here.
      onStartShouldSetPanResponder: can,
      onMoveShouldSetPanResponder: (_, g) =>
        can() && g.dy > 8 && g.dy > Math.abs(g.dx),
      onPanResponderMove: (_, g) => can() && y.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (can() && (g.dy > 70 || (g.dy > 8 && g.vy > 1))) leave()
        else rise()
      },
      onPanResponderTerminate: rise,
    }).panHandlers
  // All of it can be pulled down, unless that scrolls it or is in a field.
  const [room, setRoom] = useState(0)
  const [needs, setNeeds] = useState(0)
  const scrolls = needs > room + 1
  const top = pull(() => !covers.current)
  const rest = pull(() => !covers.current && !scrolls && !Keyboard.isVisible())
  return (
    <Modal
      transparent
      supportedOrientations={anyWay}
      animationType="fade"
      navigationBarTranslucent
      onShow={() => setShown(true)}
      onRequestClose={back ?? leave}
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
            // Clear of the camera, unless there is already space beside it.
            paddingHorizontal: Math.max(
              0,
              Math.max(insets.left, insets.right) - Math.max(0, width - 640) / 2
            ),
            maxHeight: "85%",
            // On a tablet, or a phone on its side, rows this long are far apart.
            width: Math.min(640, width - 2 * gap),
            alignSelf: "center",
            backgroundColor: c.card,
            borderTopLeftRadius: round,
            borderTopRightRadius: round,
            borderCurve: "continuous",
            paddingBottom: Math.max(16, insets.bottom),
            borderColor: c.line,
            borderTopWidth: StyleSheet.hairlineWidth,
            ...(glassy && {
              marginBottom: gap,
              paddingBottom: 16,
              borderBottomLeftRadius: round,
              borderBottomRightRadius: round,
              borderWidth: StyleSheet.hairlineWidth,
              // A row held down stays inside the corners.
              overflow: "hidden",
            }),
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
              <View
                style={[
                  layout.row,
                  layout.inset,
                  { gap: 0, marginTop: 6, marginBottom: 10 },
                  back && { paddingLeft: 4, marginTop: -4, marginBottom: 0 },
                ]}
              >
                {back && (
                  <Action
                    compact
                    icon={ChevronLeft}
                    label="Back"
                    onPress={back}
                  />
                )}
                <View style={layout.fill}>
                  <Text
                    numberOfLines={large ? 3 : 2}
                    maxFontSizeMultiplier={fit(title, 16, back ? 64 : 32)}
                    accessibilityRole="header"
                    style={[layout.title, { color: c.ink }]}
                  >
                    {title}
                  </Text>
                  {!!sub && (
                    <Text
                      numberOfLines={1}
                      style={[layout.detail, { color: c.muted }]}
                    >
                      {sub}
                    </Text>
                  )}
                </View>
              </View>
            )}
          </View>
          <ScrollView
            style={{ flexGrow: 0 }}
            keyboardShouldPersistTaps="handled"
            scrollEnabled={scrolls}
            onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
            onContentSizeChange={(_, tall) => setNeeds(tall)}
          >
            {/* An iPhone's keyboard would not lift a sheet still on its way up. */}
            <SheetShown value={Platform.OS === "ios" ? arrived : shown}>
              <Covered value={covers}>{children}</Covered>
            </SheetShown>
          </ScrollView>
          {footer && (
            <View style={[layout.inset, { paddingTop: 10 }]}>{footer}</View>
          )}
        </Animated.View>
        <Notices modal />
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
      <Icon color={danger ? color : c.muted} size={22} strokeWidth={1.8} />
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
      {on && <Check size={20} color={c.focus} strokeWidth={2.2} />}
    </PressRow>
  )
}
