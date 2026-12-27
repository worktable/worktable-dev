import {
  Animated,
  Keyboard,
  Platform,
  type GestureResponderEvent,
  PanResponder,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  Modal,
  KeyboardAvoidingView,
  ScrollView,
  View,
} from "react-native"
import X from "lucide-react-native/icons/x"
import Check from "lucide-react-native/icons/check"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import AppWindow from "lucide-react-native/icons/app-window"
import File from "lucide-react-native/icons/file"
import FileArchive from "lucide-react-native/icons/file-archive"
import FileAudio from "lucide-react-native/icons/file-audio"
import FileCode from "lucide-react-native/icons/file-code"
import FileImage from "lucide-react-native/icons/file-image"
import FileSpreadsheet from "lucide-react-native/icons/file-spreadsheet"
import FileVideo from "lucide-react-native/icons/file-video"
import Paperclip from "lucide-react-native/icons/paperclip"
import Pencil from "lucide-react-native/icons/pencil"
import Presentation from "lucide-react-native/icons/presentation"
import FileText from "lucide-react-native/icons/file-text"
import Folder from "lucide-react-native/icons/folder"
import House from "lucide-react-native/icons/house"
import Inbox from "lucide-react-native/icons/inbox"
import MessageSquare from "lucide-react-native/icons/message-square"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Plus from "lucide-react-native/icons/plus"
import Layers from "lucide-react-native/icons/layers"
import Users from "lucide-react-native/icons/users"
import {
  AGENT_PLATFORMS,
  isAgentPlatformId,
  platformForName,
} from "../../../packages/types/src/agent-platforms"
import {
  agentLogoFileForIcon,
  agentLogoFit,
} from "../../web/src/lib/agent-logos"
import { participantInitials } from "../../../packages/types/src/recognition"
import { filePolicy } from "../../../packages/types/src/file-types"
import type { LucideIcon } from "lucide-react-native"
import type { Kind, Page, Row } from "./model.ts"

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
import { useIsFocused } from "@react-navigation/native"
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context"
import { SvgXml } from "react-native-svg"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import { font, useColors } from "./theme"
export { useColors } from "./theme"
import { useKnown } from "./session"
const tabs: [Page, LucideIcon][] = [
  ["Home", House],
  ["Inbox", Inbox],
  ["Threads", MessagesSquare],
  ["Spaces", Layers],
]
const fileIcons = {
  image: FileImage,
  spreadsheet: FileSpreadsheet,
  document: FileText,
  presentation: Presentation,
  audio: FileAudio,
  video: FileVideo,
  code: FileCode,
  archive: FileArchive,
  file: Paperclip,
}
/** The icon the web app's sidebar gives the same Doc. */
export function docIcon(format?: string, path?: string): LucideIcon {
  if (format === "worktable.html") return AppWindow
  if (format === "worktable.quickdraw") return Pencil
  if (format === "worktable.markdown") return File
  if (format === "worktable.file")
    return fileIcons[filePolicy(path ?? "", "icon")]
  return FileText
}
const glyph: Partial<Record<Kind, LucideIcon>> = {
  space: Folder,
  thread: MessagesSquare,
  comment: MessageSquare,
  review: Users,
  request: Inbox,
}

export const layout = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  inset: { paddingHorizontal: 16 },
  section: { marginTop: 22 },
  bar: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 12,
  },
  heading: {
    fontFamily: "Fraunces",
    fontSize: 26,
    lineHeight: 34,
    letterSpacing: -0.2,
    includeFontPadding: false,
  },
  title: {
    fontFamily: font.strong,
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: 0.1,
    includeFontPadding: false,
  },
  label: {
    fontSize: 15,
    fontFamily: font.medium,
    lineHeight: 21,
    letterSpacing: 0.2,
    includeFontPadding: false,
  },
  caption: {
    fontFamily: font.book,
    fontSize: 13,
    lineHeight: 18,
    letterSpacing: 0.22,
    includeFontPadding: false,
  },
  detail: {
    fontFamily: font.book,
    fontSize: 15,
    lineHeight: 22,
    letterSpacing: 0.26,
    includeFontPadding: false,
  },
  button: {
    minHeight: 44,
    minWidth: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 22,
  },
  field: {
    fontFamily: font.book,
    letterSpacing: 0.25,
    includeFontPadding: false,
    paddingHorizontal: 15,
    minHeight: 48,
    fontSize: 16,
    borderRadius: 12,
    borderWidth: 1,
  },
  key: { paddingHorizontal: 19, borderWidth: StyleSheet.hairlineWidth },
  item: {
    minHeight: 56,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
  },
  mark: { height: 30, width: 30 },
  symbol: {
    height: 32,
    width: 32,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  pad: { paddingVertical: 17, gap: 9 },
  icon: {
    height: 44,
    width: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  center: {
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },
})

export function Brand() {
  return (
    <Image
      source={require("../../web/public/pwa-192x192.png") as number}
      style={layout.mark}
    />
  )
}

export function Action({
  label,
  icon: Icon,
  onPress,
  primary = false,
  disabled = false,
  compact = false,
  tone,
}: {
  label: string
  icon?: LucideIcon
  onPress: () => void
  primary?: boolean
  disabled?: boolean
  compact?: boolean
  tone?: string
}) {
  const c = useColors()
  const color = primary ? c.contrast : (tone ?? (compact ? c.ink : c.focus))
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        layout.button,
        layout.row,
        !compact && { paddingHorizontal: 10 },
        primary && [
          layout.key,
          {
            backgroundColor: c.key,
            borderColor: c.rim,
          },
        ],
        compact && { width: 44, paddingHorizontal: 0 },
        { opacity: disabled ? (primary ? 0.78 : 0.56) : pressed ? 0.7 : 1 },
      ]}
    >
      {Icon && (
        <Icon color={color} size={compact ? 22 : 18} strokeWidth={1.9} />
      )}
      {!compact && <Text style={[layout.label, { color }]}>{label}</Text>}
    </Pressable>
  )
}

export function Navigation({
  page,
  select,
  create,
  count,
}: {
  page: Page
  select: (page: Page) => void
  create: () => void
  count: number
}) {
  const c = useColors()
  return (
    <View
      style={[
        layout.row,
        {
          borderTopWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
          backgroundColor: c.raised,
          paddingLeft: 4,
          paddingRight: 16,
          paddingVertical: 7,
          gap: 0,
        },
      ]}
    >
      {tabs.map(([title, Icon]) => {
        const color = page === title ? c.focus : c.muted
        return (
          <Pressable
            key={title}
            accessibilityRole="tab"
            accessibilityState={{ selected: page === title }}
            onPress={() => select(title)}
            style={[layout.fill, layout.button, { gap: 3, minHeight: 48 }]}
          >
            <Icon
              size={22}
              color={color}
              strokeWidth={page === title ? 2.3 : 1.8}
            />
            {title === "Inbox" && count > 0 && (
              <View
                style={{
                  position: "absolute",
                  top: -3,
                  left: "55%",
                  paddingHorizontal: 4,
                  minWidth: 18,
                  height: 18,
                  borderRadius: 10,
                  alignItems: "center",
                  backgroundColor: c.key,
                  borderWidth: 1,
                  borderColor: c.paper,
                }}
              >
                <Text
                  style={{
                    color: c.contrast,
                    fontFamily: font.strong,
                    fontSize: 11,
                    lineHeight: 15,
                  }}
                >
                  {count > 99 ? "99+" : count}
                </Text>
              </View>
            )}
            <Text
              maxFontSizeMultiplier={1.3}
              style={{
                fontSize: 12,
                color,
                fontFamily: page === title ? font.strong : font.medium,
              }}
            >
              {title}
            </Text>
          </Pressable>
        )
      })}
      <View style={{ marginLeft: 10, alignItems: "center" }}>
        <Action
          label={page === "Threads" ? "New Thread" : "Create"}
          icon={Plus}
          primary
          compact
          onPress={create}
        />
      </View>
    </View>
  )
}

export function SectionTitle({ title }: { title: string }) {
  const c = useColors()
  return (
    <Text
      accessibilityRole="header"
      style={[
        layout.title,
        layout.inset,
        layout.section,
        { color: c.ink, marginBottom: 6 },
      ]}
    >
      {title}
    </Text>
  )
}

function Match({ value, query }: { value: string; query?: string }) {
  const c = useColors()
  const term = query?.trim()
  if (!term) return value
  const index = value.toLowerCase().indexOf(term.toLowerCase())
  if (index < 0) return value
  return (
    <>
      {value.slice(0, index)}
      <Text style={{ color: c.focus, fontFamily: font.strong }}>
        {value.slice(index, index + term.length)}
      </Text>
      {value.slice(index + term.length)}
    </>
  )
}

export function RowLink({
  title,
  detail,
  onPress,
  onLongPress,
  icon: Icon = FileText,
  photo,
  at,
  leading,
  trailing,
  highlight,
}: {
  title: string
  detail?: string
  onPress: () => void
  onLongPress?: () => void
  icon?: LucideIcon
  photo?: string
  at?: number
  leading?: ReactNode
  trailing?: ReactNode
  highlight?: string
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [
        layout.item,
        { backgroundColor: pressed ? c.field : undefined },
      ]}
    >
      {leading ??
        (photo ? (
          <Image style={layout.symbol} source={{ uri: photo }} />
        ) : (
          <View style={layout.symbol}>
            <Icon color={c.muted} size={21} strokeWidth={1.7} />
          </View>
        ))}
      <View
        style={[
          layout.row,
          layout.fill,
          {
            borderBottomColor: c.line,
            borderBottomWidth: StyleSheet.hairlineWidth,
            paddingVertical: 10,
            minHeight: 52,
          },
        ]}
      >
        <View style={layout.fill}>
          <Text
            style={[layout.label, { color: c.ink, fontSize: 16 }]}
            numberOfLines={2}
          >
            <Match value={title} query={highlight} />
          </Text>
          {!!detail && (
            <Text
              numberOfLines={2}
              style={[
                layout.caption,
                { fontSize: 14, lineHeight: 20, color: c.muted, marginTop: 3 },
              ]}
            >
              <Match value={detail} query={highlight} />
            </Text>
          )}
        </View>
        {trailing ??
          (at ? <Time at={at} /> : <ChevronRight size={16} color={c.muted} />)}
      </View>
    </Pressable>
  )
}

export function Entry({
  row,
  space,
  open,
}: {
  row: Row
  space?: Row
  open: (path: string) => void
}) {
  return (
    <RowLink
      {...row}
      leading={space && <SpaceIcon row={space} />}
      icon={glyph[row.kind] ?? docIcon(row.format, row.pathInSpace)}
      onPress={() => open(row.path)}
    />
  )
}

export function Empty({
  title,
  body,
  icon: Icon = Check,
  action,
}: {
  title: string
  body?: string
  icon?: LucideIcon
  action?: { label: string; onPress: () => void }
}) {
  const c = useColors()
  return (
    <View style={[layout.center, { paddingTop: 60 }]}>
      <Icon size={30} strokeWidth={1.5} color={c.muted} />
      <Text style={[layout.title, { color: c.ink, textAlign: "center" }]}>
        {title}
      </Text>
      {!!body && (
        <Text style={[layout.detail, { color: c.muted, textAlign: "center" }]}>
          {body}
        </Text>
      )}
      {action && <Action {...action} />}
    </View>
  )
}

export function stamp(at: number) {
  const date = new Date(at),
    now = new Date()
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) /
      86400000
  )
  if (days === 0)
    return date.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    })
  if (days === 1) return "Yesterday"
  return date.toLocaleDateString(
    undefined,
    days < 7 ? { weekday: "short" } : { month: "short", day: "numeric" }
  )
}
export function Time({ at }: { at: number }) {
  const c = useColors()
  return (
    <Text style={[layout.caption, { fontSize: 12, color: c.muted }]}>
      {stamp(at)}
    </Text>
  )
}
export function Top({
  title,
  sub,
  leading,
  back,
  right,
  onPress,
}: {
  title: string
  sub?: string
  leading?: ReactNode
  back: () => void
  right?: ReactNode
  onPress?: () => void
}) {
  const c = useColors()
  return (
    <View
      style={[
        layout.bar,
        {
          paddingHorizontal: 4,
          gap: 4,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
        },
      ]}
    >
      <Action compact icon={ChevronLeft} label="Back" onPress={back} />
      {leading && <View style={{ marginRight: 6 }}>{leading}</View>}
      <Pressable
        style={{ flex: 1, minHeight: 44, justifyContent: "center" }}
        disabled={!onPress}
        onPress={onPress}
        accessibilityRole={onPress ? "button" : "header"}
      >
        <Text numberOfLines={1} style={[layout.title, { color: c.ink }]}>
          {title}
        </Text>
        {!!sub && (
          <Text numberOfLines={1} style={[layout.caption, { color: c.muted }]}>
            {sub}
          </Text>
        )}
      </Pressable>
      {right}
    </View>
  )
}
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
function ZoomPhoto({ uri }: { uri: string }) {
  const [position, move] = useState({ x: 0, y: 0, scale: 1 })
  const bounds = useRef({ width: 0, height: 0 })
  const gesture = useRef({ x: 0, y: 0, d: 0, at: position })
  const lastTap = useRef(0)
  function points(e: GestureResponderEvent) {
    const [a, b] = e.nativeEvent.touches
    if (!a) return { x: 0, y: 0, d: 0 }
    if (!b) return { x: a.pageX, y: a.pageY, d: 0 }
    return {
      x: (a.pageX + b.pageX) / 2,
      y: (a.pageY + b.pageY) / 2,
      d: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY),
    }
  }
  function start(e: GestureResponderEvent) {
    const p = points(e)
    if (p.d) lastTap.current = 0
    gesture.current = { ...p, at: position }
  }
  function drag(e: GestureResponderEvent) {
    const { x, y, d } = points(e),
      g = gesture.current
    if (!!d !== !!g.d) {
      start(e)
      return
    }
    const scale = Math.min(
      5,
      Math.max(1, d ? (g.at.scale * d) / g.d : g.at.scale)
    )
    const limit = (size: number, delta: number) =>
      Math.sign(delta) * Math.min(Math.abs(delta), (size * (scale - 1)) / 2)
    move({
      scale,
      x: limit(bounds.current.width, g.at.x + x - g.x),
      y: limit(bounds.current.height, g.at.y + y - g.y),
    })
    lastTap.current = 0
  }
  return (
    <View
      style={[layout.fill, { overflow: "hidden" }]}
      onLayout={(e) => {
        bounds.current = e.nativeEvent.layout
      }}
      accessibilityRole="image"
      accessibilityLabel="Photo"
      onStartShouldSetResponder={() => true}
      onResponderGrant={start}
      onResponderStart={start}
      onResponderMove={drag}
      onResponderRelease={(e) => {
        const { pageX, pageY } = e.nativeEvent,
          g = gesture.current
        if (g.d || Math.hypot(pageX - g.x, pageY - g.y) > 12) return
        const now = Date.now()
        if (now - lastTap.current < 310) {
          move({ x: 0, y: 0, scale: position.scale === 1 ? 2.5 : 1 })
          lastTap.current = 0
        } else lastTap.current = now
      }}
    >
      <Image
        source={{ uri }}
        resizeMode="contain"
        style={{
          flex: 1,
          transform: [
            { translateX: position.x },
            { translateY: position.y },
            { scale: position.scale },
          ],
        }}
      />
    </View>
  )
}
export function Photo({ uri, close }: { uri: string; close: () => void }) {
  return (
    <FullScreen dark close={close}>
      <View style={[layout.bar, { justifyContent: "flex-end" }]}>
        <Action
          compact
          icon={X}
          label="Close Photo"
          tone="#fff"
          onPress={close}
        />
      </View>
      {Platform.OS === "android" ? (
        <ZoomPhoto uri={uri} />
      ) : (
        <ScrollView
          contentContainerStyle={{ flexGrow: 1 }}
          maximumZoomScale={5}
          minimumZoomScale={1}
          centerContent
        >
          <Image source={{ uri }} resizeMode="contain" style={{ flex: 1 }} />
        </ScrollView>
      )}
    </FullScreen>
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
        { backgroundColor: c.field, color: c.ink, borderColor: c.line },
        props.style,
      ]}
    />
  )
}

export function Sheet({
  title,
  close,
  children,
}: {
  title?: string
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
            borderTopLeftRadius: 26,
            borderTopRightRadius: 26,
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
              <Text
                style={[
                  layout.title,
                  layout.inset,
                  { color: c.ink, marginVertical: 9 },
                ]}
              >
                {title}
              </Text>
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
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        layout.item,
        {
          gap: 16,
          backgroundColor: pressed ? c.field : undefined,
          opacity: disabled ? 0.45 : 1,
        },
      ]}
    >
      <Icon color={color} size={21} strokeWidth={1.8} />
      <Text style={[layout.label, { color, fontSize: 16, flexShrink: 1 }]}>
        {label}
      </Text>
      {!!detail && (
        <Text
          style={[layout.detail, { color: c.muted, marginLeft: "auto" }]}
          numberOfLines={1}
        >
          {detail}
        </Text>
      )}
    </Pressable>
  )
}
declare const require: {
  (path: string): unknown
  context(
    dir: string,
    recursive: boolean,
    match: RegExp
  ): { (name: string): number; keys(): string[] }
}
// metro.config.js writes both: every Lucide icon by name, including the names
// older releases used, and the packaged product marks.
const icons = require("../.expo/icons") as Record<string, () => LucideIcon>
const logos = require("../.expo/agent-logos") as Record<string, string>
/** A Lucide icon by the name the web app gives it. */
export function symbol(key?: string) {
  const name = key?.replaceAll("-", "").toLowerCase()
  return name && Object.hasOwn(icons, name) ? icons[name]!() : undefined
}
export function SpaceIcon({
  row,
  size = 36,
  bare = false,
}: {
  row: Row
  size?: number
  bare?: boolean
}) {
  const c = useColors().recognition(row.spaceId || row.title, row.color)
  const Icon = symbol(row.symbol) ?? Folder
  return (
    <View
      style={[
        layout.symbol,
        {
          height: size,
          width: size,
          borderRadius: size / 4,
          backgroundColor: bare ? "transparent" : c.soft,
        },
      ]}
    >
      <Icon
        color={c.ink}
        size={bare ? size : Math.round(size * 0.62)}
        strokeWidth={1.8}
      />
    </View>
  )
}

const pictures = require.context(
  "../../web/public/agent-logos",
  false,
  /\.png$/
)
const pictureNames = new Set(pictures.keys())
/** A picture kept by this Worktable. It loads with the phone's own session. */
function Picture({
  path,
  size,
  radius,
  children,
}: {
  path?: string
  size: number
  radius: number
  children: ReactNode
}) {
  const { origin } = useKnown()
  const [failed, fail] = useState<string>()
  if (!path || failed === path) return children
  return (
    <Image
      source={{ uri: origin + path }}
      onError={() => fail(path)}
      style={{ width: size, height: size, borderRadius: radius }}
    />
  )
}

/** This Worktable's mark: its logo, else its initial on its color. */
export function WorktableTile({ size = 30 }: { size?: number }) {
  const { origin, workspace } = useKnown()
  const c = useColors()
  const { name, color, logo } = workspace
  if (!origin) return <Brand />
  const tint = c.recognition(workspace.id || name, color ?? undefined)
  const Icon = logo?.kind === "icon" ? symbol(logo.icon) : undefined
  return (
    <Picture
      path={
        logo?.kind === "image" ? "/api/workspace/logo/" + logo.hash : undefined
      }
      size={size}
      radius={size / 4}
    >
      <View
        style={{
          width: size,
          height: size,
          borderRadius: size / 4,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: tint.solid,
        }}
      >
        {Icon ? (
          <Icon size={size * 0.6} color="white" />
        ) : (
          <Text
            maxFontSizeMultiplier={1.2}
            style={{
              color: "white",
              includeFontPadding: false,
              fontFamily: font.strong,
              fontSize: size * 0.5,
            }}
          >
            {name.trim().charAt(0).toUpperCase() || "W"}
          </Text>
        )}
      </View>
    </Picture>
  )
}

/** Someone's picture, the same one the web app shows them with. */
export function Avatar({
  name,
  id,
  platform: given,
  icon: chosen,
  size = 40,
}: {
  name: string
  id?: string
  platform?: string
  icon?: string | null
  size?: number
}) {
  const c = useColors()
  const known = useKnown().workspace.presentations?.[id ?? ""]
  const person = !!known && !known.platform && !given
  const icon = chosen ?? known?.icon ?? undefined
  const platform = given ?? known?.platform ?? platformForName(name)
  // People keep their color when they change their name.
  const who = (person && (known.id ?? id)) || name || "?"
  const tint = c.recognition(who)
  const initials = person ? name.trim().charAt(0) : participantInitials(name)
  const file = icon
    ? agentLogoFileForIcon(icon)
    : isAgentPlatformId(platform)
      ? AGENT_PLATFORMS[platform].logo
      : null
  const png =
    file && pictureNames.has("./" + file) ? pictures("./" + file) : undefined
  const xml = file && Object.hasOwn(logos, file) ? logos[file] : undefined
  const Icon = symbol(icon)
  const fit = file && agentLogoFit(file)
  const width = size * (fit === "fill" ? 1 : fit === "inset" ? 0.88 : 0.66)
  return (
    <Picture
      path={
        person && known.photo
          ? `/api/profile/photos/${encodeURIComponent(who)}/${known.photo}`
          : undefined
      }
      size={size}
      radius={size / 2}
    >
      <View
        style={{
          height: size,
          width: size,
          borderRadius: size / 2,
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          backgroundColor:
            xml || png ? c.contrast : Icon ? tint.soft : tint.solid,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: c.edge,
        }}
      >
        {png ? (
          <Image
            source={png}
            style={{ width, height: width }}
            resizeMode="contain"
          />
        ) : xml ? (
          <SvgXml xml={xml} width={width} height={width} />
        ) : Icon ? (
          <Icon size={size * 0.57} color={tint.ink} />
        ) : (
          <Text
            maxFontSizeMultiplier={1.35}
            style={{
              color: "white",
              includeFontPadding: false,
              fontFamily: font.strong,
              fontSize: size * (initials.length > 1 ? 0.36 : 0.43),
            }}
          >
            {initials.toUpperCase() || "?"}
          </Text>
        )}
      </View>
    </Picture>
  )
}
