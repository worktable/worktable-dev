import { useEffect, useState, type ReactNode } from "react"
import { Animated, Text, View } from "react-native"
import CircleAlert from "lucide-react-native/icons/circle-alert"
import { useStill } from "./motion"
import { Empty, layout as s, useColors } from "./ui"

/** A list that is as tall as its screen, so a short one still pulls down. */
export const listStyle = { flexGrow: 1, paddingBottom: 32 }

export function Failure({
  title = "Couldn’t load this",
  retry,
}: {
  title?: string
  retry: () => void
}) {
  return (
    <Empty
      title={title}
      icon={CircleAlert}
      action={{ label: "Try Again", onPress: retry }}
    />
  )
}

/** Fades in and out while what goes here is still being read. */
function Pulse({ children }: { children: ReactNode }) {
  const still = useStill()
  const [glow] = useState(() => new Animated.Value(1))
  useEffect(() => {
    if (still) return
    const step = (toValue: number) =>
      Animated.timing(glow, { toValue, duration: 900, useNativeDriver: true })
    const loop = Animated.loop(Animated.sequence([step(0.5), step(1)]))
    loop.start()
    return () => loop.stop()
  }, [glow, still])
  return (
    <Animated.View accessibilityLabel="Loading" style={{ opacity: glow }}>
      {children}
    </Animated.View>
  )
}

/** The shape of rows that are still being read. */
export function Busy({ round = false }: { round?: boolean }) {
  const c = useColors()
  const size = round ? 36 : 22
  return (
    <Pulse>
      {([64, 46, 58, 38, 52] as const).map((width) => (
        <View key={width} style={[s.item, { minHeight: round ? 72 : 52 }]}>
          <View
            style={{
              width: size,
              height: size,
              borderRadius: round ? 18 : 6,
              backgroundColor: c.press,
            }}
          />
          <View style={[s.fill, { gap: 8 }]}>
            <View
              style={{
                width: `${width}%`,
                height: 13,
                borderRadius: 6,
                backgroundColor: c.press,
              }}
            />
            {round && (
              <View
                style={{
                  width: "72%",
                  height: 11,
                  borderRadius: 6,
                  backgroundColor: c.press,
                }}
              />
            )}
          </View>
        </View>
      ))}
    </Pulse>
  )
}

/** Something to say above a list, such as why it may be out of date. */
export function Notice({ children }: { children: string }) {
  const c = useColors()
  return (
    <Text
      accessibilityRole="alert"
      style={[s.inset, s.detail, { color: c.muted, paddingVertical: 8 }]}
    >
      {children}
    </Text>
  )
}
