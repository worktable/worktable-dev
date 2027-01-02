import { createContext, useContext, useState, type ReactNode } from "react"
import { Platform, View, type StyleProp, type ViewStyle } from "react-native"
import { useHeaderHeight } from "@react-navigation/elements"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useInRoom, useTyping } from "./KeyboardRoom"
import { useClearance } from "./Notice"

export type Sides = {
  top: number
  bottom: number
  /** Names stand over the top, so nothing may show through behind them. */
  firm?: boolean
}
/**
 * What covers a screen's top and bottom. Its content goes on behind that, and
 * starts and ends clear of it.
 */
export const Edges = createContext<Sides>({ top: 0, bottom: 0 })
export const useEdges = () => useContext(Edges)

/**
 * Finds what covers the screen it is in. An iPhone's top bar floats over the
 * page. Android's stands above it. `bar` is the tab bar, where there is one.
 */
export function ScreenEdges({
  bar,
  children,
}: {
  /** From the bottom of the screen to the top of the tab bar. */
  bar?: number
  children: ReactNode
}) {
  const insets = useSafeAreaInsets()
  const header = useHeaderHeight()
  const inRoom = useInRoom()
  // The keyboard covers what is at the bottom, and the page ends above it.
  const typing = useTyping() && !inRoom
  const top =
    Platform.OS === "ios"
      ? Math.max(header, insets.top)
      : header
        ? 0
        : insets.top
  const bottom = typing ? 0 : (bar ?? insets.bottom)
  return <Edges value={{ top, bottom }}>{children}</Edges>
}

/** For a page that doesn't scroll behind the bars: it stays between them. */
export function Between({
  bottom = true,
  style,
  children,
}: {
  bottom?: boolean
  style?: StyleProp<ViewStyle>
  children: ReactNode
}) {
  const edges = useEdges()
  return (
    <View
      style={[
        {
          flex: 1,
          paddingTop: edges.top,
          paddingBottom: bottom ? edges.bottom : 0,
        },
        style,
      ]}
    >
      <Edges value={{ top: 0, bottom: bottom ? 0 : edges.bottom }}>
        {children}
      </Edges>
    </View>
  )
}

/**
 * Keeps a row under the top bar, such as what narrows a list, and what answers
 * a page at its bottom. The page goes on behind both.
 */
export function Pinned({
  row,
  tall: guess = 0,
  foot,
  children,
}: {
  row?: ReactNode
  /** How tall the row is, until it has been measured. */
  tall?: number
  foot?: ReactNode
  children: ReactNode
}) {
  const { top, bottom, firm } = useEdges()
  const [tall, measure] = useState(guess)
  const [low, setLow] = useState(0)
  const end = foot ? Math.max(low, bottom) : bottom
  useClearance(end - bottom)
  return (
    <View style={{ flex: 1 }}>
      <Edges
        value={{
          top: row ? top + tall : top,
          bottom: end,
          firm: !!row || firm,
        }}
      >
        {children}
      </Edges>
      {row && (
        <View
          pointerEvents="box-none"
          onLayout={(event) => measure(event.nativeEvent.layout.height)}
          style={{ position: "absolute", top, left: 0, right: 0 }}
        >
          {row}
        </View>
      )}
      {foot && (
        <View
          pointerEvents="box-none"
          onLayout={(event) => setLow(event.nativeEvent.layout.height)}
          style={{
            position: "absolute",
            bottom: 0,
            left: 0,
            right: 0,
            paddingBottom: bottom,
          }}
        >
          {foot}
        </View>
      )}
    </View>
  )
}
