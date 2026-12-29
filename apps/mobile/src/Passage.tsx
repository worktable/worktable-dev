import { TextInput } from "react-native"
import { layout, useColors } from "./ui"

/** A message's words to choose from, where they can't be selected in place. */
export function Passage({
  text,
  select,
}: {
  text: string
  select: (value: string) => void
}) {
  const c = useColors()
  return (
    <TextInput
      value={text}
      multiline
      scrollEnabled={false}
      // Only read, so holding a word selects it and nothing offers to replace it.
      editable={false}
      selectionColor={c.focus}
      accessibilityLabel="Passage"
      style={[layout.label, { lineHeight: 25, color: c.reading, padding: 0 }]}
      onSelectionChange={({ nativeEvent: { selection } }) => {
        const selected = text.slice(selection.start, selection.end).trim()
        if (selected) select(selected)
      }}
    />
  )
}
