import { Platform, StyleSheet, useWindowDimensions } from "react-native"
import { wordOf } from "./letters"
import { font } from "./theme"

// The app's one scale. DESIGN.md says what each is for. A screen that needs a
// size that isn't here is usually showing something that has one already.

/** The page's side margin. */
export const edge = 16
/** Where a row's text starts, after a picture and after an icon. */
export const inset = { face: 64, icon: 50, none: edge }
export const radius = { small: 6, tile: 10, control: 12, card: 16, sheet: 24 }

/** A height made for words, grown for someone who reads them larger. */
export const useGrown = (height: number) =>
  Math.round(height * Math.max(1, useWindowDimensions().fontScale))

/** Above every size a phone offers outside its accessibility settings. */
const large = 1.4
/**
 * Whether text is so large that a name and what is across from it, such as its
 * time, no longer fit side by side. They go under each other then.
 */
export const useLarge = () => useWindowDimensions().fontScale > large

/** No letters are larger than this. A headline starts large, so it grows less. */
const biggest = 62
/**
 * How far some words can grow before the longest of them would break, for
 * `maxFontSizeMultiplier`. `beside` is what else is on the line: the page's
 * margins, unless it says more.
 */
export function useFit() {
  const { width, fontScale } = useWindowDimensions()
  return (words: string, size: number, beside = 2 * edge) => {
    if (fontScale <= large) return undefined
    const word = wordOf(words) * size
    return Math.max(large, Math.min(biggest / size, (width - beside) / word))
  }
}

const sans = { includeFontPadding: false, fontFamily: font.medium }

export const layout = StyleSheet.create({
  // ── Type ──
  /** The greeting, and the first words of a screen with nothing else on it. */
  display: {
    includeFontPadding: false,
    fontFamily: font.strong,
    fontSize: 26,
    lineHeight: 33,
    letterSpacing: -0.3,
  },
  /** Standalone titles and large previews. */
  place: {
    includeFontPadding: false,
    fontFamily: font.strong,
    fontSize: 21,
    lineHeight: 28,
    letterSpacing: -0.2,
  },
  /** The navigation title or a section heading. */
  heading: {
    includeFontPadding: false,
    fontFamily: font.strong,
    fontSize: 17,
    lineHeight: 24,
    letterSpacing: 0.1,
  },
  /** The name of a thing, in its bar or its sheet. */
  title: {
    includeFontPadding: false,
    fontFamily: font.strong,
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: 0.1,
  },
  /** A row's first line, a choice, a field. */
  label: { ...sans, fontSize: 16, lineHeight: 22, letterSpacing: 0.16 },
  /** Words to read. */
  body: { ...sans, fontSize: 15, lineHeight: 22, letterSpacing: 0.24 },
  /** What someone is writing. */
  writing: { ...sans, fontSize: 16, lineHeight: 23, letterSpacing: 0.28 },
  /** What stands under a row's first line. */
  detail: { ...sans, fontSize: 14, lineHeight: 20, letterSpacing: 0.2 },
  /** Times and counts. */
  small: { ...sans, fontSize: 12, lineHeight: 16, letterSpacing: 0.2 },

  // ── Layout ──
  fill: { flex: 1 },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  inset: { paddingHorizontal: edge },
  bar: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
  },
  /** A row people tap. */
  item: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: edge,
    paddingVertical: 9,
  },
  /** For an `item` whose text is large: its picture stays by its first line. */
  tall: { alignItems: "flex-start" },
  center: {
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    padding: 24,
  },

  // ── Controls ──
  /** The least a finger needs. */
  target: {
    minHeight: Platform.OS === "android" ? 48 : 44,
    minWidth: Platform.OS === "android" ? 48 : 44,
    alignItems: "center",
    justifyContent: "center",
  },
  field: {
    ...sans,
    letterSpacing: 0.16,
    fontSize: 16,
    paddingHorizontal: 14,
    minHeight: 48,
    borderRadius: radius.control,
    borderWidth: 1,
  },
})
