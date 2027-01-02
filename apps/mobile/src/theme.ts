import { useColorScheme } from "react-native"
import { usePref } from "./prefs"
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
    /** A card, a field or a flat button on the page. */
    panel: color(m.panel),
    /** The quiet edge around a card. */
    panelEdge: color(m.cardBorder),
    /** What rises over the page: a sheet. */
    card: color(m.overlay),
    chat: color(theme.conversation[mode].background),
    bubble: color(dark ? theme.conversation.dark.muted : m.muted),
    ink: color(m.foreground),
    reading: color(m.readingForeground),
    muted: color(m.mutedForeground),
    /** A row under the finger, and the well behind an icon. */
    press: color(m.decorative),
    primary,
    /** The fill of code, reactions and Doc links in a message. */
    inset: color(m.surfaceInset),
    selected: color(
      dark ? theme.conversation.dark["surface-selected"] : m.selected
    ),
    /** Behind the icon of the place that is open. */
    here: color(m.selected),
    codeFill: primary + (dark ? "2e" : "29"),
    mentionFill: primary + "1a",
    quoteRule: primary + "66",
    line: color(m.border),
    edge: color(m.borderInputHover),
    focus: color(theme.accents.primaryText[mode]),
    /** A folder's icon. */
    folder: color(theme.accents.primaryText[mode]) + "99",
    contrast: theme.brand.appIconMark,
    /** The web app's primary key: a lit face that stands on a thin edge. */
    key: {
      face: primary,
      top: color(button.primaryFaceTop),
      bottom: color(button.primaryFaceBottom),
      highlight: color(button.primaryHighlight),
      edge: color(button.primaryEdge),
      shadow: color(button.primaryShadow),
      ambient: color(button.primaryAmbientShadow),
    },
    /** How strongly a day shows on the two-week tracker. */
    levels: [0.05, 0.15, 0.3, 0.5, 0.76].map(
      (share) =>
        color(m.foreground) +
        Math.round(share * 255)
          .toString(16)
          .padStart(2, "0")
    ),
    bronze: color(theme.accents.bronze[mode]),
    warning: color(theme.status.destructive[mode]),
    /** Behind a line a change adds, and one it takes away. */
    added: color(theme.status.success[mode]) + "1f",
    removed: color(theme.status.destructive[mode]) + "1f",
    backdrop: color(theme.elevation[mode].navigationBackdrop),
    recognition: (id: string, chosen?: string) => {
      const r = theme.recognition[recognitionColor(chosen, id)][mode]
      return { ink: color(r.ink), soft: color(r.soft), solid: color(r.solid) }
    },
  }
}
export const light = palette("light"),
  dark = palette("dark")
/** Android forgets a chosen look when the app is left and opened again. */
export function useColors() {
  const [look] = usePref("look")
  const phone = useColorScheme()
  return (look ?? phone) === "dark" ? dark : light
}
export const font = {
  medium: "GeneralMedium",
  strong: "GeneralSemibold",
  mono: "JetBrainsMono",
}
