import { createContext, useContext, type ReactNode } from "react"
import {
  Platform,
  Pressable,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import { Pinned } from "./edges"
import { PageScroll } from "./PageScroll"
import type { LucideIcon } from "lucide-react-native"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import ChevronRight from "lucide-react-native/icons/chevron-right"
import { ItemFace } from "./Inbox"
import { useTyping } from "./KeyboardRoom"
import type { Waiting } from "./model"
import {
  Action,
  layout as s,
  PressTile,
  radius,
  Sheet,
  Under,
  useColors,
  useFit,
  useLarge,
} from "./ui"

/** Where an item is open: among the others, or over the Doc it is about. */
export const ItemPlace = createContext<{
  /** To the ones beside it, when there are any. */
  steps?: { previous?: () => void; next?: () => void }
  /** It came up over something else, and this puts it away. */
  close?: () => void
  /** The Doc it came up over, which needs no link to itself. */
  over?: string
}>({})

/** To the one before or after, at either end of the last row. */
function Step({
  icon: Icon,
  label,
  go,
}: {
  icon: LucideIcon
  label: string
  go?: () => void
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !go }}
      disabled={!go}
      onPress={go}
      style={({ pressed }) => [
        s.target,
        {
          width: 48,
          height: 48,
          marginBottom: 2,
          borderRadius: 24,
          backgroundColor: pressed ? c.press : "transparent",
          opacity: go ? 1 : 0.25,
        },
      ]}
    >
      <Icon size={24} color={c.ink} strokeWidth={1.9} />
    </Pressable>
  )
}

/** One thing in the Inbox: who it is from, what it says, and what to press. */
export function ItemFrame({
  row,
  visit,
  aside,
  footer,
  children,
}: {
  row: Waiting
  /** Opens where it lives. */
  visit: () => void
  /** Lets it go without answering. */
  aside?: { label: string; run: () => void }
  /** The last thing to press or write in. It stays by the thumb. */
  footer?: ReactNode
  children: ReactNode
}) {
  const c = useColors()
  const { steps, close } = useContext(ItemPlace)
  // The writing has the whole row.
  const arrows = useTyping() ? undefined : steps
  const { width } = useWindowDimensions()
  const asideWidth = 0.45 * (width - 40)
  const from = (
    <View style={[s.row, { gap: 12, marginBottom: 20 }]}>
      <ItemFace row={row} />
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={row.opens}
        // Over a Doc it is where someone came from.
        disabled={!!close}
        onPress={visit}
        style={({ pressed }) => [
          s.fill,
          {
            minHeight: 44,
            justifyContent: "center",
            opacity: pressed ? 0.6 : 1,
          },
        ]}
      >
        <Text numberOfLines={1} style={[s.title, { color: c.ink }]}>
          {row.who}
        </Text>
        {!!row.place && (
          <Text numberOfLines={1} style={[s.detail, { color: c.muted }]}>
            {row.place}
          </Text>
        )}
      </Pressable>
      {aside && (
        <View style={{ marginRight: -10, flexShrink: 0, maxWidth: asideWidth }}>
          <Action
            label={aside.label}
            tone={c.muted}
            beside={width - asideWidth + 20}
            onPress={aside.run}
          />
        </View>
      )}
    </View>
  )
  if (close)
    return (
      <Sheet close={close} footer={footer}>
        <View style={{ paddingHorizontal: 20 }}>
          {from}
          {children}
        </View>
      </Sheet>
    )
  return (
    <Pinned
      foot={
        !!(footer || steps) && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "flex-end",
              gap: 2,
              paddingHorizontal: arrows ? 6 : 12,
              paddingBottom: 9,
            }}
          >
            {arrows && (
              <Step icon={ChevronLeft} label="Previous" go={arrows.previous} />
            )}
            <View style={s.fill}>{footer}</View>
            {arrows && (
              <Step icon={ChevronRight} label="Next" go={arrows.next} />
            )}
          </View>
        )
      }
    >
      <PageScroll
        // An iPhone has no other way to put its keyboard away.
        keyboardDismissMode={Platform.OS === "ios" ? "on-drag" : "none"}
        keyboardShouldPersistTaps="handled"
        directionalLockEnabled
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: 20,
          paddingTop: 16,
          paddingBottom: 12,
        }}
      >
        {from}
        {children}
      </PageScroll>
    </Pinned>
  )
}

/** What is asked, and what helps to decide. */
export function Asks({
  title,
  about,
}: {
  title: string
  about?: (string | undefined)[]
}) {
  const c = useColors()
  const fit = useFit()
  return (
    <>
      <Text
        accessibilityRole="header"
        maxFontSizeMultiplier={fit(title, 26, 40)}
        style={[s.display, { color: c.ink }]}
      >
        {title}
      </Text>
      {about?.map(
        (line) =>
          !!line && (
            <Text
              key={line}
              style={[s.body, { color: c.reading, marginTop: 10 }]}
            >
              {line}
            </Text>
          )
      )}
    </>
  )
}

/** One of several answers, big enough for a thumb. */
export function AnswerTile({
  label,
  note,
  badge,
  on = false,
  compact = false,
  onPress,
}: {
  label: string
  note?: string
  badge?: string
  on?: boolean
  compact?: boolean
  onPress: () => void
}) {
  const c = useColors()
  const large = useLarge()
  const fit = useFit()
  const mark = !!badge && (
    <View
      style={{
        maxWidth: large ? "100%" : "40%",
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 11,
        backgroundColor: c.press,
      }}
    >
      <Text style={[s.small, { color: c.muted }]}>{badge}</Text>
    </View>
  )
  return (
    <PressTile
      accessibilityState={{ selected: on }}
      onPress={onPress}
      style={[
        s.row,
        {
          gap: 12,
          minHeight: compact ? 48 : 56,
          paddingHorizontal: 14,
          paddingVertical: compact ? 9 : 11,
          borderRadius: compact ? radius.control : radius.card,
          borderWidth: 1,
          borderColor: on ? c.focus : c.panelEdge,
          backgroundColor: on ? c.focus + "18" : c.panel,
        },
      ]}
    >
      <View style={s.fill}>
        <Text
          maxFontSizeMultiplier={fit(label, 16, 86)}
          style={[s.label, { color: c.ink }]}
        >
          {label}
        </Text>
        {!!note && (
          <Text
            maxFontSizeMultiplier={fit(note, 14, 86)}
            style={[s.detail, { color: c.muted }]}
          >
            {note}
          </Text>
        )}
        {large && mark && <Under>{mark}</Under>}
      </View>
      {!large && mark}
    </PressTile>
  )
}
