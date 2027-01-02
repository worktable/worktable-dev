import { useCallback, useEffect, useState } from "react"
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native"
import { Alert } from "./alert"
import {
  NavigationContainer,
  useIsFocused,
  DefaultTheme,
  DarkTheme,
} from "@react-navigation/native"
import { createNativeStackNavigator } from "@react-navigation/native-stack"
import { useFonts } from "expo-font"
import { Places } from "./Places"
import { TopContext, type Destinations } from "./tabs"
import { barOptions } from "./bars"
import { JetBrainsMono_500Medium } from "@expo-google-fonts/jetbrains-mono/500Medium"
import { StatusBar } from "expo-status-bar"
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
} from "react-native-safe-area-context"
import LockKeyhole from "lucide-react-native/icons/lock-keyhole"
import { useQueryClient } from "@tanstack/react-query"
import { DimmedBar, Notices } from "./Notice"
import { AboveKeyboard, ScreenFrame } from "./ScreenFrame"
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
  webLink,
  worktableName,
} from "./model"
import { Session } from "./live"
import { browser, openLink, useIncomingLink } from "./links"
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
import { IconWeight } from "./icons"
import { InboxBar } from "./InboxBar"
import { WarmWeb, WorktableView } from "./WorktableView"
import { Activity } from "./Activity"
import { Archived } from "./Archived"
import { Browse } from "./Browse"
import { CreateSheet } from "./Create"
import { NewThread } from "./New"
import { NotesScreen } from "./Notes"
import { Search, SearchScreen } from "./Search"
import { Space } from "./Space"
import { Destination } from "./Threads"
import { ConversationView } from "./Conversation"
import { ItemScreen } from "./Item"
import { useKeepNewThreadDrafts } from "./drafts"
import { noteOpened } from "./visit"
import { noteRecent } from "./recent"
import { useDestination, type Routes, type Screen } from "./navigation"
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
      created={route.params.created}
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

/** The places in the tab bar, or only private notes without a Worktable. */
function Start({
  navigation: nav,
  incoming,
  setLink,
  disconnect,
}: Screen<"Start"> & FlowProps) {
  const { origin } = useSession()
  const pending = usePending()
  const navigate = useDestination(nav)
  const focused = useIsFocused()
  const [making, make] = useState(false)
  const [tops] = useState(() => new Map<string, () => void>())
  const [initial] = useState<keyof Destinations>(() => {
    const path = incoming && incomingPath(incoming.url, origin)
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
  useEffect(() => {
    if (!origin || !incoming) return
    make(false)
    let active = true
    void openLink(incoming.url, origin, navigate, () => active).finally(() => {
      if (active)
        setLink((current) => (current === incoming ? undefined : current))
    })
    return () => {
      active = false
    }
  }, [origin, incoming, setLink])
  const create = (from: keyof Destinations) =>
    from === "Threads" ? nav.push("New") : make(true)
  const search = (from: keyof Destinations) =>
    nav.push("Search", { threads: from === "Threads" })
  if (!origin)
    return (
      <Browse
        nav={nav}
        page="Notes"
        disconnect={disconnect}
        create={create}
        search={search}
      />
    )
  return (
    <TopContext value={tops}>
      <Places
        initial={initial}
        waiting={pending.total}
        create={create}
        search={search}
        again={(place) => tops.get(place)?.()}
        page={(place) =>
          place === "Search" ? (
            <Search nav={nav} />
          ) : place === "Create" ? null : (
            <Browse
              nav={nav}
              page={place}
              disconnect={disconnect}
              create={create}
              search={search}
            />
          )
        }
      />
      {making && focused && <CreateSheet nav={nav} close={() => make(false)} />}
    </TopContext>
  )
}

/**
 * Everything that opens covers the places, with the tab bar under it. The bar
 * at the top leads back.
 */
function Pages(props: FlowProps) {
  const c = useColors()
  const { origin } = useSession()
  return (
    <Stack.Navigator
      screenLayout={({ route, children }) =>
        // The places each have a frame of their own.
        route.name === "Start" && origin ? (
          children
        ) : (
          <ScreenFrame>{children}</ScreenFrame>
        )
      }
      screenOptions={{
        ...barOptions(c),
        contentStyle: { backgroundColor: c.paper },
        // An iPhone asks the screen for its clock's color, not <StatusBar>.
        ...(Platform.OS === "ios" && {
          statusBarStyle: c.dark ? "light" : "dark",
        }),
      }}
    >
      <Stack.Screen name="Start" options={{ headerShown: !origin }}>
        {(screen) => <Start {...screen} {...props} />}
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
        component={SearchScreen}
        options={
          // Android's has the field itself for a bar.
          Platform.OS === "android"
            ? { headerShown: false, animation: "fade" }
            : undefined
        }
      />
      <Stack.Screen name="New" component={NewThread} />
      <Stack.Screen name="Web" component={Web} />
    </Stack.Navigator>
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
        edges={["top", "bottom"]}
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
        edges={["top", "bottom"]}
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
        <Pages disconnect={disconnect} incoming={pending} setLink={setLink} />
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
      <IconWeight>
        <SafeAreaView
          // The bars and pages reach the top and bottom by themselves.
          edges={["left", "right"]}
          style={[s.fill, { backgroundColor: c.paper }]}
        >
          <StatusBar style={c.dark ? "light" : "dark"} />
          {/* The next frame has the app's fonts. A spinner would only flash. */}
          {(ready || error) && <Phone />}
        </SafeAreaView>
        <DimmedBar />
      </IconWeight>
    </SafeAreaProvider>
  )
}
