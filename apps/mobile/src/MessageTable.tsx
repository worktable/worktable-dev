import { useState, type ReactNode } from "react"
import { ScrollView, useWindowDimensions, View } from "react-native"
import Maximize from "lucide-react-native/icons/maximize-2"
import { BlockButton } from "./CodeBlock"
import { Sideways } from "./controls"
import { radius, FullScreen, ViewerTop, useColors, useLarge } from "./ui"

/**
 * A message's table: ruled rows that scroll sideways when they're wider than
 * the message, with Expand for the whole screen.
 */
export function MessageTable({
  rows,
  widths,
}: {
  rows: ReactNode[][]
  /** Each column's longest cell and longest word, at a text size of 1. */
  widths: { line: number; word: number }[]
}) {
  const c = useColors()
  const { width, fontScale } = useWindowDimensions()
  const size = 15 * fontScale
  const most = useLarge() ? width - 62 : 270
  const [room, measure] = useState(0)
  const [open, expand] = useState(false)
  // A long cell wraps rather than running on past several screens, but no word
  // does: a column is never narrower than its longest.
  const columns = widths.map(
    ({ line, word }, index) =>
      Math.ceil(Math.max(word * size, Math.min(most, line * size))) +
      (index ? 30 : 15)
  )
  const total = columns.reduce((a, b) => a + b, 0)
  const wide = room > 0 && total > room + 1
  const table = (
    <View style={{ borderBottomWidth: 1, borderColor: c.line, width: total }}>
      {rows.map((row, index) => (
        <View
          key={index}
          style={{
            flexDirection: "row",
            borderTopWidth: index ? 1 : 0,
            borderColor: c.line,
          }}
        >
          {row.map((cell, column) => (
            <View
              key={column}
              style={{
                width: columns[column],
                paddingVertical: index ? 11.25 : 9.75,
                paddingLeft: column ? 15 : 0,
                paddingRight: 15,
              }}
            >
              {cell}
            </View>
          ))}
        </View>
      ))}
    </View>
  )
  return (
    <View
      style={{ minWidth: Math.min(240, total) }}
      onLayout={(event) => measure(event.nativeEvent.layout.width)}
    >
      <Sideways scrollEnabled={wide}>{table}</Sideways>
      {wide && (
        <View
          style={{
            position: "absolute",
            top: 5,
            right: 0,
            borderRadius: radius.small,
            borderWidth: 1,
            borderColor: c.line,
            backgroundColor: c.card,
          }}
        >
          <BlockButton
            icon={Maximize}
            label="Expand Table"
            onPress={() => expand(true)}
          />
        </View>
      )}
      {open && (
        <FullScreen close={() => expand(false)}>
          <ViewerTop title="Table" close={() => expand(false)} />
          <ScrollView contentContainerStyle={{ paddingBottom: 24 }}>
            <ScrollView horizontal contentContainerStyle={{ padding: 16 }}>
              {table}
            </ScrollView>
          </ScrollView>
        </FullScreen>
      )}
    </View>
  )
}
