import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react"
import {
  Animated,
  Platform,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native"
import { useHeaderHeight } from "@react-navigation/elements"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { useInRoom, useTyping } from "./KeyboardRoom"
import { ease, useStill } from "./motion"
import { useClearance } from "./Notice"
import { makeTop, BarTop, useTop, useTopState } from "./top"

export type Sides = {
  top: number
  bottom: number
  /** Names stand over the top, so nothing may show through behind them. */
  firm?: boolean
  /** How much of `top` is free again, as what was there moved into the bar. */
  freed?: number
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
  const [says] = useState(makeTop)
  return (
    <BarTop value={says}>
      <Edges value={{ top, bottom }}>{children}</Edges>
    </BarTop>
  )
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
 *
 * In one of the places, `up` is the same row made for the bar. It takes the
 * name's place there once the page has scrolled, and this one makes room.
 */
export function Pinned({
  row,
  up,
  tall: guess = 0,
  foot,
  children,
}: {
  row?: ReactNode
  up?: ReactNode
  /** How tall the row is, until it has been measured. */
  tall?: number
  foot?: ReactNode
  children: ReactNode
}) {
  const { top, bottom, firm } = useEdges()
  const bar = useTop()
  const { past } = useTopState(bar)
  const away = past && !!up
  const rises = !!up
  useLayoutEffect(() => {
    if (up) bar.set({ row: up })
  }, [bar, up])
  useLayoutEffect(() => {
    if (rises) return () => bar.set({ row: undefined })
  }, [bar, rises])
  const still = useStill()
  const [gone] = useState(() => new Animated.Value(away ? 1 : 0))
  useEffect(() => {
    Animated.timing(gone, {
      toValue: away ? 1 : 0,
      duration: still ? 0 : 180,
      easing: ease,
      useNativeDriver: true,
    }).start()
  }, [gone, away, still])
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
          firm: (!!row && !away) || firm,
          freed: row && away ? tall : 0,
        }}
      >
        {children}
      </Edges>
      {row && (
        <Animated.View
          pointerEvents={away ? "none" : "box-none"}
          accessibilityElementsHidden={away}
          importantForAccessibility={away ? "no-hide-descendants" : "auto"}
          onLayout={(event) => measure(event.nativeEvent.layout.height)}
          style={{
            position: "absolute",
            top,
            left: 0,
            right: 0,
            opacity: gone.interpolate({
              inputRange: [0, 0.7],
              outputRange: [1, 0],
              extrapolate: "clamp",
            }),
            transform: [{ translateY: Animated.multiply(gone, -tall) }],
          }}
        >
          {row}
        </Animated.View>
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
