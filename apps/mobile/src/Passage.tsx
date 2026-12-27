import { useState } from "react"
import { Platform, processColor, TextInput, type ViewProps } from "react-native"
import { requireNativeView } from "expo"
import { layout, useColors } from "./ui"

type Range = { start: number; end: number }
const ReadOnlyPassage =
  Platform.OS === "android"
    ? requireNativeView<
        ViewProps & {
          body: string
          ink: ReturnType<typeof processColor>
          highlight: ReturnType<typeof processColor>
          onPassage: (event: { nativeEvent: Range }) => void
          onPassageSize: (event: { nativeEvent: { height: number } }) => void
        }
      >("WorktableDevice")
    : undefined

export function Passage({
  text,
  select,
}: {
  text: string
  select: (value: string) => void
}) {
  const c = useColors()
  const [height, resize] = useState(48)
  function update({ start, end }: Range) {
    const selected = text.slice(start, end).trim()
    if (selected) select(selected)
  }
  if (ReadOnlyPassage)
    return (
      <ReadOnlyPassage
        body={text}
        ink={processColor(c.reading)}
        highlight={processColor(c.focus + "55")}
        style={{ height }}
        onPassage={({ nativeEvent }) => update(nativeEvent)}
        onPassageSize={({ nativeEvent }) => resize(nativeEvent.height)}
      />
    )
  return (
    <TextInput
      value={text}
      multiline
      scrollEnabled={false}
      showSoftInputOnFocus={false}
      autoCorrect={false}
      caretHidden
      selectionColor={c.focus}
      accessibilityLabel="Passage"
      style={[
        layout.detail,
        { fontSize: 16, lineHeight: 25, color: c.reading, padding: 0 },
      ]}
      onSelectionChange={({ nativeEvent }) => update(nativeEvent.selection)}
    />
  )
}
