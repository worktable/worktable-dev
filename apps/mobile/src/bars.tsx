import { useLayoutEffect, useRef, type ReactNode } from "react"
import {
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import { useNavigation } from "@react-navigation/native"
import type {
  NativeStackNavigationOptions,
  NativeStackNavigationProp,
} from "@react-navigation/native-stack"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import type { LucideIcon } from "lucide-react-native"
import ArrowLeft from "lucide-react-native/icons/arrow-left"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import Ellipsis from "lucide-react-native/icons/ellipsis"
import EllipsisVertical from "lucide-react-native/icons/ellipsis-vertical"
import House from "lucide-react-native/icons/house"
import Inbox from "lucide-react-native/icons/inbox"
import Layers from "lucide-react-native/icons/layers"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Plus from "lucide-react-native/icons/plus"
import Compose from "lucide-react-native/icons/square-pen"
import X from "lucide-react-native/icons/x"
import { Action, keyFinish } from "./controls"
import { Floating, FloatingButton } from "./Glass"
import { layout } from "./layout"
import type { Page } from "./model.ts"
import { font, useColors } from "./theme"

type HeaderItem = ReturnType<
  NonNullable<NativeStackNavigationOptions["unstable_headerRightItems"]>
>[number]
type HeaderButton = Extract<HeaderItem, { type: "button" }>
/** An icon by the name Apple gives it. */
export type SFSymbol = Extract<
  NonNullable<HeaderButton["icon"]>,
  { type: "sfSymbol" }
>["name"]

/** Something to press at the end of a screen's bar. */
export type BarAct = {
  label: string
  /** Without one, the bar shows its words. */
  icon?: LucideIcon
  /** The same icon on an iPhone. */
  symbol?: SFSymbol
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
  onPress,
  back,
  note,
  acts = [],
  menu,
  color,
}: {
  title: string
  /** Leaves the name out, for as long as the page shows it. */
  bare?: boolean
  /** One of the places in the tab bar: its name is large, where Back would be. */
  root?: boolean
  /** Before the name, such as a Space's icon. Keep it between draws. */
  lead?: ReactNode
  /** What pressing the name opens. Only a place has this. */
  onPress?: () => void
  /** Instead of going back at once. */
  back?: () => void
  /** A few words at the end, such as how far along someone is. */
  note?: string
  acts?: (BarAct | false | undefined)[]
  /** Everything else that can be done here. */
  menu?: () => void
  /** The page's own, where it isn't the usual paper. */
  color?: string
}) {
  const c = useColors()
  const nav = useNavigation<NativeStackNavigationProp<Record<string, object>>>()
  const all = [
    ...acts.filter((act): act is BarAct => !!act),
    ...(menu
      ? [
          {
            label: "More",
            icon: Platform.OS === "ios" ? Ellipsis : EllipsisVertical,
            symbol: "ellipsis" as const,
            onPress: menu,
          },
        ]
      : []),
  ]
  // The bar is told when what it shows changes, not each time the page draws.
  const latest = useRef({ all, back, onPress })
  latest.current = { all, back, onPress }
  const look = JSON.stringify([
    !!back,
    !!onPress,
    all.map(({ label, symbol, main, disabled }) => [
      label,
      symbol,
      main,
      disabled,
    ]),
  ])
  useLayoutEffect(() => {
    const ios = Platform.OS === "ios"
    const goBack = latest.current.back && (() => latest.current.back?.())
    const press = (at: number) => () => latest.current.all[at]?.onPress()
    const words = (
      <Name
        title={title}
        root={root}
        lead={lead}
        beside={latest.current.all.length}
        onPress={latest.current.onPress && (() => latest.current.onPress?.())}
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
    // Android makes its own larger with the phone's text, past its bar.
    const custom = root || !!lead || !ios
    nav.setOptions({
      ...barOptions(c),
      ...(color && {
        headerStyle: { backgroundColor: ios ? "transparent" : color },
      }),
      title,
      headerTitle: bare || (root && ios) ? "" : custom ? () => words : title,
      headerBackVisible: goBack || root || !ios ? false : undefined,
      unstable_headerLeftItems: !ios
        ? undefined
        : root
          ? () => [
              { type: "custom", element: words, hidesSharedBackground: true },
            ]
          : goBack
            ? () => [
                {
                  type: "button",
                  label: "Back",
                  accessibilityLabel: "Back",
                  icon: { type: "sfSymbol", name: "chevron.backward" },
                  onPress: goBack,
                },
              ]
            : undefined,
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
              ({ label, symbol, main, disabled }, at): HeaderButton => ({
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
                onPress: press(at),
              })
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
  }, [nav, c, title, bare, root, lead, note, color, look])
  return null
}

/** A screen's name, where it is more than words. */
function Name({
  title,
  root,
  lead,
  beside,
  onPress,
}: {
  title: string
  root: boolean
  lead?: ReactNode
  /** How many buttons it shares the bar with. */
  beside: number
  onPress?: () => void
}) {
  const c = useColors()
  const { width } = useWindowDimensions()
  const large = root && !lead
  return (
    <Pressable
      disabled={!onPress}
      onPress={onPress}
      accessibilityRole={onPress ? "button" : "header"}
      accessibilityLabel={onPress ? title + ", Menu" : undefined}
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
      <Text
        numberOfLines={1}
        // An iPhone's own doesn't grow at all.
        maxFontSizeMultiplier={large ? 1.2 : Platform.OS === "ios" ? 1.15 : 1.4}
        style={[
          large ? layout.display : layout.heading,
          // As large as Android's own.
          Platform.OS === "android" &&
            !root && { fontSize: 20, lineHeight: 28, letterSpacing: 0 },
          { color: c.ink, flexShrink: 1 },
        ]}
      >
        {title}
      </Text>
      {onPress && (
        <View style={{ marginLeft: -4 }}>
          <ChevronDown size={16} color={c.muted} />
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

export const tabs: [
  Exclude<Page, "Notes">,
  LucideIcon,
  SFSymbol,
  /** The one that is open. */
  SFSymbol,
][] = [
  ["Home", House, "house", "house.fill"],
  ["Inbox", Inbox, "tray", "tray.fill"],
  [
    "Threads",
    MessagesSquare,
    "bubble.left.and.bubble.right",
    "bubble.left.and.bubble.right.fill",
  ],
  ["Spaces", Layers, "square.stack", "square.stack.fill"],
]

/** Android's button to make something, over the corner a thumb reaches. */
export function CreateButton({
  onPress,
  thread = false,
  beside = false,
}: {
  onPress: () => void
  thread?: boolean
  /** It stands next to the tab bar, and not alone in the corner. */
  beside?: boolean
}) {
  const c = useColors()
  const { bottom } = useSafeAreaInsets()
  const Icon = thread ? Compose : Plus
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={thread ? "New Thread" : "Create"}
      onPress={onPress}
      style={({ pressed }) => [
        layout.target,
        { width: 56, height: 56, borderRadius: 18, elevation: 4 },
        !beside && { position: "absolute", bottom: 16 + bottom, right: 16 },
        keyFinish(c.key, pressed),
      ]}
    >
      <Icon size={24} color={c.contrast} />
    </Pressable>
  )
}
