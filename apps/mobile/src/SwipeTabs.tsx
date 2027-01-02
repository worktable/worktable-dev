import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  Animated,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import PagerView from "react-native-pager-view"
import { Pinned } from "./edges"
import { layout, useFit } from "./layout"
import { useStill } from "./motion"
import { useColors } from "./theme"
import { InView } from "./top"

const Pager = Animated.createAnimatedComponent(PagerView)
const line = 100

/**
 * Views of one thing, side by side, as the web app's own SwipeTabs: a swipe
 * moves between them and the line under the names follows the finger. What a
 * tab holds is made when it first comes into view, and stays.
 *
 * The swipe is the phone's own pager. A ScrollView's `pagingEnabled` ignored
 * quick flicks on Android.
 */
export function SwipeTabs<Tab extends string>({
  label,
  tabs,
  value,
  onChange,
  rises = false,
}: {
  label: string
  tabs: { value: Tab; label: string; content: ReactNode }[]
  value: Tab
  onChange: (value: Tab) => void
  /** In one of the places: the names move into its bar as it scrolls. */
  rises?: boolean
}) {
  const c = useColors()
  const still = useStill()
  const { width } = useWindowDimensions()
  const fit = useFit()
  const index = Math.max(
    0,
    tabs.findIndex((tab) => tab.value === value)
  )
  // Where the pages are: 1.5 is halfway to the third.
  const [page] = useState(() => new Animated.Value(index))
  const [part] = useState(() => new Animated.Value(0))
  const [x] = useState(() => Animated.add(page, part))
  const [first] = useState(index)
  const [seen, see] = useState<readonly Tab[]>([value])
  const [names, measure] = useState<Record<number, number>>({})
  const pager = useRef<PagerView>(null)
  // The page in view, so a choice made by swiping isn't moved to again.
  const at = useRef(index)
  const shown = seen.includes(value) ? seen : [...seen, value]
  useEffect(() => {
    if (shown !== seen) see(shown)
    if (at.current === index) return
    at.current = index
    if (still) pager.current?.setPageWithoutAnimation(index)
    else pager.current?.setPage(index)
  })
  const stops = tabs.map((_, i) => i)
  const slot = width / tabs.length
  const wide = tabs.map((_, i) => (names[i] ?? 40) + 20)
  // The names stay on their one line, all the same size.
  const most = tabs.reduce<number | undefined>((least, tab) => {
    const own = fit(tab.label.replaceAll(" ", ""), 15, width - slot + 16)
    return own && Math.min(least ?? own, own)
  }, undefined)
  const settle = (next: number) => {
    if (next === at.current || !tabs[next]) return
    at.current = next
    onChange(tabs[next].value)
  }
  const nameOf = (tab: (typeof tabs)[number], i: number, inBar = false) => {
    const type = inBar ? layout.heading : layout.body
    return (
      <Pressable
        key={tab.value}
        accessibilityRole="tab"
        accessibilityState={{ selected: i === index }}
        onPress={() => onChange(tab.value)}
        style={({ pressed }) => [
          layout.target,
          inBar ? { paddingHorizontal: 8 } : [layout.fill, { minHeight: 46 }],
          { opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <View
          onLayout={(event) => {
            if (inBar) return
            const size = event.nativeEvent.layout.width
            measure((all) => (all[i] === size ? all : { ...all, [i]: size }))
          }}
        >
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={inBar ? 1.2 : most}
            style={[type, { color: c.muted }]}
          >
            {tab.label}
          </Text>
          <Animated.Text
            numberOfLines={1}
            maxFontSizeMultiplier={inBar ? 1.2 : most}
            accessibilityElementsHidden
            importantForAccessibility="no"
            style={[
              type,
              StyleSheet.absoluteFill,
              {
                color: c.ink,
                opacity: x.interpolate({
                  inputRange: [i - 1, i, i + 1],
                  outputRange: [0, 1, 0],
                  extrapolate: "clamp",
                }),
              },
            ]}
          >
            {tab.label}
          </Animated.Text>
        </View>
      </Pressable>
    )
  }
  const bar = (
    <View
      accessibilityRole="tablist"
      accessibilityLabel={label}
      style={{ flexDirection: "row" }}
    >
      {tabs.map((tab, i) => nameOf(tab, i))}
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          bottom: 0,
          left: 0,
          width: line,
          height: 2,
          backgroundColor: c.focus,
          transform: [
            {
              translateX: x.interpolate({
                inputRange: stops,
                outputRange: stops.map((i) => (i + 0.5) * slot - line / 2),
                extrapolate: "clamp",
              }),
            },
            {
              scaleX: x.interpolate({
                inputRange: stops,
                outputRange: wide.map((size) => size / line),
                extrapolate: "clamp",
              }),
            },
          ],
        }}
      />
    </View>
  )
  return (
    <Pinned
      row={bar}
      tall={46}
      up={
        rises && (
          <View
            accessibilityRole="tablist"
            accessibilityLabel={label}
            style={{ flexDirection: "row", marginLeft: -8 }}
          >
            {tabs.map((tab, i) => nameOf(tab, i, true))}
          </View>
        )
      }
    >
      <Pager
        ref={pager}
        style={layout.fill}
        initialPage={first}
        overScrollMode="never"
        onPageScroll={Animated.event(
          [{ nativeEvent: { position: page, offset: part } }],
          { useNativeDriver: true }
        )}
        // The ones beside it are about to come into view.
        onPageScrollStateChanged={({ nativeEvent }) => {
          if (nativeEvent.pageScrollState !== "dragging") return
          const near = tabs.filter((_, i) => Math.abs(i - at.current) < 2)
          see((seen) => [
            ...new Set([...seen, ...near.map((tab) => tab.value)]),
          ])
        }}
        onPageSelected={({ nativeEvent }) => settle(nativeEvent.position)}
      >
        {tabs.map((tab, i) => (
          <View
            key={tab.value}
            style={{ width: "100%", height: "100%" }}
            accessibilityElementsHidden={i !== index}
            importantForAccessibility={
              i === index ? "auto" : "no-hide-descendants"
            }
          >
            {shown.includes(tab.value) && (
              <InView value={i === index}>{tab.content}</InView>
            )}
          </View>
        ))}
      </Pager>
    </Pinned>
  )
}
