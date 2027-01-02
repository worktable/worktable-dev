import {
  Fragment,
  useRef,
  useState,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react"
import {
  ActivityIndicator,
  Animated,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type StyleProp,
  type ViewProps,
  type ViewStyle,
} from "react-native"
import { requireNativeView } from "expo"
import type { LucideIcon } from "lucide-react-native"
import ArrowUp from "lucide-react-native/icons/arrow-up"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import SearchIcon from "lucide-react-native/icons/search"
import X from "lucide-react-native/icons/x"
import { growFrom } from "./anchor"
import { layout, radius, useFit, useGrown } from "./layout"
import { useStill } from "./motion"
import { ownSwipe } from "./Swipe"
import { useColors } from "./theme"

type Press = Omit<
  ComponentProps<typeof Pressable>,
  "style" | "children" | "onLongPress"
> & {
  onLongPress?: () => void
  children: ReactNode
  style?: StyleProp<ViewStyle>
}

// Keeps a swipe on it from the tabs around it. An iPhone does so itself.
const Area =
  Platform.OS === "android"
    ? requireNativeView<ViewProps>("WorktableDevice", "SidewaysArea")
    : Fragment

/**
 * Scrolls sideways, as tall as what's in it: a ScrollView left alone grows to
 * fill what it's in. Inside swiping tabs, its swipe stays its own.
 */
export const Sideways = (props: ComponentProps<typeof ScrollView>) => (
  <Area>
    <ScrollView
      horizontal
      {...(props.scrollEnabled !== false && ownSwipe)}
      {...props}
      style={{ flexGrow: 0, flexShrink: 0 }}
    />
  </Area>
)

/** Leaves a finger that slides sideways over something from pressing it. */
export function useTap({
  onPress,
  onTouchStart,
}: Pick<ComponentProps<typeof Pressable>, "onPress" | "onTouchStart">) {
  const from = useRef<number | null>(null)
  return {
    onTouchStart: (event: GestureResponderEvent) => {
      from.current = event.nativeEvent.pageX
      onTouchStart?.(event)
    },
    // A mouse or a screen reader presses without touching first, which passes.
    onPress: (event: GestureResponderEvent) => {
      const start = from.current
      from.current = null
      if (start !== null && Math.abs(event.nativeEvent?.pageX - start) > 12)
        return
      growFrom(event.currentTarget)
      onPress?.(event)
    },
  }
}

// An iPhone lifts what is held, and its menu comes out from under that.
const HoldArea =
  Platform.OS === "ios"
    ? (requireNativeView("WorktableDevice", "HoldArea") as ComponentType<
        ViewProps & { round: number; onHold: () => void }
      >)
    : undefined
/** Whether `Hold` notices a hold by itself, without a Pressable's help. */
export const holdsItself = !!HoldArea

/** Around something that has a menu when it's held. Android's comes from a press. */
export function Hold({
  open,
  round = 0,
  children,
}: {
  open?: () => void
  /** The corners of what is lifted. */
  round?: number
  children: ReactNode
}) {
  if (!HoldArea || !open) return children
  return (
    <HoldArea round={round} onHold={open}>
      {children}
    </HoldArea>
  )
}

/** VoiceOver and TalkBack expose the same menu without requiring a hold. */
function menuAction(
  open?: () => void
): Pick<Press, "accessibilityActions" | "onAccessibilityAction"> {
  if (!open) return {}
  return {
    accessibilityActions: [{ name: "menu", label: "Show actions" }],
    onAccessibilityAction: ({ nativeEvent, currentTarget }) => {
      if (nativeEvent.actionName !== "menu") return
      growFrom(currentTarget)
      open()
    },
  }
}

/** A row people tap: it tints under the finger. */
export function PressRow({ style, children, onLongPress, ...props }: Press) {
  const c = useColors()
  const tap = useTap(props)
  return (
    <Hold open={onLongPress}>
      <Pressable
        accessibilityRole="button"
        // Long enough that a scroll which starts on a row doesn't tint it.
        unstable_pressDelay={50}
        {...menuAction(onLongPress)}
        {...props}
        {...tap}
        onLongPress={holdsItself ? undefined : onLongPress}
        style={({ pressed }) => [
          style,
          pressed && { backgroundColor: c.press },
        ]}
      >
        {children}
      </Pressable>
    </Hold>
  )
}

/** A card or tile people tap: it gives a little. */
export function PressTile({ style, children, onLongPress, ...props }: Press) {
  const still = useStill()
  const tap = useTap(props)
  const [scale] = useState(() => new Animated.Value(1))
  const to = (toValue: number) => {
    if (still) return
    Animated.spring(scale, {
      toValue,
      useNativeDriver: true,
      speed: 40,
      bounciness: 0,
    }).start()
  }
  return (
    <Hold open={onLongPress} round={radius.card}>
      <Animated.View style={{ transform: [{ scale }] }}>
        <Pressable
          accessibilityRole="button"
          unstable_pressDelay={50}
          {...menuAction(onLongPress)}
          {...props}
          {...tap}
          onLongPress={holdsItself ? undefined : onLongPress}
          onPressIn={() => to(0.97)}
          onPressOut={() => to(1)}
          style={style}
        >
          {children}
        </Pressable>
      </Animated.View>
    </Hold>
  )
}

/** The web app's primary key, for the one main action there is. */
export function keyFinish(
  key: ReturnType<typeof useColors>["key"],
  pressed: boolean
): ViewStyle {
  return {
    backgroundColor: key.face,
    experimental_backgroundImage: `linear-gradient(to bottom, ${key.top} 0%, ${key.face} 55%, ${key.bottom} 100%)`,
    boxShadow: pressed
      ? `inset 0px 1px 1px ${key.shadow}`
      : `inset 0px 1px 0px ${key.highlight}, 0px 2px 0px ${key.edge}, 0px 5px 8px -2px ${key.shadow}, 0px 9px 16px -6px ${key.ambient}`,
    transform: [{ translateY: pressed ? 2 : 0 }],
  }
}

/**
 * Something to do. `primary` is the one main action, `outline` another way on
 * beside it, `compact` an icon in a bar, and neither a link among words.
 */
export function Action({
  label,
  icon: Icon,
  onPress,
  primary = false,
  outline = false,
  disabled = false,
  compact = false,
  tone,
  beside = Icon ? 110 : 84,
}: {
  label: string
  icon?: LucideIcon
  onPress: (event: GestureResponderEvent) => void
  primary?: boolean
  outline?: boolean
  disabled?: boolean
  compact?: boolean
  tone?: string
  /** How much of the screen's width its words don't have. */
  beside?: number
}) {
  const c = useColors()
  const fit = useFit()
  const color = primary
    ? c.contrast
    : (tone ?? (compact || outline ? c.ink : c.focus))
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={(event) => {
        growFrom(event.currentTarget)
        onPress(event)
      }}
      android_ripple={
        compact ? { color: c.press, borderless: true, radius: 20 } : undefined
      }
      style={({ pressed }) => [
        layout.target,
        layout.row,
        { gap: 8, borderRadius: radius.control },
        !compact && { paddingHorizontal: primary || outline ? 18 : 10 },
        primary && keyFinish(c.key, pressed),
        outline && {
          borderWidth: 1,
          borderColor: c.edge,
          backgroundColor: pressed ? c.press : c.panel,
        },
        { opacity: disabled ? 0.5 : pressed && !primary && !outline ? 0.6 : 1 },
      ]}
    >
      {Icon && <Icon color={color} size={compact ? 22 : 18} />}
      {!compact && (
        <Text
          maxFontSizeMultiplier={fit(label, 15, beside)}
          style={[layout.body, { color, lineHeight: 20, flexShrink: 1 }]}
        >
          {label}
        </Text>
      )}
    </Pressable>
  )
}

/** Sends what is written beside it. */
export function SendKey({
  disabled,
  busy = false,
  onPress,
  onLongPress,
}: {
  disabled: boolean
  busy?: boolean
  onPress: () => void
  onLongPress?: () => void
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Send"
      disabled={disabled}
      accessibilityState={{ disabled }}
      onLongPress={
        onLongPress &&
        ((event) => {
          growFrom(event.currentTarget)
          onLongPress()
        })
      }
      onPress={onPress}
      style={({ pressed }) => [layout.target, { opacity: pressed ? 0.65 : 1 }]}
    >
      <View
        style={{
          width: 38,
          height: 38,
          borderRadius: 19,
          justifyContent: "center",
          alignItems: "center",
          backgroundColor: c.key.face,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        {busy ? (
          <ActivityIndicator color={c.contrast} />
        ) : (
          <ArrowUp size={21} color={c.contrast} />
        )}
      </View>
    </Pressable>
  )
}

/** One of a few ways to narrow a list. Not a tab: what's shown stays put. */
export function Chip({
  title,
  on,
  icon,
  onPress,
  trailing,
}: {
  title: string
  on: boolean
  icon?: ReactNode
  onPress: () => void
  trailing?: ReactNode
}) {
  const c = useColors()
  const corner = useGrown(17)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      style={{ minHeight: 44, justifyContent: "center" }}
      onPress={(event) => {
        growFrom(event.currentTarget)
        onPress()
      }}
    >
      {({ pressed }) => (
        <View
          style={[
            layout.row,
            {
              gap: 6,
              paddingHorizontal: 12,
              minHeight: 34,
              borderRadius: corner,
              borderWidth: 1,
              borderColor: on ? c.focus + "40" : c.edge,
              backgroundColor: on
                ? c.focus + "18"
                : pressed
                  ? c.press
                  : undefined,
            },
          ]}
        >
          {icon}
          <Text style={[layout.detail, { color: on ? c.focus : c.muted }]}>
            {title}
          </Text>
          {trailing}
        </View>
      )}
    </Pressable>
  )
}

/** Opens the rest of a list in place, and folds it again. */
export function More({
  count,
  open,
  onPress,
}: {
  count: number
  open?: boolean
  onPress: () => void
}) {
  const c = useColors()
  const corner = useGrown(radius.card)
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={open === undefined ? undefined : { expanded: open }}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => [
        layout.row,
        {
          alignSelf: "flex-start",
          gap: 5,
          minHeight: 32,
          paddingLeft: 13,
          paddingRight: open === undefined ? 13 : 9,
          borderRadius: corner,
          borderWidth: 1,
          borderColor: c.edge,
          backgroundColor: pressed ? c.press : c.panel,
        },
      ]}
    >
      <Text style={[layout.detail, { color: c.ink }]}>
        {open ? "Show Less" : `${count} More`}
      </Text>
      {open !== undefined && (
        <View style={open && { transform: [{ rotate: "180deg" }] }}>
          <ChevronDown size={16} color={c.muted} />
        </View>
      )}
    </Pressable>
  )
}

/**
 * Something to write in. React Native sizes the words that are in a field when
 * they are put there, so a changed text size makes the field again.
 */
export function TextField(props: ComponentProps<typeof TextInput>) {
  const { fontScale } = useWindowDimensions()
  return <TextInput key={fontScale} {...props} />
}

/** Narrows a list to what someone types. */
export function Find({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  const c = useColors()
  // Its one line of text, with as much around it at any size.
  const tall = Math.min(44, useGrown(22)) + 22
  return (
    <View
      style={[
        layout.row,
        {
          marginHorizontal: 16,
          marginTop: 14,
          marginBottom: 6,
          height: tall,
          paddingLeft: 13,
          borderRadius: radius.control,
          borderWidth: 1,
          borderColor: c.panelEdge,
          backgroundColor: c.panel,
        },
      ]}
    >
      <SearchIcon size={18} color={c.muted} />
      <TextField
        accessibilityLabel={label}
        maxFontSizeMultiplier={2}
        placeholder={label}
        placeholderTextColor={c.muted}
        selectionColor={c.focus}
        value={value}
        onChangeText={onChange}
        returnKeyType="search"
        autoCapitalize="none"
        autoCorrect={false}
        style={[
          layout.label,
          layout.fill,
          { color: c.ink, height: tall - 2, padding: 0, lineHeight: undefined },
        ]}
      />
      {!!value && (
        <Action
          compact
          icon={X}
          label="Clear"
          tone={c.muted}
          onPress={() => onChange("")}
        />
      )}
    </View>
  )
}

/** The mark on what is new, or waiting. */
export function Dot() {
  const c = useColors()
  return <View style={[dot.shape, { backgroundColor: c.focus }]} />
}
const dot = StyleSheet.create({
  shape: { width: 8, height: 8, borderRadius: 4 },
})
