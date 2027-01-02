import { useCallback, useEffect, useState, type ReactNode } from "react"
import {
  ActivityIndicator,
  Platform,
  KeyboardAvoidingView,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native"
import { Alert } from "./alert"
import {
  NavigationContainer,
  getFocusedRouteNameFromRoute,
  StackActions,
  useIsFocused,
  DefaultTheme,
  DarkTheme,
} from "@react-navigation/native"
import { createNativeStackNavigator } from "@react-navigation/native-stack"
import { useFonts } from "expo-font"
import {
  createNativeBottomTabNavigator,
  type NativeBottomTabIcon,
} from "@react-navigation/bottom-tabs/unstable"
import { SafeAreaView as ScreenArea } from "react-native-screens/experimental"
import { TabCover, TopContext, type Destinations } from "./tabs"
import { useStill } from "./motion"
import type { Page } from "./model"
import { tabs } from "./bars"
import { JetBrainsMono_500Medium } from "@expo-google-fonts/jetbrains-mono/500Medium"
import { StatusBar } from "expo-status-bar"
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from "react-native-safe-area-context"
import LockKeyhole from "lucide-react-native/icons/lock-keyhole"
import { useQueryClient } from "@tanstack/react-query"
import { useInRoom } from "./KeyboardRoom"
import { Clock, Notices } from "./Notice"
import { Safe } from "./states"
import {
  device,
  forget,
  remember,
  request,
  savedOrigin,
  savedWorkspace,
} from "./device"
import {
  destination,
  incomingPath,
  originFor,
  tabPopCount,
  webLink,
  worktableName,
} from "./model"
import { Session } from "./live"
import { browser, useIncomingLink } from "./links"
import { Action, Brand, layout as s, useColors } from "./ui"
import {
  useSession,
  usePending,
  type Workspace,
  refresh,
  scopeOf,
  refreshWork,
} from "./session"
import { Capture } from "./Capture"
import { InboxBar } from "./InboxBar"
import { WarmWeb, WorktableView } from "./WorktableView"
import { Activity } from "./Activity"
import { Archived } from "./Archived"
import { Browse } from "./Browse"
import { NewThread } from "./New"
import { NotesScreen } from "./Notes"
import { Search } from "./Search"
import { Space } from "./Space"
import { Destination } from "./Threads"
import { ConversationView } from "./Conversation"
import { ItemScreen } from "./Item"
import { useKeepNewThreadDrafts } from "./drafts"
import { noteOpened } from "./visit"
import { noteRecent } from "./recent"
import type { Routes, Screen } from "./navigation"
import { dropAnswers } from "./questions"

const Stack = createNativeStackNavigator<Routes>()
/** Nothing to see, and there whatever screen is open. */
function NewThreadDrafts() {
  useKeepNewThreadDrafts()
  return null
}
const disconnected = { origin: "", workspace: { id: "", name: "Worktable" } }
function Web({ route, navigation }: Screen<"Web">) {
  const { origin } = useSession()
  const cache = useQueryClient()
  useEffect(() => {
    noteOpened(route.params.path)
    // Its own page says the rest, once it is there.
    noteRecent(route.params.path, route.params.title)
  }, [route.params.path])
  useEffect(
    () => () => {
      // The stream says when a thread or the Inbox changes. A Doc's own page
      // is the only one to say what it did to the Doc.
      const space = /^\/spaces\/([\w-]+)/.exec(route.params.path)?.[1]
      if (space) refreshWork(cache, space)
      else refresh(cache, "workspace")
    },
    [cache, route.params.path]
  )
  return (
    <WorktableView
      origin={origin}
      path={route.params.path}
      title={route.params.title}
      foot={
        route.params.inbox && (
          <InboxBar
            id={route.params.inbox}
            path={route.params.path}
            nav={navigation}
          />
        )
      }
    />
  )
}
function NoteScreen({ route, navigation }: Screen<"Capture">) {
  const { origin } = useSession()
  const cache = useQueryClient()
  const item = route.params.item
  return (
    <Capture
      item={item}
      close={() => navigation.goBack()}
      finish={() => {
        refresh(cache, "notes")
        if (origin) navigation.popTo("Notes")
        else navigation.popTo("Start")
      }}
      useInThread={
        origin && item
          ? () => navigation.replace("Destination", { note: item })
          : undefined
      }
    />
  )
}

type Shell = ReturnType<typeof useIncomingLink>
type FlowProps = {
  incoming: Shell["pending"]
  setLink: Shell["set"]
  disconnect: () => void
}

const NativeTabs = createNativeBottomTabNavigator<Destinations>()
const symbols = {
  Home: "house",
  Inbox: "tray",
  Threads: "bubble.left.and.bubble.right",
  Spaces: "square.stack.3d.up",
} as const

function tabIcon(page: keyof Destinations): NativeBottomTabIcon {
  return Platform.OS === "ios"
    ? { type: "sfSymbol", name: symbols[page] }
    : { type: "image", source: { uri: "wt_tab_" + page.toLowerCase() } }
}

function DestinationsView(props: FlowProps) {
  const { origin } = useSession()
  const pending = usePending()
  const c = useColors()
  const still = useStill()
  const [cover, setCover] = useState(false)
  const [tops] = useState(() => new Map<Page, () => void>())
  const [initial] = useState<keyof Destinations>(() => {
    const path = props.incoming && incomingPath(props.incoming.url, origin)
    if (!path) return "Home"
    const target = destination(path)
    if (target?.kind === "tab") return target.page
    if (target?.kind === "thread") return "Threads"
    if (
      target?.kind === "space" ||
      (target?.kind === "page" && path.startsWith("/spaces/"))
    )
      return "Spaces"
    return "Home"
  })
  if (!origin) return <Flow page="Notes" {...props} />
  return (
    <TabCover.Provider value={setCover}>
      <TopContext.Provider value={tops}>
        <NativeTabs.Navigator
          initialRouteName={initial}
          backBehavior="firstRoute"
          screenOptions={({ route }) => {
            const screen = getFocusedRouteNameFromRoute(route)
            const task =
              screen === "New" ||
              screen === "Capture" ||
              screen === "Destination" ||
              screen === "Search"
            return {
              headerShown: false,
              lazy: true,
              animation: still ? "none" : "fade",
              tabBarIcon: tabIcon(route.name),
              tabBarBadge:
                route.name === "Inbox" && pending.total > 0
                  ? pending.total
                  : undefined,
              tabBarLabelVisibilityMode: "labeled",
              tabBarActiveTintColor: c.focus,
              tabBarInactiveTintColor: c.muted,
              tabBarActiveIndicatorColor: c.selected,
              tabBarStyle: {
                backgroundColor: c.raised,
                display: task || cover ? "none" : "flex",
              },
              // ScreenArea already accounts for the native bar, including on iOS 26.
              overrideScrollViewContentInsetAdjustmentBehavior: false,
              tabBarRepeatedPressBehavior: {
                scrollToTop: false,
                popToTop: false,
              },
            }
          }}
          screenListeners={({ navigation, route }) => ({
            tabPress: () => {
              if (!navigation.isFocused()) return
              const stack = navigation
                .getState()
                .routes.find((r) => r.key === route.key)?.state
              if (!stack?.index || !stack.key) return tops.get(route.name)?.()
              const count = tabPopCount(stack.routes)
              if (count)
                navigation.dispatch({
                  ...StackActions.pop(count),
                  source: stack.routes[stack.index]?.key,
                  target: stack.key,
                })
            },
          })}
        >
          {tabs.map(([page]) => (
            <NativeTabs.Screen key={page} name={page}>
              {() => <Flow page={page} {...props} />}
            </NativeTabs.Screen>
          ))}
        </NativeTabs.Navigator>
      </TopContext.Provider>
    </TabCover.Provider>
  )
}

/**
 * Keeps a page above an iPhone's keyboard. It goes inside a tab, so that the
 * tab bar stays behind the keyboard. Android's own activity does the same, and
 * a page in a `KeyboardRoom` makes its own room.
 */
function AboveKeyboard({ children }: { children: ReactNode }) {
  const inRoom = useInRoom()
  const { top } = useSafeAreaInsets()
  return (
    <KeyboardAvoidingView
      style={s.fill}
      behavior="padding"
      keyboardVerticalOffset={top}
      enabled={Platform.OS === "ios" && !inRoom}
    >
      {children}
    </KeyboardAvoidingView>
  )
}

/** A tab owns its entire path. Only the active tab consumes an incoming link. */
function Flow({
  page,
  disconnect,
  incoming,
  setLink,
}: FlowProps & { page: Page }) {
  const c = useColors()
  const active = useIsFocused()
  return (
    <ScreenArea edges={{ bottom: true }}>
      <AboveKeyboard>
        <Stack.Navigator
          screenLayout={({ navigation, children }) => (
            <Safe back={navigation.canGoBack() ? navigation.goBack : undefined}>
              {children}
            </Safe>
          )}
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: c.paper },
            // An iPhone asks the screen for its clock's color, not <StatusBar>.
            ...(Platform.OS === "ios" && {
              statusBarStyle: c.dark ? "light" : "dark",
            }),
          }}
        >
          <Stack.Screen name="Start">
            {(props) => (
              <Browse
                {...props}
                disconnect={disconnect}
                page={page}
                incoming={active ? incoming : undefined}
                setLink={setLink}
              />
            )}
          </Stack.Screen>
          <Stack.Screen
            name="Conversation"
            component={ConversationView}
            options={({ route }) => ({
              // A swipe on a message replies to it. Going back starts at the edge.
              fullScreenGestureEnabled: false,
              // A new thread carries on where it was written.
              ...(route.params.job && { animation: "none" }),
            })}
          />
          <Stack.Screen
            name="Item"
            component={ItemScreen}
            // A swipe goes to the one before. Going back starts at the edge.
            options={{ fullScreenGestureEnabled: false }}
          />
          <Stack.Screen name="Notes" component={NotesScreen} />
          <Stack.Screen name="Activity" component={Activity} />
          <Stack.Screen name="Space" component={Space} />
          <Stack.Screen name="Archived" component={Archived} />
          <Stack.Screen
            name="Capture"
            component={NoteScreen}
            options={{ gestureEnabled: false }}
          />
          <Stack.Screen name="Destination" component={Destination} />
          <Stack.Screen
            name="Search"
            component={Search}
            options={{ animation: "fade" }}
          />
          <Stack.Screen name="New" component={NewThread} />
          <Stack.Screen name="Web" component={Web} />
        </Stack.Navigator>
      </AboveKeyboard>
    </ScreenArea>
  )
}

function Phone() {
  const { pending, set: setLink, ready } = useIncomingLink()
  const fallback =
    pending && webLink(pending.url) ? (
      <Action
        label="Open Link in Browser"
        onPress={() => {
          setLink(undefined)
          browser(pending.url)
        }}
      />
    ) : null
  const [initial] = useState(savedOrigin)
  const [address, setAddress] = useState(initial ? new URL(initial).host : "")
  const [login, setLogin] = useState("")
  const [password, setPassword] = useState("")
  // Open on what this phone saw last. The session is checked behind it.
  const [connection, setConnection] = useState<typeof disconnected | undefined>(
    () => {
      const workspace = initial && savedWorkspace<Workspace>(initial)
      return workspace ? { origin: initial, workspace } : undefined
    }
  )
  // An app updated from 0.6 knows its address but not yet its Worktable.
  const [restoring, setRestoring] = useState(!!initial && !connection)
  const [busy, setBusy] = useState(restoring)
  const [problem, setProblem] = useState("")
  const [retrying, setRetrying] = useState(false)
  const c = useColors()
  const expire = useCallback(() => {
    if (Platform.OS === "android")
      void device.alerts("", "", "pause").catch(() => {})
    setConnection(undefined)
    setProblem("Sign in again to continue.")
    setLogin(savedOrigin() ?? "")
  }, [])
  const connect = useCallback(
    async (input: string, secret?: string, resume = false) => {
      const origin = originFor(input)
      if (!origin) {
        setProblem("Enter a Worktable address, such as work.example.org.")
        return
      }
      setBusy(true)
      setProblem("")
      try {
        if (secret) await request(origin, "login", "POST", { password: secret })
        const workspace = await request<Workspace>(origin, "workspace")
        worktableName(workspace)
        await remember(origin, workspace)
        setPassword("")
        setLogin("")
        setAddress(new URL(origin).host)
        setRetrying(false)
        setConnection({ origin, workspace })
      } catch (error) {
        if (error instanceof Error && error.message === "signIn") {
          setRetrying(false)
          setLogin(origin)
          if (secret) setProblem("Check your password and try again.")
        } else if (resume) setRetrying(true)
        else
          setProblem(
            "Couldn’t reach this Worktable. Check the address and your connection."
          )
      } finally {
        setBusy(false)
      }
    },
    []
  )
  useEffect(() => {
    if (restoring && initial)
      void connect(initial, undefined, true).finally(() => setRestoring(false))
  }, [connect, initial])
  const changed = useCallback((workspace: Workspace) => {
    setConnection((current) => {
      if (
        !current?.origin ||
        (current.workspace.name === workspace.name &&
          scopeOf(current.workspace) === scopeOf(workspace))
      )
        return current
      void remember(current.origin, workspace).catch(() => {})
      return { origin: current.origin, workspace }
    })
  }, [])
  function disconnect() {
    if (!connection?.origin) {
      setConnection(undefined)
      return
    }
    Alert.alert(
      "Forget this Worktable?",
      "This removes its saved content, drafts and unsent messages from this phone. Private notes stay here.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Forget",
          style: "destructive",
          onPress: async () => {
            try {
              await forget()
              dropAnswers()
              setLink(undefined)
              setConnection(undefined)
              setAddress("")
              setLogin("")
              setProblem("")
            } catch {
              Alert.alert("Couldn’t clear this session. Try again.")
            }
          },
        },
      ]
    )
  }
  if (restoring && !connection)
    return (
      <View style={[s.fill, s.center]}>
        <Brand />
        <ActivityIndicator color={c.focus} />
      </View>
    )
  if (!connection && retrying && initial)
    return (
      <SafeAreaView
        edges={["bottom"]}
        style={[s.fill, s.center, { backgroundColor: c.paper }]}
      >
        <Brand />
        <Text style={[s.place, { color: c.ink }]}>Can’t reach Worktable</Text>
        <Text style={[s.body, { color: c.muted }]}>
          {new URL(initial).host}
        </Text>
        <Action
          primary
          label={busy ? "Connecting…" : "Try Again"}
          disabled={busy}
          onPress={() => void connect(initial, undefined, true)}
        />
        {fallback}
        <Action
          label="Use Another Address"
          disabled={busy}
          tone={c.muted}
          onPress={() => {
            setRetrying(false)
            setAddress("")
          }}
        />
        <Action
          label="Private Notes"
          icon={LockKeyhole}
          disabled={busy}
          onPress={() => setConnection(disconnected)}
        />
      </SafeAreaView>
    )
  if (!connection)
    return (
      <SafeAreaView
        edges={["bottom"]}
        style={[s.fill, { backgroundColor: c.paper }]}
      >
        <AboveKeyboard>
          <ScrollView
            contentContainerStyle={{
              flexGrow: 1,
              justifyContent: "center",
              paddingHorizontal: 26,
              paddingVertical: 36,
            }}
            keyboardShouldPersistTaps="handled"
          >
            <View
              style={{
                width: "100%",
                maxWidth: 440,
                alignSelf: "center",
                gap: 16,
              }}
            >
              <View style={[s.row, { marginBottom: 6 }]}>
                <Brand />
                <Text style={[s.title, { color: c.ink }]}>Worktable</Text>
              </View>
              <Text
                accessibilityRole="header"
                style={[s.display, { color: c.ink }]}
              >
                {login ? "Welcome back" : "Open your Worktable"}
              </Text>
              {login ? (
                <Text style={[s.body, { color: c.muted }]}>
                  {new URL(login).host}
                </Text>
              ) : null}
              <TextInput
                key={login}
                selectionColor={c.focus}
                defaultValue={login ? "" : address}
                placeholderTextColor={c.muted}
                onChangeText={(v) => {
                  setProblem("")
                  if (login) setPassword(v)
                  else setAddress(v)
                }}
                style={[
                  s.field,
                  {
                    color: c.ink,
                    backgroundColor: c.raised,
                    borderColor: c.edge,
                  },
                ]}
                autoFocus={!!login}
                secureTextEntry={!!login}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete={login ? "current-password" : "off"}
                accessibilityLabel={login ? "Password" : "Worktable address"}
                inputMode={login ? "text" : "url"}
                placeholder={login ? "Password" : "work.example.org"}
                returnKeyType="go"
                submitBehavior="submit"
                onSubmitEditing={() => {
                  if (!busy && (!login || password))
                    void connect(login || address, password)
                }}
              />
              {!!problem && (
                <Text
                  accessibilityRole="alert"
                  style={[s.body, { color: c.warning }]}
                >
                  {problem}
                </Text>
              )}
              {busy ? (
                <ActivityIndicator style={{ height: 44 }} color={c.focus} />
              ) : (
                <Action
                  primary
                  label={login ? "Sign In" : "Connect"}
                  disabled={login ? !password : !address.trim()}
                  onPress={() => void connect(login || address, password)}
                />
              )}
              {!busy && fallback}
              {login ? (
                <Action
                  label="Use Another Address"
                  disabled={busy}
                  onPress={() => {
                    setLogin("")
                    setPassword("")
                    setProblem("")
                  }}
                />
              ) : null}
              <View
                style={{
                  height: 1,
                  backgroundColor: c.line,
                  marginVertical: 12,
                }}
              />
              <Action
                icon={LockKeyhole}
                label="Private Notes"
                tone={c.muted}
                onPress={() => setConnection(disconnected)}
                disabled={busy}
              />
            </View>
          </ScrollView>
        </AboveKeyboard>
      </SafeAreaView>
    )

  // A saved session can be ready before the launch URL chooses its tab.
  if (!ready) return null
  const preset = c.dark ? DarkTheme : DefaultTheme
  return (
    <Session
      key={connection.origin + scopeOf(connection.workspace)}
      connection={connection}
      expire={expire}
      changed={changed}
    >
      <NewThreadDrafts />
      <NavigationContainer
        theme={{
          ...preset,
          colors: {
            ...preset.colors,
            background: c.paper,
            primary: c.focus,
            card: c.paper,
          },
        }}
      >
        <DestinationsView
          disconnect={disconnect}
          incoming={pending}
          setLink={setLink}
        />
      </NavigationContainer>
      {connection.origin && <WarmWeb />}
      <Notices />
    </Session>
  )
}
export default function App() {
  const c = useColors()
  const [ready, error] = useFonts({
    JetBrainsMono: JetBrainsMono_500Medium,
    GeneralMedium: require("../fonts/GeneralSans-Medium.otf"),
    GeneralSemibold: require("../fonts/GeneralSans-Semibold.otf"),
  })
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <SafeAreaView
        edges={["top", "left", "right"]}
        style={[s.fill, { backgroundColor: c.paper }]}
      >
        <StatusBar style={c.dark ? "light" : "dark"} />
        {/* What is placed by its edges, like a notice, starts under the clock. */}
        <View style={s.fill}>
          {/* The next frame has the app's fonts. A spinner would only flash. */}
          {(ready || error) && <Phone />}
        </View>
      </SafeAreaView>
      <Clock />
    </SafeAreaProvider>
  )
}
