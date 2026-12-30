import { useRef, useState, type ReactNode } from "react"
import {
  ActivityIndicator,
  Animated,
  Image,
  Platform,
  ScrollView,
  Text,
  View,
  type GestureResponderEvent,
} from "react-native"
import X from "lucide-react-native/icons/x"
import { Action } from "./controls"
import { layout } from "./layout"
import { ease } from "./motion"
import { FullScreen } from "./Sheet"

function ZoomPhoto({
  uri,
  close,
  zoomed,
}: {
  uri: string
  close: () => void
  zoomed?: (on: boolean) => void
}) {
  const [pull] = useState(() => new Animated.Value(0))
  const [position, move] = useState({ x: 0, y: 0, scale: 1 })
  const bounds = useRef({ width: 0, height: 0 })
  const gesture = useRef({ x: 0, y: 0, d: 0, at: position })
  const lastTap = useRef(0)
  function points(e: GestureResponderEvent) {
    const [a, b] = e.nativeEvent.touches
    if (!a) return { x: 0, y: 0, d: 0 }
    if (!b) return { x: a.pageX, y: a.pageY, d: 0 }
    return {
      x: (a.pageX + b.pageX) / 2,
      y: (a.pageY + b.pageY) / 2,
      d: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY),
    }
  }
  function start(e: GestureResponderEvent) {
    const p = points(e)
    if (p.d) lastTap.current = 0
    gesture.current = { ...p, at: position }
  }
  function drag(e: GestureResponderEvent) {
    const { x, y, d } = points(e),
      g = gesture.current
    if (!!d !== !!g.d) {
      start(e)
      return
    }
    // Whole, it can only be pulled down, which puts it away.
    if (!d && g.at.scale === 1) return pull.setValue(Math.max(0, y - g.y))
    const scale = Math.min(
      5,
      Math.max(1, d ? (g.at.scale * d) / g.d : g.at.scale)
    )
    const limit = (size: number, delta: number) =>
      Math.sign(delta) * Math.min(Math.abs(delta), (size * (scale - 1)) / 2)
    if (scale > 1 !== position.scale > 1) zoomed?.(scale > 1)
    move({
      scale,
      x: limit(bounds.current.width, g.at.x + x - g.x),
      y: limit(bounds.current.height, g.at.y + y - g.y),
    })
    lastTap.current = 0
  }
  const back = () =>
    Animated.timing(pull, {
      toValue: 0,
      duration: 180,
      easing: ease,
      useNativeDriver: true,
    }).start()
  return (
    <View
      style={[layout.fill, { overflow: "hidden" }]}
      onLayout={(e) => {
        bounds.current = e.nativeEvent.layout
      }}
      accessibilityRole="image"
      accessibilityLabel="Photo"
      onStartShouldSetResponder={() => true}
      // Moved around, it keeps the touch from what it is in.
      onResponderTerminationRequest={() => position.scale === 1}
      onResponderTerminate={back}
      onResponderGrant={start}
      onResponderStart={start}
      onResponderMove={drag}
      onResponderRelease={(e) => {
        const { pageX, pageY } = e.nativeEvent,
          g = gesture.current
        if (position.scale === 1 && !g.d && pageY - g.y > 90) return close()
        back()
        if (g.d || Math.hypot(pageX - g.x, pageY - g.y) > 12) return
        const now = Date.now()
        if (now - lastTap.current < 310) {
          const scale = position.scale === 1 ? 2.5 : 1
          move({ x: 0, y: 0, scale })
          zoomed?.(scale > 1)
          lastTap.current = 0
        } else lastTap.current = now
      }}
    >
      <Animated.View
        style={[layout.fill, { transform: [{ translateY: pull }] }]}
      >
        <Image
          source={{ uri }}
          resizeMode="contain"
          style={{
            flex: 1,
            transform: [
              { translateX: position.x },
              { translateY: position.y },
              { scale: position.scale },
            ],
          }}
        />
      </Animated.View>
    </View>
  )
}
export const isPhoto = (name: string) => /\.(png|jpe?g|gif|webp)$/i.test(name)
/** Over what is open whole: which one it is, what can be done, and Close. */
export function PhotoBar({
  title,
  sub,
  tone = "#fff",
  actions,
  close,
}: {
  title?: string
  sub?: string
  tone?: string
  actions?: ReactNode
  close: () => void
}) {
  return (
    <View style={[layout.bar, { paddingRight: 6, borderColor: tone + "1f" }]}>
      <View style={[layout.fill, { paddingLeft: 12 }]}>
        {!!title && (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.4}
            accessibilityRole="header"
            style={[layout.label, { color: tone }]}
          >
            {title}
          </Text>
        )}
        {!!sub && (
          <Text
            maxFontSizeMultiplier={1.4}
            style={[layout.small, { color: tone, opacity: 0.7 }]}
          >
            {sub}
          </Text>
        )}
      </View>
      {actions}
      <Action compact icon={X} label="Close" tone={tone} onPress={close} />
    </View>
  )
}
/** A picture to look at closely. Without a `uri` it is on its way. */
export function PhotoZoom({
  uri,
  close,
  zoomed,
}: {
  uri?: string
  close: () => void
  /** Told when a finger moves around the picture, rather than past it. */
  zoomed?: (on: boolean) => void
}) {
  return !uri ? (
    <ActivityIndicator style={layout.fill} color="#fff" />
  ) : Platform.OS !== "ios" ? (
    <ZoomPhoto uri={uri} close={close} zoomed={zoomed} />
  ) : (
    <ScrollView
      contentContainerStyle={{ flexGrow: 1 }}
      maximumZoomScale={5}
      minimumZoomScale={1}
      centerContent
      alwaysBounceVertical
      directionalLockEnabled
      scrollEventThrottle={64}
      onScroll={({ nativeEvent: { zoomScale } }) =>
        zoomed?.((zoomScale ?? 1) > 1.01)
      }
      // Pulled down, unless that moves around a larger picture.
      onScrollEndDrag={({ nativeEvent: { contentOffset, zoomScale } }) => {
        if (contentOffset.y < -70 && (zoomScale ?? 1) <= 1.01) close()
      }}
    >
      <Image source={{ uri }} resizeMode="contain" style={{ flex: 1 }} />
    </ScrollView>
  )
}
export function Photo({ uri, close }: { uri: string; close: () => void }) {
  return (
    <FullScreen dark close={close}>
      <PhotoBar close={close} />
      <PhotoZoom uri={uri} close={close} />
    </FullScreen>
  )
}
