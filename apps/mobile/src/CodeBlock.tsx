import { useEffect, useState, type ComponentProps } from "react"
import { Pressable, ScrollView, Text, View } from "react-native"
import { setStringAsync } from "expo-clipboard"
import Check from "lucide-react-native/icons/check"
import Copy from "lucide-react-native/icons/copy"
import WrapText from "lucide-react-native/icons/text-wrap"
import type { LucideIcon } from "lucide-react-native"
import { codeLanguageName } from "../../../packages/ui/src/lib/code-language"
import { usePref } from "./prefs"
import { font, useColors } from "./theme"

export function BlockButton({
  icon: Icon,
  label,
  active,
  onPress,
}: {
  icon: LucideIcon
  label: string
  active?: boolean
  onPress: () => void
}) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={
        active === undefined ? undefined : { selected: active }
      }
      hitSlop={{ top: 8, bottom: 8, left: 1, right: 1 }}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 34,
        height: 28,
        borderRadius: 6,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: pressed ? c.field : undefined,
      })}
    >
      <Icon size={14} color={active ? c.focus : c.muted} />
    </Pressable>
  )
}

/**
 * Scrolls sideways, as tall as what's in it. A ScrollView grows to fill what
 * it's in, which made a bubble holding one far too tall.
 */
export const Sideways = (props: ComponentProps<typeof ScrollView>) => (
  <ScrollView horizontal {...props} style={{ flexGrow: 0, flexShrink: 0 }} />
)

/** Code with its language, and the web app's Wrap and Copy. */
export function CodeBlock({
  code,
  language,
}: {
  code: string
  language?: string
}) {
  const c = useColors()
  const [wrap, setWrap] = usePref("wrap")
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const lines = code.split("\n")
  const text = (
    <Text
      selectable
      style={{
        fontFamily: font.mono,
        fontSize: 13.125,
        lineHeight: 19.7,
        includeFontPadding: false,
        color: c.reading,
        paddingHorizontal: 13,
        paddingVertical: 10,
      }}
    >
      {code}
    </Text>
  )
  return (
    <View
      style={{
        backgroundColor: c.inset,
        borderRadius: 8,
        overflow: "hidden",
        // Room for its lines in a bubble, which is as wide as what's in it.
        minWidth: Math.min(
          240,
          26 + 8 * Math.max(...lines.map((text) => text.length))
        ),
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          height: 36,
          paddingTop: 4,
          paddingLeft: 16,
          paddingRight: 6,
        }}
      >
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            fontFamily: font.medium,
            fontSize: 12,
            letterSpacing: 0.24,
            includeFontPadding: false,
            color: c.muted,
          }}
        >
          {codeLanguageName(language)}
        </Text>
        <BlockButton
          icon={WrapText}
          label="Wrap Lines"
          active={!!wrap}
          onPress={() => setWrap(!wrap)}
        />
        <BlockButton
          icon={copied ? Check : Copy}
          label={copied ? "Copied" : "Copy"}
          onPress={() => void setStringAsync(code).then(() => setCopied(true))}
        />
      </View>
      {wrap ? text : <Sideways>{text}</Sideways>}
    </View>
  )
}
