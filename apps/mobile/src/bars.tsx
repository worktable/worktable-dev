import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import { useNavigation } from "@react-navigation/native"
import type {
  NativeStackNavigationOptions,
  NativeStackNavigationProp,
} from "@react-navigation/native-stack"
import type { LucideIcon } from "lucide-react-native"
import ArrowLeft from "lucide-react-native/icons/arrow-left"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import X from "lucide-react-native/icons/x"
import { growFrom } from "./anchor"
import { Action } from "./controls"
import { Floating, FloatingButton } from "./Glass"
import { layout } from "./layout"
import { ease, useStill } from "./motion"
import { symbolOf, type HeaderButton } from "./symbols"
import { font, useColors } from "./theme"
import { useTop, useTopState, type Top } from "./top"

/** Something to press at the end of a screen's bar. */
export type BarAct = {
  label: string
  /** Without one, the bar shows its words. */
  icon?: LucideIcon
  /** What the page is for, such as Save. */
  main?: boolean
  disabled?: boolean
  onPress: () => void
}

/** What every screen's bar starts with, before its page says more. */
export function barOptions(
  c: ReturnType<typeof useColors>
): NativeStackNavigationOptions {
  return {
    title: "",
    headerTintColor: c.ink,
    headerShadowVisible: false,
    headerTitleStyle: {
      fontFamily: font.strong,
      fontSize: Platform.OS === "ios" ? 17 : 20,
      color: c.ink,
    },
    // An iPhone's bar floats over the page. `PageScroll` fades what goes under.
    headerTransparent: Platform.OS === "ios",
    ...(Platform.OS === "android" && {
      headerStyle: { backgroundColor: c.paper },
    }),
    headerBackButtonDisplayMode: "minimal",
    scrollEdgeEffects: { top: "hidden", bottom: "hidden" },
  }
}

/**
 * The phone's own bar over a screen. It goes among what the screen draws, and
 * draws nothing there. What belongs to the page, such as how old it is, stays
 * in the page or its menu.
 */
export function Bar({
  title,
  bare = false,
  root = false,
  lead,
  menu,
  back,
  note,
  acts = [],
  color,
}: {
  title: string
  /** Leaves the name out, for as long as the page shows it. */
  bare?: boolean
  /**
   * One of the places in the tab bar: its name is large, where Back would be.
   * Its tabs or filters take the name's place once the page has scrolled.
   */
  root?: boolean
  /** Before the name, such as a Space's icon. Keep it between draws. */
  lead?: ReactNode
  /** What can be done here. It opens from the name, which has an arrow then. */
  menu?: () => void
  /** Instead of going back at once. */
  back?: () => void
  /** A few words at the end, such as how far along someone is. */
  note?: string
  acts?: (BarAct | false | undefined)[]
  /** The page's own, where it isn't the usual paper. */
  color?: string
}) {
  const c = useColors()
  const nav = useNavigation<NativeStackNavigationProp<Record<string, object>>>()
  const top = useTop()
  const all = acts.filter((act): act is BarAct => !!act)
  // The bar is told when what it shows changes, not each time the page draws.
  const latest = useRef({ all, back, menu })
  latest.current = { all, back, menu }
  const look = JSON.stringify([
    !!back,
    !!menu,
    all.map(({ label, icon, main, disabled }) => [
      label,
      symbolOf(icon),
      main,
      disabled,
    ]),
  ])
  useLayoutEffect(() => {
    const ios = Platform.OS === "ios"
    const goBack = latest.current.back && (() => latest.current.back?.())
    const press = (at: number) => () => latest.current.all[at]?.onPress()
    const words = (
      <Words
        title={title}
        bare={bare}
        root={root}
        lead={lead}
        top={root ? top : undefined}
        beside={latest.current.all.length}
        menu={latest.current.menu && (() => latest.current.menu?.())}
      />
    )
    const small = !!note && (
      <Text
        maxFontSizeMultiplier={1.4}
        style={[layout.detail, { color: c.muted, paddingHorizontal: 6 }]}
      >
        {note}
      </Text>
    )
    nav.setOptions({
      ...barOptions(c),
      ...(color && {
        headerStyle: { backgroundColor: ios ? "transparent" : color },
      }),
      title,
      // Android makes its own larger with the phone's text, past its bar. An
      // iPhone centers its own, which leaves a long name half of the room.
      headerTitle: ios ? "" : () => words,
      headerBackVisible: ios && !goBack && !root,
      unstable_headerLeftItems: !ios
        ? undefined
        : () => [
            ...(goBack
              ? [
                  {
                    type: "button" as const,
                    label: "Back",
                    accessibilityLabel: "Back",
                    icon: {
                      type: "sfSymbol" as const,
                      name: "chevron.backward" as const,
                    },
                    onPress: goBack,
                  },
                ]
              : []),
            { type: "custom", element: words, hidesSharedBackground: true },
          ],
      headerLeft:
        // Android leaves another gap after its own arrow than after one that is
        // the page's, so each page draws it.
        ios || root
          ? undefined
          : () => (
              <View style={{ marginLeft: -12, marginRight: 8 }}>
                <Action
                  compact
                  icon={ArrowLeft}
                  label="Back"
                  onPress={goBack ?? (() => nav.goBack())}
                />
              </View>
            ),
      unstable_headerRightItems: !ios
        ? undefined
        : () => [
            ...(small
              ? [
                  {
                    type: "custom" as const,
                    element: small,
                    hidesSharedBackground: true,
                  },
                ]
              : []),
            ...latest.current.all.map(
              ({ label, icon, main, disabled }, at): HeaderButton => {
                const symbol = symbolOf(icon)
                return {
                  type: "button",
                  label,
                  accessibilityLabel: label,
                  icon: symbol && { type: "sfSymbol", name: symbol },
                  variant: main && !disabled ? "prominent" : "plain",
                  tintColor: main ? c.primary : c.ink,
                  labelStyle: {
                    fontFamily: font.strong,
                    fontSize: 16,
                    // Apple's own is too faint to read on this paper.
                    ...(disabled && { color: c.muted }),
                  },
                  disabled,
                  onPress: () => {
                    growFrom("bar")
                    press(at)()
                  },
                }
              }
            ),
          ],
      headerRight:
        ios || !(small || latest.current.all.length)
          ? undefined
          : () => (
              <View
                style={[
                  layout.row,
                  { gap: 0, marginRight: latest.current.all.length ? -10 : -3 },
                ]}
              >
                {small}
                {latest.current.all.map(({ label, icon, disabled }, at) => (
                  <Action
                    key={label}
                    compact={!!icon}
                    icon={icon}
                    label={label}
                    disabled={disabled}
                    onPress={press(at)}
                  />
                ))}
              </View>
            ),
    })
  }, [nav, c, title, bare, root, lead, note, color, look, top])
  return null
}

type WordsProps = {
  title: string
  bare: boolean
  root: boolean
  lead?: ReactNode
  /** Where a place's page says that something takes the name's place. */
  top?: Top
  /** How many buttons it shares the bar with. */
  beside: number
  menu?: () => void
}

/** What a bar says: a name, or what took its place as the page scrolled. */
function Words({ top, ...name }: WordsProps) {
  return top ? <Trading top={top} {...name} /> : <Name {...name} />
}

/** From 0 to 1 and back, as something comes and goes. */
function useShown(on: boolean) {
  const still = useStill()
  const [shown] = useState(() => new Animated.Value(on ? 1 : 0))
  useEffect(() => {
    Animated.timing(shown, {
      toValue: on ? 1 : 0,
      duration: still ? 0 : 180,
      easing: ease,
      useNativeDriver: true,
    }).start()
  }, [shown, on, still])
  return shown
}

function Trading({ top, ...name }: WordsProps & { top: Top }) {
  const { width } = useWindowDimensions()
  const { past, row } = useTopState(top)
  const up = past && !!row
  const shown = useShown(up)
  if (!row) return <Name {...name} />
  return (
    <View
      style={{
        // The edges, the buttons and the gaps between them.
        width: width - 36 - 46 * name.beside,
        height: 44,
        justifyContent: "center",
      }}
    >
      <Animated.View
        pointerEvents={up ? "none" : "auto"}
        accessibilityElementsHidden={up}
        importantForAccessibility={up ? "no-hide-descendants" : "auto"}
        style={{
          opacity: shown.interpolate({
            inputRange: [0, 0.6],
            outputRange: [1, 0],
            extrapolate: "clamp",
          }),
          transform: [
            {
              translateY: shown.interpolate({
                inputRange: [0, 1],
                outputRange: [0, -10],
              }),
            },
          ],
        }}
      >
        <Name {...name} />
      </Animated.View>
      <Animated.View
        pointerEvents={up ? "box-none" : "none"}
        accessibilityElementsHidden={!up}
        importantForAccessibility={up ? "auto" : "no-hide-descendants"}
        style={[
          StyleSheet.absoluteFill,
          {
            justifyContent: "center",
            opacity: shown,
            transform: [
              {
                translateY: shown.interpolate({
                  inputRange: [0, 1],
                  outputRange: [16, 0],
                }),
              },
            ],
          },
        ]}
      >
        {row}
      </Animated.View>
    </View>
  )
}

/** A screen's name, with an arrow after it when there is a menu behind it. */
function Name({
  title,
  bare,
  root,
  lead,
  beside,
  menu,
}: Omit<WordsProps, "top">) {
  const c = useColors()
  const { width } = useWindowDimensions()
  const large = root && !lead
  const shown = useShown(!bare)
  if (bare && !menu) return null
  return (
    <Pressable
      disabled={!menu}
      onPress={(event) => {
        growFrom(event.currentTarget)
        menu?.()
      }}
      hitSlop={6}
      accessibilityRole={menu ? "button" : "header"}
      accessibilityLabel={menu ? title + ", Menu" : undefined}
      style={({ pressed }) => [
        layout.row,
        {
          gap: 8,
          minHeight: 44,
          opacity: pressed ? 0.6 : 1,
        },
        // An iPhone's bar gives it all the room it asks for.
        Platform.OS === "ios" && {
          // The edges, Back, the buttons and the gaps between them.
          maxWidth: width - (root ? 24 : 76) - (beside ? 38 + 46 * beside : 16),
        },
      ]}
    >
      {lead}
      {!bare && (
        <Animated.Text
          numberOfLines={1}
          // An iPhone's own doesn't grow at all.
          maxFontSizeMultiplier={
            large ? 1.2 : Platform.OS === "ios" ? 1.15 : 1.4
          }
          style={[
            large ? layout.display : layout.heading,
            // As large as Android's own.
            Platform.OS === "android" &&
              !root && { fontSize: 20, lineHeight: 28, letterSpacing: 0 },
            { color: c.ink, flexShrink: 1, opacity: shown },
          ]}
        >
          {title}
        </Animated.Text>
      )}
      {menu && (
        <View style={{ marginLeft: -3 }}>
          <ChevronDown size={18} color={c.muted} />
        </View>
      )}
    </Pressable>
  )
}

/**
 * The bar of what opens over the whole screen, such as a file. The phone's own
 * bar is under that, so this one is drawn.
 */
export function ViewerTop({
  title,
  sub,
  close,
  inner = false,
  dark = false,
  right,
}: {
  title?: string
  sub?: string
  close: () => void
  /** It leads back to what it opened from, still over the same screen. */
  inner?: boolean
  /** Over a photo. */
  dark?: boolean
  right?: ReactNode
}) {
  const c = useColors()
  const ios = Platform.OS === "ios"
  const tone = dark ? "#fff" : c.ink
  const align = { textAlign: ios ? "center" : "left" } as const
  return (
    <View
      style={[
        layout.bar,
        { gap: 8, paddingHorizontal: ios ? 16 : 4 },
        // Close is where Back is on other screens.
        ios && { minHeight: 44, marginBottom: 10 },
      ]}
    >
      {ios ? (
        <FloatingButton
          icon={inner ? ChevronLeft : X}
          label={inner ? "Back" : "Close"}
          dark={dark || undefined}
          onPress={close}
        />
      ) : (
        <Action
          compact
          icon={ArrowLeft}
          label="Back"
          tone={tone}
          onPress={close}
        />
      )}
      <View
        style={[
          layout.fill,
          // In the middle of the screen, not of what Close leaves.
          ios && !right && { marginRight: 52 },
        ]}
      >
        {!!title && (
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            maxFontSizeMultiplier={1.4}
            style={[
              sub ? layout.label : layout.heading,
              align,
              { color: tone },
            ]}
          >
            {title}
          </Text>
        )}
        {!!sub && (
          <Text
            maxFontSizeMultiplier={1.4}
            style={[layout.small, align, { color: tone, opacity: 0.7 }]}
          >
            {sub}
          </Text>
        )}
      </View>
      {ios && right ? (
        <Floating touch dark={dark || undefined} style={{ borderRadius: 22 }}>
          {right}
        </Floating>
      ) : (
        right
      )}
    </View>
  )
}
