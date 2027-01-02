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
import { growFrom } from "./anchor"
import { barOptions } from "./bars"
import { useCorner } from "./corner"
import { device } from "./device"
import { glassy } from "./Glass"
import { useStill } from "./motion"
import { useClearance } from "./Notice"
import { ScreenFrame } from "./ScreenFrame"
import { tabs, useReady, type Destinations, type PlacesProps } from "./tabs"
import { useColors } from "./theme"

const Tabs = createNativeBottomTabNavigator<Destinations>()
const Stack = createNativeStackNavigator<{ Start: undefined }>()

const places = tabs.map(([name]) => name)
/** What is in the bar, and which page is made first. */
const sets = {
  create: { names: [...places, "Create" as const], soonest: places },
  // Its field takes the keyboard only once the page is there.
  search: {
    names: [...places, "Search" as const],
    soonest: ["Search" as const, ...places],
  },
}
/** About how much a tab bar adds to what the phone covers, until it says. */
const guess = 50

/**
 * The places in the iPhone's own tab bar: icons alone. Apart from them is the
 * button this person wants there. Create opens its menu and never a page.
 */
export function Places({ initial, waiting, create, again, page }: PlacesProps) {
  const c = useColors()
  const still = useStill()
  const [corner] = useCorner()
  const { names, soonest } = sets[corner]
  useClearance(guess, true)
  useEffect(() => {
    void device.nameTabs(names).catch(() => {})
  }, [names])
  return (
    <Tabs.Navigator
      // A bar can't take on another kind of button once it is there.
      key={corner}
      initialRouteName={initial}
      backBehavior="firstRoute"
      screenOptions={({ route, navigation }) => {
        const tab = tabs.find(([name]) => name === route.name)
        return {
          headerShown: false,
          lazy: true,
          animation: still ? "none" : "fade",
          // `nameTabs` has what VoiceOver says.
          tabBarLabel: "",
          ...(tab
            ? {
                tabBarIcon: { type: "sfSymbol" as const, name: tab[2] },
              }
            : route.name === "Search"
              ? { tabBarRole: "search" as const, tabBarSearchAutoFocus: true }
              : {
                  tabBarRole: "search" as const,
                  tabBarIcon: {
                    type: "sfSymbol" as const,
                    name:
                      openIn(navigation) === "Threads"
                        ? ("square.and.pencil" as const)
                        : ("plus" as const),
                  },
                  tabBarSelectionEnabled: false,
                }),
          tabBarBadge:
            route.name === "Inbox" && waiting > 0 ? waiting : undefined,
          tabBarBadgeStyle: { backgroundColor: c.primary, color: c.contrast },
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
        tabPress: () => {
          if (route.name === "Create") {
            growFrom("corner")
            create(openIn(navigation) ?? "Home")
          } else if (navigation.isFocused()) again(route.name)
        },
      })}
    >
      {names.map((name) => (
        <Tabs.Screen key={name} name={name}>
          {() =>
            name === "Create" ? null : (
              <Place first={name === initial} soonest={soonest}>
                {page(name)}
              </Place>
            )
          }
        </Tabs.Screen>
      ))}
    </Tabs.Navigator>
  )
}

/** The place that is open, as one of the others asks. */
function openIn(navigation: {
  getState: () => { index: number; routes: { name: string }[] }
}) {
  const { routes, index } = navigation.getState()
  return routes[index]?.name as keyof Destinations | undefined
}

function Place({
  first,
  soonest,
  children,
}: {
  first: boolean
  soonest: readonly (keyof Destinations)[]
  children: ReactNode
}) {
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
