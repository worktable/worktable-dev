import {
  Children,
  Fragment,
  isValidElement,
  type ComponentProps,
  type ReactNode,
} from "react"
import { StyleSheet, Text, View } from "react-native"
import type { LucideIcon } from "lucide-react-native"
import FileText from "lucide-react-native/icons/file-text"
import { Action, PressRow } from "./controls"
import { edge, inset, layout } from "./layout"
import { font, useColors } from "./theme"

/** A row for a screen reader, which would spell out faces and dots. */
export const spoken = (...parts: (string | number | false | undefined)[]) =>
  parts.filter((part) => part || part === 0).join(", ")

/** Names a part of a page. What it can lead to stands across from it. */
export function SectionTitle({
  title,
  action,
}: {
  title: string
  action?: ReactNode
}) {
  const c = useColors()
  return (
    <View
      style={[
        layout.row,
        layout.inset,
        { marginTop: 28, marginBottom: 6, minHeight: 28 },
      ]}
    >
      <Text
        accessibilityRole="header"
        style={[layout.heading, layout.fill, { color: c.ink }]}
      >
        {title}
      </Text>
      {action}
    </View>
  )
}

/** The line between two rows. It starts where their words do. */
export function Divider({ from = "face" }: { from?: keyof typeof inset }) {
  const c = useColors()
  return (
    <View
      style={{
        height: StyleSheet.hairlineWidth,
        marginLeft: inset[from],
        marginRight: edge,
        backgroundColor: c.line,
      }}
    />
  )
}
export const FaceDivider = () => <Divider />
export const IconDivider = () => <Divider from="icon" />

/** Rows that aren't in a list of their own, with the lines between them. */
export function Rows({
  from = "icon",
  children,
}: {
  from?: keyof typeof inset
  children: ReactNode
}) {
  return Children.toArray(children)
    .filter(isValidElement)
    .map((row, index) => (
      <Fragment key={row.key}>
        {index > 0 && <Divider from={from} />}
        {row}
      </Fragment>
    ))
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

/**
 * The row most lists are made of: what it is, its name, and what is worth
 * knowing before opening it.
 */
export function RowLink({
  title,
  detail,
  onPress,
  onLongPress,
  icon: Icon = FileText,
  tone,
  at,
  count,
  leading,
  trailing,
  highlight,
  lines = 2,
}: {
  title: string
  detail?: string
  onPress: () => void
  onLongPress?: ComponentProps<typeof PressRow>["onLongPress"]
  icon?: LucideIcon
  /** The icon's color, where it says something. */
  tone?: string
  at?: number
  /** How many things are inside. */
  count?: number
  leading?: ReactNode
  trailing?: ReactNode
  highlight?: string
  lines?: number
}) {
  const c = useColors()
  return (
    <PressRow
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityLabel={spoken(title, count, detail, !!at && stamp(at))}
      style={layout.item}
    >
      {leading ?? <Icon color={tone ?? c.muted} size={22} strokeWidth={1.7} />}
      <View style={layout.fill}>
        <View style={[layout.row, { gap: 8 }]}>
          <Text
            style={[layout.label, { color: c.ink, flexShrink: 1 }]}
            numberOfLines={lines}
          >
            <Match value={title} query={highlight} />
          </Text>
          {count !== undefined && (
            <Text style={[layout.small, { color: c.muted }]}>{count}</Text>
          )}
        </View>
        {!!detail && (
          <Text
            numberOfLines={lines}
            style={[layout.detail, { color: c.muted, marginTop: 2 }]}
          >
            <Match value={detail} query={highlight} />
          </Text>
        )}
      </View>
      {trailing}
      {!!at && (
        <View style={{ minWidth: 50, alignItems: "flex-end" }}>
          <Time at={at} />
        </View>
      )}
    </PressRow>
  )
}

/** Nothing here, or something wrong, and what to do about it if anything. */
export function Empty({
  title,
  body,
  icon: Icon,
  action,
}: {
  title: string
  body?: string
  icon: LucideIcon
  action?: { label: string; icon?: LucideIcon; onPress: () => void }
}) {
  const c = useColors()
  return (
    <View style={[layout.center, { paddingTop: 72, gap: 0 }]}>
      <Icon size={28} strokeWidth={1.6} color={c.muted} />
      <Text
        style={[
          layout.title,
          { color: c.ink, textAlign: "center", marginTop: 14 },
        ]}
      >
        {title}
      </Text>
      {!!body && (
        <Text
          style={[
            layout.body,
            { color: c.muted, textAlign: "center", marginTop: 4 },
          ]}
        >
          {body}
        </Text>
      )}
      {action && (
        <View style={{ marginTop: 18 }}>
          <Action outline {...action} />
        </View>
      )}
    </View>
  )
}

/** "9:42" today, "Yesterday", a weekday this week, then a date. */
export function stamp(at: number) {
  const date = new Date(at),
    now = new Date()
  const days = Math.round(
    (new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) /
      86400000
  )
  if (days <= 0)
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
    <Text
      numberOfLines={1}
      style={[
        layout.small,
        { color: c.muted, flexShrink: 0, fontVariant: ["tabular-nums"] },
      ]}
    >
      {stamp(at)}
    </Text>
  )
}
