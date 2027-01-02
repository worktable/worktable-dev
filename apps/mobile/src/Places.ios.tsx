import { useContext, useEffect, type ReactNode } from "react"
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  useSafeAreaFrame,
  useSafeAreaInsets,
} from "react-native-safe-area-context"
import { createNativeBottomTabNavigator } from "@react-navigation/bottom-tabs/unstable"
import type { BottomTabNavigationProp } from "@react-navigation/bottom-tabs"
import { useNavigation } from "@react-navigation/native"
import { createNativeStackNavigator } from "@react-navigation/native-stack"
import { barOptions, tabs } from "./bars"
import { device } from "./device"
import { glassy } from "./Glass"
import { useStill } from "./motion"
import { useClearance } from "./Notice"
import { ScreenFrame } from "./ScreenFrame"
import { useReady, type Destinations, type PlacesProps } from "./tabs"
import { useColors } from "./theme"

const Tabs = createNativeBottomTabNavigator<Destinations>()
const Stack = createNativeStackNavigator<{ Start: undefined }>()

const places = tabs.map(([name]) => name)
const names = [...places, "Search" as const]
/** Search first: its field takes the keyboard only once the page is there. */
const soonest = ["Search" as const, ...places]
/** About how much a tab bar adds to what the phone covers, until it says. */
const guess = 50

/**
 * The places in the iPhone's own tab bar: icons alone, and Search apart from
 * them, which opens the field it is about.
 */
export function Places({ initial, waiting, again, page }: PlacesProps) {
  const c = useColors()
  const still = useStill()
  useClearance(guess, true)
  useEffect(() => {
    void device.nameTabs(names).catch(() => {})
  }, [])
  return (
    <Tabs.Navigator
      initialRouteName={initial}
      backBehavior="firstRoute"
      screenOptions={({ route }) => {
        const tab = tabs.find(([name]) => name === route.name)
        return {
          headerShown: false,
          lazy: true,
          animation: still ? "none" : "fade",
          // `nameTabs` has what VoiceOver says.
          tabBarLabel: "",
          ...(tab
            ? {
                tabBarIcon: ({ focused }: { focused: boolean }) => ({
                  type: "sfSymbol" as const,
                  name: focused ? tab[3] : tab[2],
                }),
              }
            : { tabBarRole: "search" as const, tabBarSearchAutoFocus: true }),
          tabBarBadge:
            route.name === "Inbox" && waiting > 0 ? waiting : undefined,
          tabBarActiveTintColor: c.focus,
          ...(!glassy && {
            tabBarInactiveTintColor: c.muted,
            tabBarStyle: { backgroundColor: c.raised },
          }),
          // `PageScroll` keeps a page clear of the bar.
          overrideScrollViewContentInsetAdjustmentBehavior: false,
          tabBarRepeatedPressBehavior: { scrollToTop: false, popToTop: false },
        }
      }}
      screenListeners={({ navigation, route }) => ({
        tabPress: () => navigation.isFocused() && again(route.name),
      })}
    >
      {names.map((name) => (
        <Tabs.Screen key={name} name={name}>
          {() => <Place first={name === initial}>{page(name)}</Place>}
        </Tabs.Screen>
      ))}
    </Tabs.Navigator>
  )
}

function Place({ first, children }: { first: boolean; children: ReactNode }) {
  const c = useColors()
  useReady(
    useNavigation<BottomTabNavigationProp<Destinations>>(),
    soonest,
    first
  )
  const insets = useSafeAreaInsets()
  const frame = useSafeAreaFrame()
  return (
    <Stack.Navigator
      screenOptions={{
        ...barOptions(c),
        contentStyle: { backgroundColor: c.paper },
        statusBarStyle: c.dark ? "light" : "dark",
      }}
    >
      <Stack.Screen name="Start">
        {() => (
          // Measured in here, where the phone counts its tab bar too.
          <SafeAreaProvider
            initialMetrics={{
              frame,
              insets: { ...insets, bottom: insets.bottom + guess },
            }}
          >
            <OverBar screen={insets} frame={frame}>
              {children}
            </OverBar>
          </SafeAreaProvider>
        )}
      </Stack.Screen>
    </Stack.Navigator>
  )
}

/** The page ends over the tab bar. What opens over it all still has the phone. */
function OverBar({
  screen,
  frame,
  children,
}: {
  screen: ReturnType<typeof useSafeAreaInsets>
  frame: ReturnType<typeof useSafeAreaFrame>
  children: ReactNode
}) {
  const bar = useContext(SafeAreaInsetsContext)?.bottom ?? screen.bottom
  return (
    <SafeAreaInsetsContext value={screen}>
      <SafeAreaFrameContext value={frame}>
        <ScreenFrame bar={bar}>{children}</ScreenFrame>
      </SafeAreaFrameContext>
    </SafeAreaInsetsContext>
  )
}
