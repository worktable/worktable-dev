import { useLayoutEffect, useState } from "react"
import {
  Animated,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import ChevronLeft from "lucide-react-native/icons/chevron-left"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { Action } from "./controls"
import { Covered, useCover, useCovers } from "./covered"
import { layout, useFit, useLarge } from "./layout"
import { ease, useStill } from "./motion"
import { Notices } from "./Notice"
import { anyWay, SheetShown, useCloseOnLeave, type SheetProps } from "./over"
import { useColors } from "./theme"

const corner = 28

/**
 * What comes up over a screen: Android's drawer. `Drawer.ios.tsx` has the
 * iPhone's own card. One that leads on, such as from a menu to a name to type,
 * stays the same Sheet with other things in it, so it doesn't close and open
 * again.
 */
export function Sheet({
  title,
  sub,
  close,
  back,
  footer,
  children,
}: SheetProps) {
  const c = useColors(),
    insets = useSafeAreaInsets()
  useCloseOnLeave(close)
  useCover()
  const covers = useCovers()
  const large = useLarge()
  const fit = useFit()
  const still = useStill()
  const [shown, setShown] = useState(false)
  // How far down it is: 0 when open, its own height when out of sight. The
  // shade behind it follows, and stays where it is.
  const { width, height: below } = useWindowDimensions()
  const [y] = useState(() => new Animated.Value(below))
  const [height, measure] = useState(0)
  const ready = shown && height > 0
  const settle = (toValue: number, done?: () => void) =>
    Animated.timing(y, {
      toValue,
      duration: still ? 0 : 240,
      easing: ease,
      useNativeDriver: true,
    }).start(({ finished }) => finished && done?.())
  const rise = () => settle(0)
  const [opened, open] = useState(false)
  if (ready && !opened) open(true)
  useLayoutEffect(() => {
    if (!opened) return
    y.setValue(height)
    rise()
    // Only as it opens: what it holds can change its height later.
  }, [opened])
  const leave = () => settle(height, close)
  const pull = (can: () => boolean) =>
    PanResponder.create({
      // A Modal takes every touch as it starts, unless something in it does.
      onStartShouldSetPanResponder: can,
      onMoveShouldSetPanResponder: (_, g) =>
        can() && g.dy > 8 && g.dy > Math.abs(g.dx),
      onPanResponderMove: (_, g) => can() && y.setValue(Math.max(0, g.dy)),
      onPanResponderRelease: (_, g) => {
        if (can() && (g.dy > 70 || (g.dy > 8 && g.vy > 1))) leave()
        else rise()
      },
      onPanResponderTerminate: rise,
    }).panHandlers
  // All of it can be pulled down, unless that scrolls it or is in a field.
  const [room, setRoom] = useState(0)
  const [needs, setNeeds] = useState(0)
  const scrolls = needs > room + 1
  const top = pull(() => !covers.current)
  const rest = pull(() => !covers.current && !scrolls && !Keyboard.isVisible())
  return (
    <Modal
      transparent
      supportedOrientations={anyWay}
      animationType="fade"
      navigationBarTranslucent
      onShow={() => setShown(true)}
      onRequestClose={back ?? leave}
      statusBarTranslucent
    >
      <KeyboardAvoidingView
        behavior="padding"
        style={{
          flex: 1,
          justifyContent: "flex-end",
        }}
      >
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              backgroundColor: c.backdrop,
              opacity: y.interpolate({
                inputRange: [0, height || below],
                outputRange: [1, 0],
                extrapolate: "clamp",
              }),
            },
          ]}
        >
          <Pressable
            accessibilityLabel="Close"
            accessibilityRole="button"
            onPress={leave}
            style={layout.fill}
          />
        </Animated.View>
        <Animated.View
          {...rest}
          onLayout={(event) => measure(event.nativeEvent.layout.height)}
          style={{
            transform: [{ translateY: y }],
            // Clear of the camera, unless there is already space beside it.
            paddingHorizontal: Math.max(
              0,
              Math.max(insets.left, insets.right) - Math.max(0, width - 640) / 2
            ),
            maxHeight: "85%",
            // On a tablet, or a phone on its side, rows this long are far apart.
            width: Math.min(640, width),
            alignSelf: "center",
            backgroundColor: c.card,
            borderTopLeftRadius: corner,
            borderTopRightRadius: corner,
            paddingBottom: Math.max(16, insets.bottom),
            borderColor: c.line,
            borderTopWidth: StyleSheet.hairlineWidth,
          }}
        >
          <View {...top}>
            <View
              style={{
                width: 38,
                height: 4,
                alignSelf: "center",
                backgroundColor: c.edge,
                borderRadius: 5,
                marginTop: 9,
                marginBottom: 10,
              }}
            />
            {!!title && (
              <View
                style={[
                  layout.row,
                  layout.inset,
                  { gap: 0, marginTop: 6, marginBottom: 10 },
                  back && { paddingLeft: 4, marginTop: -4, marginBottom: 0 },
                ]}
              >
                {back && (
                  <Action
                    compact
                    icon={ChevronLeft}
                    label="Back"
                    onPress={back}
                  />
                )}
                <View style={layout.fill}>
                  <Text
                    numberOfLines={large ? 3 : 2}
                    maxFontSizeMultiplier={fit(title, 16, back ? 64 : 32)}
                    accessibilityRole="header"
                    style={[layout.title, { color: c.ink }]}
                  >
                    {title}
                  </Text>
                  {!!sub && (
                    <Text
                      numberOfLines={1}
                      style={[layout.detail, { color: c.muted }]}
                    >
                      {sub}
                    </Text>
                  )}
                </View>
              </View>
            )}
          </View>
          <ScrollView
            style={{ flexGrow: 0 }}
            keyboardShouldPersistTaps="handled"
            scrollEnabled={scrolls}
            onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
            onContentSizeChange={(_, tall) => setNeeds(tall)}
          >
            <SheetShown value={shown}>
              <Covered value={covers}>{children}</Covered>
            </SheetShown>
          </ScrollView>
          {footer && (
            <View style={[layout.inset, { paddingTop: 10 }]}>{footer}</View>
          )}
        </Animated.View>
        <Notices modal />
      </KeyboardAvoidingView>
    </Modal>
  )
}
