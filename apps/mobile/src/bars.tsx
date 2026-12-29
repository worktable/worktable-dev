import type { ReactNode } from "react"
import { Pressable, StyleSheet, Text, View } from "react-native"
import { useIsFocused } from "@react-navigation/native"
import type { LucideIcon } from "lucide-react-native"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import House from "lucide-react-native/icons/house"
import Inbox from "lucide-react-native/icons/inbox"
import Layers from "lucide-react-native/icons/layers"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Plus from "lucide-react-native/icons/plus"
import { Action, keyFinish } from "./controls"
import { layout } from "./layout"
import type { Page } from "./model.ts"
import { useFoot } from "./Notice"
import { font, useColors } from "./theme"

/**
 * The top of every screen. A place, such as a tab, a Space or a folder, has
 * its name in the display type. A thing, such as a thread or a Doc, doesn't.
 */
export function Top({
  title,
  sub,
  place = false,
  leading,
  back,
  right,
  onPress,
  menu = false,
  hint,
}: {
  title: string
  sub?: string
  place?: boolean
  leading?: ReactNode
  back?: () => void
  right?: ReactNode
  onPress?: () => void
  /** Shows that the name opens a menu. */
  menu?: boolean
  /** Said after the name, where pressing it leads somewhere. */
  hint?: string
}) {
  const c = useColors()
  return (
    <View
      style={[
        layout.bar,
        {
          paddingLeft: back ? 4 : 16,
          paddingRight: 6,
          // Keeps larger words off the line under them.
          paddingVertical: 4,
          borderColor: c.line,
        },
      ]}
    >
      {back && (
        <Action compact icon={ChevronLeft} label="Back" onPress={back} />
      )}
      <Pressable
        style={({ pressed }) => [
          layout.row,
          layout.fill,
          { minHeight: 44, opacity: pressed ? 0.6 : 1 },
        ]}
        disabled={!onPress}
        onPress={onPress}
        accessibilityRole={onPress ? "button" : "header"}
        accessibilityLabel={menu ? title + ", Menu" : undefined}
        accessibilityHint={hint}
      >
        {leading}
        <View style={{ flexShrink: 1 }}>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.4}
            // A long name gets a little smaller before it's cut short.
            adjustsFontSizeToFit={place}
            minimumFontScale={0.8}
            style={[place ? layout.place : layout.title, { color: c.ink }]}
          >
            {title}
          </Text>
          {!!sub && (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.4}
              style={[layout.small, { color: c.muted }]}
            >
              {sub}
            </Text>
          )}
        </View>
        {menu && (
          <View style={{ marginLeft: -4 }}>
            <ChevronDown size={16} color={c.muted} />
          </View>
        )}
      </Pressable>
      {right}
    </View>
  )
}

export const tabs: [Page, LucideIcon][] = [
  ["Home", House],
  ["Inbox", Inbox],
  ["Threads", MessagesSquare],
  ["Spaces", Layers],
]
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
  useFoot(useIsFocused() && c.raised)
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        borderTopWidth: StyleSheet.hairlineWidth,
        borderColor: c.line,
        backgroundColor: c.raised,
        paddingLeft: 4,
        paddingRight: 16,
        paddingVertical: 6,
      }}
    >
      {tabs.map(([title, Icon]) => {
        const on = page === title
        const color = on ? c.focus : c.muted
        return (
          <Pressable
            key={title}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => select(title)}
            style={({ pressed }) => [
              layout.fill,
              layout.target,
              { gap: 3, minHeight: 48, opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <Icon size={22} color={color} strokeWidth={on ? 2.2 : 1.8} />
            {title === "Inbox" && count > 0 && (
              <View
                style={{
                  position: "absolute",
                  top: -2,
                  left: "55%",
                  paddingHorizontal: 4,
                  minWidth: 18,
                  height: 18,
                  borderRadius: 9,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: c.key.face,
                  borderWidth: 1,
                  borderColor: c.raised,
                }}
              >
                <Text
                  maxFontSizeMultiplier={1}
                  style={[
                    layout.small,
                    {
                      color: c.contrast,
                      fontFamily: font.strong,
                      fontSize: 11,
                    },
                  ]}
                >
                  {count > 99 ? "99+" : count}
                </Text>
              </View>
            )}
            <Text
              maxFontSizeMultiplier={1.3}
              style={[
                layout.small,
                { color, fontFamily: on ? font.strong : font.medium },
              ]}
            >
              {title}
            </Text>
          </Pressable>
        )
      })}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={page === "Threads" ? "New Thread" : "Create"}
        onPress={create}
        style={({ pressed }) => [
          layout.target,
          { marginLeft: 10, width: 48, borderRadius: 14 },
          keyFinish(c.key, pressed),
        ]}
      >
        <Plus size={22} color={c.contrast} strokeWidth={2.1} />
      </Pressable>
    </View>
  )
}
