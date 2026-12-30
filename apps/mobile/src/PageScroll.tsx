import { useMemo, useState, type ComponentPropsWithRef } from "react"
import {
  Animated,
  View,
  type ScrollView,
  type ScrollViewProps,
} from "react-native"
import { layout } from "./layout"
import { useColors } from "./theme"

const depth = { top: 24, bottom: 32 }

/** The fixed edge stays clear until content moves underneath it. */
export function ScrollFade({
  color,
  edge = "top",
  opacity = 1,
}: {
  color: string
  edge?: keyof typeof depth
  opacity?: number | Animated.AnimatedInterpolation<number>
}) {
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        [edge]: 0,
        height: depth[edge],
        opacity,
        experimental_backgroundImage: `linear-gradient(to ${edge}, ${color}00, ${color})`,
      }}
    />
  )
}

export function PageScroll({
  onScroll,
  onLayout,
  onContentSizeChange,
  ...props
}: ComponentPropsWithRef<typeof ScrollView>) {
  const c = useColors()
  const [height, setHeight] = useState(0)
  const [content, setContent] = useState(0)
  const end = content - height
  const [offset] = useState(() => new Animated.Value(0))
  const scroll = useMemo(
    () =>
      Animated.event([{ nativeEvent: { contentOffset: { y: offset } } }], {
        useNativeDriver: true,
        listener: onScroll,
      }),
    [offset, onScroll]
  )
  return (
    <View style={layout.fill}>
      <Animated.ScrollView
        {...props}
        onScroll={scroll}
        onLayout={(event) => {
          setHeight(event.nativeEvent.layout.height)
          onLayout?.(event)
        }}
        onContentSizeChange={(width, size) => {
          setContent(size)
          onContentSizeChange?.(width, size)
        }}
      />
      <ScrollFade
        color={c.paper}
        opacity={offset.interpolate({
          inputRange: [0, depth.top],
          outputRange: [0, 1],
          extrapolate: "clamp",
        })}
      />
      {height > 0 && end > 1 && (
        <ScrollFade
          edge="bottom"
          color={c.paper}
          opacity={offset.interpolate({
            inputRange: [end - depth.bottom, end],
            outputRange: [1, 0],
            extrapolate: "clamp",
          })}
        />
      )}
    </View>
  )
}

/** FlatList and SectionList supply their own scroll listener, ref and children. */
export const renderPageScroll = (props: ScrollViewProps) => (
  <PageScroll {...props} />
)
