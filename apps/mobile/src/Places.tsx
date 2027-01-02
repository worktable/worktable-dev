import { useEffect, useState, type ReactNode } from "react"
import { Animated, Pressable, Text, View } from "react-native"
import {
  createBottomTabNavigator,
  type BottomTabBarProps,
} from "@react-navigation/bottom-tabs"
import { createNativeStackNavigator } from "@react-navigation/native-stack"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { barOptions } from "./bars"
import { CornerButton } from "./corner"
import { useTyping } from "./KeyboardRoom"
import { layout } from "./layout"
import { ease, useStill } from "./motion"
import { useClearance } from "./Notice"
import { ScreenFrame } from "./ScreenFrame"
import { TabIcon } from "./TabIcon"
import { tabs, useReady, type Destinations, type PlacesProps } from "./tabs"
import { useColors } from "./theme"

const Tabs = createBottomTabNavigator<Destinations>()
const Stack = createNativeStackNavigator<{ Start: undefined }>()

const names = tabs.map(([name]) => name)
const tall = 64
const gap = 12
/** How wide the button of one place is, and the mark behind the open one. */
const slot = 62
const mark = { width: 54, height: 40 }

/**
 * The places in the tab bar. On Android the bar floats at the bottom with
 * Create or Search beside it. `Places.ios.tsx` has the iPhone's own.
 */
export function Places({
  initial,
  waiting,
  create,
  search,
  again,
  page,
}: PlacesProps) {
  const { bottom } = useSafeAreaInsets()
  useClearance(tall + gap, true)
  return (
    <Tabs.Navigator
      initialRouteName={initial}
      backBehavior="firstRoute"
      tabBar={(props) => (
        <FloatingTabs
          {...props}
          waiting={waiting}
          create={create}
          search={search}
        />
      )}
      screenOptions={{
        headerShown: false,
        lazy: true,
      }}
      screenListeners={({ navigation, route }) => ({
        tabPress: () => navigation.isFocused() && again(route.name),
      })}
    >
      {tabs.map(([name]) => (
        <Tabs.Screen key={name} name={name}>
          {() => <Place bar={bottom + gap + tall + gap}>{page(name)}</Place>}
        </Tabs.Screen>
      ))}
    </Tabs.Navigator>
  )
}

function Place({ bar, children }: { bar: number; children: ReactNode }) {
  const c = useColors()
  return (
    <Stack.Navigator
      screenOptions={{
        ...barOptions(c),
        contentStyle: { backgroundColor: c.paper },
      }}
    >
      <Stack.Screen name="Start">
        {() => <ScreenFrame bar={bar}>{children}</ScreenFrame>}
      </Stack.Screen>
    </Stack.Navigator>
  )
}

function FloatingTabs({
  state,
  navigation,
  waiting,
  create,
  search,
}: BottomTabBarProps & Pick<PlacesProps, "waiting" | "create" | "search">) {
  const c = useColors()
  const { bottom } = useSafeAreaInsets()
  const still = useStill()
  const [at] = useState(() => new Animated.Value(state.index))
  useEffect(() => {
    Animated.timing(at, {
      toValue: state.index,
      duration: still ? 0 : 180,
      easing: ease,
      useNativeDriver: true,
    }).start()
  }, [at, state.index, still])
  useReady(navigation, names)
  // What someone writes needs the room.
  if (useTyping()) return null
  const open = state.routes[state.index]!.name as keyof Destinations
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: bottom + gap,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 10,
      }}
    >
      <View
        accessibilityRole="tablist"
        style={{
          flexDirection: "row",
          alignItems: "center",
          height: tall,
          paddingHorizontal: 8,
          borderRadius: tall / 2,
          backgroundColor: c.raised,
          borderWidth: c.dark ? 1 : 0,
          borderColor: c.line,
          elevation: 6,
        }}
      >
        <Animated.View
          style={{
            position: "absolute",
            left: 8 + (slot - mark.width) / 2,
            ...mark,
            borderRadius: mark.height / 2,
            backgroundColor: c.here,
            transform: [{ translateX: Animated.multiply(at, slot) }],
          }}
        />
        {state.routes.map((route, index) => {
          const [name] = tabs[index]!
          const on = index === state.index
          const count = name === "Inbox" ? waiting : 0
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              accessibilityLabel={count ? `${name}, ${count} waiting` : name}
              android_ripple={{ color: c.press, borderless: true, radius: 30 }}
              onPress={() => {
                const event = navigation.emit({
                  type: "tabPress",
                  target: route.key,
                  canPreventDefault: true,
                })
                if (!on && !event.defaultPrevented)
                  navigation.navigate(route.name)
              }}
              style={[layout.target, { width: slot, height: tall }]}
            >
              <TabIcon name={name} color={on ? c.focus : c.muted + "b8"} />
              {!!count && (
                <View
                  style={{
                    position: "absolute",
                    top: 10,
                    left: 34,
                    minWidth: 18,
                    height: 18,
                    paddingHorizontal: 5,
                    borderRadius: 9,
                    alignItems: "center",
                    justifyContent: "center",
                    backgroundColor: c.primary,
                  }}
                >
                  <Text
                    allowFontScaling={false}
                    style={[
                      layout.small,
                      { fontSize: 11, lineHeight: 15, color: c.contrast },
                    ]}
                  >
                    {count > 99 ? "99+" : count}
                  </Text>
                </View>
              )}
            </Pressable>
          )
        })}
      </View>
      <CornerButton
        beside
        threads={open === "Threads"}
        create={() => create(open)}
        search={() => search(open)}
      />
    </View>
  )
}
