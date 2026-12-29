import type { ReactElement } from "react"
import {
  Platform,
  processColor,
  useWindowDimensions,
  type ViewProps,
} from "react-native"
import { requireNativeView } from "expo"
import { useColors } from "./theme"

const TextMarks =
  Platform.OS !== "web"
    ? requireNativeView<ViewProps & { marks: number[][]; text: string }>(
        "WorktableDevice",
        "TextMarks"
      )
    : undefined

/** What inline code, a name and a Doc sit on, as the web app draws them. */
export function useMarks() {
  const c = useColors()
  const { fontScale } = useWindowDimensions()
  // Android grows these with the text by itself.
  const grownBy = (most = Infinity) =>
    Platform.OS === "ios" ? Math.min(fontScale, most) : 1
  // Color, corner, reach above and below the text's baseline and to its sides.
  const looks = [
    [c.codeFill, 4.5, 14.6, 5.4, 1],
    [c.mentionFill, 7.2, 15, 5, 2],
    [c.inset, 9.6, 17, 7.7, 2],
  ] as const
  // Phones fill behind text in plain rectangles. The text gets a background too
  // faint to see instead, and the rounded one is drawn where that is.
  const fill = (index: number) =>
    TextMarks ? c.paper + "0" + (index + 1) : looks[index]![0]
  const said = (
    [color, corner, above, below, side]: (typeof looks)[number],
    grown = grownBy()
  ) => [Number(processColor(color)), corner, above * grown, below * grown, side]
  return {
    /** Behind a name and a Doc in the message someone is writing. */
    writing: { mention: said(looks[1]), doc: said(looks[2]) },
    code: fill(0),
    mention: fill(1),
    doc: fill(2),
    /** A Doc's icon in a line. iOS sizes it by itself, and stands it lower than the letters. */
    icon: (size: number, leading: number, most?: number) => ({
      scale: grownBy(most),
      rise:
        Platform.OS === "ios"
          ? (leading / 2 - 0.385 * size) * grownBy(most) - 2.76
          : 0,
    }),
    /** Holds one text with marks in it, and `most` as its text has it. */
    around: (text: string, child: ReactElement, most?: number) =>
      TextMarks ? (
        <TextMarks
          text={text}
          marks={looks.map((look) =>
            said(
              look,
              // Android grows a mark by the whole text size, even where the
              // text itself stops at `most`.
              Platform.OS === "ios"
                ? grownBy(most)
                : Math.min(1, (most ?? fontScale) / fontScale)
            )
          )}
        >
          {child}
        </TextMarks>
      ) : (
        child
      ),
  }
}
