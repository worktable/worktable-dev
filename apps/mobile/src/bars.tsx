import type { ReactNode } from "react"
import { Platform, Pressable, Text, View } from "react-native"
import ArrowLeft from "lucide-react-native/icons/arrow-left"
import type { LucideIcon } from "lucide-react-native"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import House from "lucide-react-native/icons/house"
import Inbox from "lucide-react-native/icons/inbox"
import Layers from "lucide-react-native/icons/layers"
import MessagesSquare from "lucide-react-native/icons/messages-square"
import Compose from "lucide-react-native/icons/square-pen"
import Plus from "lucide-react-native/icons/plus"
import { Action, keyFinish } from "./controls"
import { layout } from "./layout"
import type { Page } from "./model.ts"
import { useColors } from "./theme"

export const BackIcon = Platform.OS === "ios" ? ChevronLeft : ArrowLeft

/** Only interactive titles show a chevron. Metadata belongs to the page or its menu. */
export function Top({
  title,
  left,
  leading,
  back,
  right,
  onPress,
  hint,
}: {
  title: string
  left?: ReactNode
  leading?: ReactNode
  back?: () => void
  right?: ReactNode
  onPress?: () => void
  /** Said after the name, where pressing it leads somewhere. */
  hint?: string
}) {
  const c = useColors()
  return (
    <View
      style={[
        layout.bar,
        {
          paddingLeft: back || left ? 4 : 16,
          paddingRight: 6,
          paddingVertical: 4,
        },
      ]}
    >
      {left}
      {back && <Action compact icon={BackIcon} label="Back" onPress={back} />}
      <Pressable
        style={({ pressed }) => [
          layout.row,
          layout.fill,
          Platform.OS === "ios" && { justifyContent: "center" },
          {
            minHeight: Platform.OS === "ios" ? 44 : 48,
            opacity: pressed ? 0.6 : 1,
          },
        ]}
        disabled={!onPress}
        onPress={onPress}
        accessibilityRole={onPress ? "button" : "header"}
        accessibilityLabel={onPress ? title + ", Menu" : undefined}
        accessibilityHint={hint}
      >
        {leading}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.6}
          style={[layout.heading, { color: c.ink, flexShrink: 1 }]}
        >
          {title}
        </Text>
        {onPress && (
          <View style={{ marginLeft: -4 }}>
            <ChevronDown size={16} color={c.muted} />
          </View>
        )}
      </Pressable>
      {right}
    </View>
  )
}

export const tabs: [Exclude<Page, "Notes">, LucideIcon][] = [
  ["Home", House],
  ["Inbox", Inbox],
  ["Threads", MessagesSquare],
  ["Spaces", Layers],
]

/** A command, separate from the four destinations. */
export function CreateButton({
  onPress,
  thread = false,
}: {
  onPress: () => void
  thread?: boolean
}) {
  const c = useColors()
  const Icon = thread ? Compose : Plus
  const label = thread ? "New Thread" : "Create"
  if (Platform.OS === "ios")
    return <Action compact icon={Icon} label={label} onPress={onPress} />
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [
        layout.target,
        {
          position: "absolute",
          bottom: 16,
          right: 16,
          width: 56,
          height: 56,
          borderRadius: 16,
          elevation: 4,
        },
        keyFinish(c.key, pressed),
      ]}
    >
      <Icon size={24} color={c.contrast} />
    </Pressable>
  )
}
