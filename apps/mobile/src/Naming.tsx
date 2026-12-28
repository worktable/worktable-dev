import { useState, type ReactNode } from "react"
import { Text, View } from "react-native"
import { Action } from "./controls"
import { layout as s } from "./layout"
import { SheetField } from "./Sheet"
import { useColors } from "./theme"

type Naming = {
  label: string
  value?: string
  /** What was written before the form was left for another. */
  draft?: string
  typed?: (name: string) => void
  max: number
  action?: string
  /** A name can be left out, and the thing gets one of its own. */
  optional?: boolean
  /** What else there is to choose, under the name. */
  children?: ReactNode
  /** What is wrong with a name, if anything. */
  check?: (name: string) => string | undefined
  /** Answers with what went wrong, which shows under the name. */
  save: (name: string) => Promise<string | undefined | void> | void
  close: () => void
}

/**
 * One line to name something with. It stays open until the name is saved, so
 * a failure never costs what was typed.
 */
export function NameForm({
  label,
  value = "",
  draft = value,
  typed,
  max,
  action = "Save",
  optional = false,
  children,
  check,
  save,
  close,
}: Naming) {
  const c = useColors()
  const [text, set] = useState(draft)
  const [busy, saving] = useState(false)
  const [problem, report] = useState<string>()
  const next = text.trim()
  async function done() {
    if (busy || (!next && !optional)) return
    if (value && next === value) return close()
    const wrong = check?.(next)
    if (wrong) return report(wrong)
    saving(true)
    const failed = await save(next)
    if (!failed) return close()
    report(failed)
    saving(false)
  }
  return (
    <View style={[s.inset, { gap: 10, paddingTop: 2 }]}>
      <SheetField
        // A name that is there is usually replaced. A new one goes on.
        selectTextOnFocus={!!value}
        placeholder={label}
        value={text}
        maxLength={max}
        editable={!busy}
        onChangeText={(text) => {
          set(text)
          typed?.(text)
          report(undefined)
        }}
        returnKeyType="done"
        submitBehavior="submit"
        onSubmitEditing={() => void done()}
      />
      {!!problem && (
        <Text
          accessibilityRole="alert"
          style={[s.detail, { color: c.warning }]}
        >
          {problem}
        </Text>
      )}
      {!!children && <View style={{ marginHorizontal: -16 }}>{children}</View>}
      <View style={{ alignItems: "flex-end" }}>
        <Action
          primary
          label={action}
          disabled={busy || (!next && !optional)}
          onPress={() => void done()}
        />
      </View>
    </View>
  )
}
