import { useColorScheme } from "react-native"
import {
  oklchToHex,
  themeConfig as theme,
  type ThemeMode,
} from "../../../packages/ui/src/theme/theme-config"
import { recognitionColor } from "../../../packages/types/src/recognition"

function color(value: string) {
  const [hex, alpha] = value.replace(")", "").split(" / ")
  return (
    oklchToHex(hex + ")") +
    (alpha
      ? Math.round(parseFloat(alpha) * 2.55)
          .toString(16)
          .padStart(2, "0")
      : "")
  )
}
function palette(mode: ThemeMode) {
  const m = theme.modes[mode],
    button = theme.finishes[mode],
    dark = mode === "dark",
    primary = color(theme.accents.primary[mode])
  return {
    dark,
    paper: color(m.canvas),
    raised: color(m.raised),
    canvas: color(m.canvas),
    card: color(m.overlay),
    chat: color(theme.conversation[mode].background),
    bubble: color(dark ? theme.conversation.dark.muted : m.muted),
    ink: color(m.foreground),
    reading: color(m.readingForeground),
    muted: color(m.mutedForeground),
    field: color(m.decorative),
    primary,
    /** The fill of code, reactions and Doc links in a message. */
    inset: color(m.surfaceInset),
    selected: color(
      dark ? theme.conversation.dark["surface-selected"] : m.selected
    ),
    codeFill: primary + (dark ? "2e" : "29"),
    mentionFill: primary + "1a",
    quoteRule: primary + "66",
    line: color(m.border),
    edge: color(m.borderInputHover),
    focus: color(theme.accents.primaryText[mode]),
    key: color(button.primaryFaceTop),
    contrast: theme.brand.appIconMark,
    rim: color(button.primaryEdge),
    highlight: color(button.primaryHighlight),
    bronze: color(theme.accents.bronze[mode]),
    warning: color(theme.status.destructive[mode]),
    backdrop: color(theme.elevation[mode].navigationBackdrop),
    recognition: (id: string, chosen?: string) => {
      const r = theme.recognition[recognitionColor(chosen, id)][mode]
      return { ink: color(r.ink), soft: color(r.soft), solid: color(r.solid) }
    },
  }
}
export const light = palette("light"),
  dark = palette("dark")
export const useColors = () => (useColorScheme() === "dark" ? dark : light)
export const font = {
  book: "GeneralMedium",
  medium: "GeneralMedium",
  strong: "GeneralSemibold",
  display: "Fraunces",
  mono: "JetBrainsMono",
}
