import { StyleSheet, Text, View } from "react-native"
import type { ReactNode } from "react"
import { Action, Empty, layout as s, useColors } from "./ui"

/** A list that is as tall as its screen, so a short one still pulls down. */
export const listStyle = { flexGrow: 1, paddingBottom: 28 }

export function Failure({ retry }: { retry: () => void }) {
  return (
    <View style={s.center}>
      <Empty title="Couldn’t load this" />
      <Action label="Try Again" onPress={retry} />
    </View>
  )
}
/** A place for rows that are still being read. */
export function Busy({ round = false }: { round?: boolean }) {
  const c = useColors()
  const bar = (width: `${number}%`, height: number) => (
    <View style={{ width, height, backgroundColor: c.edge, borderRadius: 5 }} />
  )
  return (
    <View accessibilityLabel="Loading" style={[s.inset, { opacity: 0.6 }]}>
      {([80, 60, 72, 54] as const).map((width) => (
        <View key={width} style={[s.row, { height: 72, gap: 12 }]}>
          <View
            style={[
              s.symbol,
              { backgroundColor: c.edge },
              round && { width: 40, height: 40, borderRadius: 20 },
            ]}
          />
          <View style={[s.fill, { gap: 9 }]}>
            {bar(`${width}%`, 13)}
            {bar("48%", 10)}
          </View>
        </View>
      ))}
    </View>
  )
}
/** The line under a row's content, which starts where its text does. */
export function RowBody({ children }: { children: ReactNode }) {
  const c = useColors()
  return (
    <View
      style={[
        s.fill,
        {
          gap: 4,
          paddingVertical: 12,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderColor: c.line,
        },
      ]}
    >
      {children}
    </View>
  )
}
/** Something to say above a list, such as why it may be out of date. */
export function Notice({ children }: { children: string }) {
  const c = useColors()
  return (
    <Text
      accessibilityRole="alert"
      style={[s.inset, s.caption, { color: c.muted, paddingVertical: 8 }]}
    >
      {children}
    </Text>
  )
}
