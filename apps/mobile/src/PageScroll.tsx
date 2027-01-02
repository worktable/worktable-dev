import {
  cloneElement,
  useMemo,
  useState,
  type ComponentPropsWithRef,
  type ComponentType,
  type ReactElement,
} from "react"
import {
  Animated,
  Platform,
  StyleSheet,
  View,
  type RefreshControlProps,
  type ScrollView,
  type ScrollViewProps,
  type ViewProps,
} from "react-native"
import { requireNativeView } from "expo"
import { useEdges } from "./edges"
import { layout } from "./layout"
import { useColors } from "./theme"

/**
 * Goes around what scrolls. An iPhone blurs that under its bars, and all of a
 * list that is upside down. The screen's own option only reaches what is there
 * when it opens.
 */
export const NoBlur =
  Platform.OS === "ios"
    ? (requireNativeView(
        "WorktableDevice",
        "NoBlur"
      ) as ComponentType<ViewProps>)
    : View

/** How far past what covers an edge the page is still fading. */
const depth = { top: 24, bottom: 32 }
const faint = (color: string, share: number) =>
  color +
  Math.round(share * 255)
    .toString(16)
    .padStart(2, "0")

/**
 * Lets a page go on behind what is at its edge, and fade as it does. `under` is
 * how much of the page that covers.
 */
export function ScrollFade({
  color,
  edge = "top",
  under = 0,
  firm = false,
  opacity = 1,
}: {
  color: string
  edge?: keyof typeof depth
  under?: number
  /** Nothing shows through until the page is clear of what covers it. */
  firm?: boolean
  opacity?: number | Animated.AnimatedInterpolation<number>
}) {
  const height = under + depth[edge]
  const at = (from: number) => `${Math.round((from / height) * 100)}%`
  const clear = `${color}00`
  const stops = !under
    ? [clear, color]
    : firm
      ? [clear, `${color} ${at(depth.top)}`, color]
      : edge === "top"
        ? // A name is read up there, over whatever goes by.
          [
            clear,
            `${faint(color, 0.8)} ${at(depth.top)}`,
            `${faint(color, 0.96)} ${at(depth.top + under * 0.14)}`,
            `${color} ${at(depth.top + under * 0.4)}`,
            color,
          ]
        : [
            clear,
            `${faint(color, 0.55)} ${at(depth.bottom)}`,
            `${faint(color, 0.88)} ${at(depth.bottom + under * 0.45)}`,
            faint(color, 0.97),
          ]
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        [edge]: 0,
        height,
        opacity,
        experimental_backgroundImage: `linear-gradient(to ${edge}, ${stops.join(", ")})`,
      }}
    />
  )
}

const size = (value: unknown) => (typeof value === "number" ? value : 0)

/**
 * Scrolls a page from edge to edge: behind the bars, and clear of them at
 * either end.
 */
export function PageScroll({
  onScroll,
  onLayout,
  onContentSizeChange,
  contentContainerStyle,
  refreshControl,
  ...props
}: ComponentPropsWithRef<typeof ScrollView>) {
  const c = useColors()
  const { top, bottom, firm } = useEdges()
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
  const own = StyleSheet.flatten(contentContainerStyle)
  return (
    <View style={layout.fill}>
      <NoBlur style={layout.fill}>
        <Animated.ScrollView
          {...props}
          contentContainerStyle={[
            own,
            {
              paddingTop: top + size(own?.paddingTop ?? own?.paddingVertical),
              paddingBottom:
                bottom + size(own?.paddingBottom ?? own?.paddingVertical),
            },
          ]}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustsScrollIndicatorInsets={false}
          scrollIndicatorInsets={{ top, bottom }}
          refreshControl={
            refreshControl &&
            cloneElement(refreshControl as ReactElement<RefreshControlProps>, {
              progressViewOffset: top,
            })
          }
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
      </NoBlur>
      <ScrollFade
        color={c.paper}
        under={top}
        firm={firm}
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
          under={bottom}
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
