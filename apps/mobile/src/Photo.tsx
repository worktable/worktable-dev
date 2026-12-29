import { useRef, useState, type ReactNode } from "react"
import {
  ActivityIndicator,
  Image,
  Platform,
  ScrollView,
  View,
  type GestureResponderEvent,
} from "react-native"
import X from "lucide-react-native/icons/x"
import { Action } from "./controls"
import { layout } from "./layout"
import { FullScreen } from "./Sheet"

function ZoomPhoto({ uri }: { uri: string }) {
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
    const scale = Math.min(
      5,
      Math.max(1, d ? (g.at.scale * d) / g.d : g.at.scale)
    )
    const limit = (size: number, delta: number) =>
      Math.sign(delta) * Math.min(Math.abs(delta), (size * (scale - 1)) / 2)
    move({
      scale,
      x: limit(bounds.current.width, g.at.x + x - g.x),
      y: limit(bounds.current.height, g.at.y + y - g.y),
    })
    lastTap.current = 0
  }
  return (
    <View
      style={[layout.fill, { overflow: "hidden" }]}
      onLayout={(e) => {
        bounds.current = e.nativeEvent.layout
      }}
      accessibilityRole="image"
      accessibilityLabel="Photo"
      onStartShouldSetResponder={() => true}
      // Moved around, it keeps the touch from the screens around it.
      onResponderTerminationRequest={() => false}
      onResponderGrant={start}
      onResponderStart={start}
      onResponderMove={drag}
      onResponderRelease={(e) => {
        const { pageX, pageY } = e.nativeEvent,
          g = gesture.current
        if (g.d || Math.hypot(pageX - g.x, pageY - g.y) > 12) return
        const now = Date.now()
        if (now - lastTap.current < 310) {
          move({ x: 0, y: 0, scale: position.scale === 1 ? 2.5 : 1 })
          lastTap.current = 0
        } else lastTap.current = now
      }}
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
    </View>
  )
}
export const isPhoto = (name: string) => /\.(png|jpe?g|gif|webp)$/i.test(name)
/** What a dark `FullScreen` holds. Without a `uri` the picture is on its way. */
export function PhotoView({
  uri,
  close,
  actions,
}: {
  uri?: string
  close: () => void
  /** What can be done with it, in white. */
  actions?: ReactNode
}) {
  return (
    <>
      <View style={[layout.bar, { justifyContent: "flex-end" }]}>
        {actions}
        <Action
          compact
          icon={X}
          label="Close Photo"
          tone="#fff"
          onPress={close}
        />
      </View>
      {!uri ? (
        <ActivityIndicator style={layout.fill} color="#fff" />
      ) : Platform.OS === "android" ? (
        <ZoomPhoto uri={uri} />
      ) : (
        <ScrollView
          contentContainerStyle={{ flexGrow: 1 }}
          maximumZoomScale={5}
          minimumZoomScale={1}
          centerContent
          alwaysBounceVertical
          // Pulled down, unless that moves around a larger picture.
          onScrollEndDrag={({ nativeEvent: { contentOffset, zoomScale } }) => {
            if (contentOffset.y < -70 && (zoomScale ?? 1) <= 1.01) close()
          }}
        >
          <Image source={{ uri }} resizeMode="contain" style={{ flex: 1 }} />
        </ScrollView>
      )}
    </>
  )
}
export function Photo({ uri, close }: { uri: string; close: () => void }) {
  return (
    <FullScreen dark close={close}>
      <PhotoView uri={uri} close={close} />
    </FullScreen>
  )
}
