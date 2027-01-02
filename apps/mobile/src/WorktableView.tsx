import { noteRecent, readdressRecent } from "./recent"
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react"
import {
  BackHandler,
  Platform,
  StatusBar,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native"
import { useHeaderHeight } from "@react-navigation/elements"
import { useIsFocused, useNavigation } from "@react-navigation/native"
import { useQueryClient } from "@tanstack/react-query"
import { folderLabel } from "../../web/src/lib/space-files"
import { setStringAsync } from "expo-clipboard"
import { randomUUID } from "expo-crypto"
import { Directory, File, Paths } from "expo-file-system"
import Check from "lucide-react-native/icons/check"
import CloudOff from "lucide-react-native/icons/cloud-off"
import Ellipsis from "lucide-react-native/icons/ellipsis"
import FolderOpen from "lucide-react-native/icons/folder-open"
import LinkIcon from "lucide-react-native/icons/link"
import Maximize from "lucide-react-native/icons/maximize"
import Minimize from "lucide-react-native/icons/minimize"
import { WebView } from "react-native-webview"
import { Alert } from "./alert"
import { device, download } from "./device"
import { FilePreview } from "./FilePreview"
import { Between, useEdges } from "./edges"
import { useDimmedBar } from "./Notice"
import { ScrollFade } from "./PageScroll"
import { browser, openLink } from "./links"
import {
  placeOf,
  webMessage,
  within,
  type WebAction,
  type WebMessage,
} from "./model.ts"
import { nameOf, toSpace, useDestination, type Nav } from "./navigation"
import { useSpaces } from "./session"
import { openSettings, returnLink, start } from "./WebFrame"
import {
  Action,
  Bar,
  Choice,
  Empty,
  radius,
  Sheet,
  layout as s,
  symbol,
  useColors,
  type SFSymbol,
} from "./ui"

// Whether the server's pages know the app. The first page says, and the ones
// after it can then open in the right shape at once.
let knowsApp = true

/** The web app's icons for a page's bar, by the name an iPhone has for each. */
const symbols: Record<string, SFSymbol> = {
  check: "checkmark",
  download: "arrow.down.to.line",
  "message-square-plus": "plus.bubble",
  "message-square-text": "text.bubble",
  pencil: "pencil",
  plus: "plus",
  "rotate-ccw": "arrow.counterclockwise",
  "share-2": "square.and.arrow.up",
  "square-pen": "square.and.pencil",
}

/**
 * Android stops the web engine when the last page closes, and starting it takes
 * longer than anything else about opening the next one. This keeps it running.
 */
export function WarmWeb() {
  const [on, setOn] = useState(false)
  useEffect(() => {
    // What the person came for draws first.
    const timer = setTimeout(() => setOn(true), 1500)
    return () => clearTimeout(timer)
  }, [])
  if (!on) return null
  return (
    <View
      pointerEvents="none"
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{ display: "none" }}
    >
      <WebView
        source={{ html: "" }}
        javaScriptEnabled={false}
        onRenderProcessGone={() => setOn(false)}
        onContentProcessDidTerminate={() => setOn(false)}
      />
    </View>
  )
}

/** A page of the web app with the phone's own bar, menu and Back around it. */
export function WorktableView({
  origin,
  path,
  title: given,
  foot,
}: {
  origin: string
  path: string
  title?: string
  /** Stays under the page. */
  foot?: ReactNode
}) {
  const c = useColors()
  const spaces = useSpaces().rows
  const nav = useNavigation<Nav>()
  const navigate = useDestination(nav)
  const cache = useQueryClient()
  const web = useRef<WebView<object>>(null)
  const focused = useIsFocused()
  const [nonce] = useState(randomUUID)
  // The page's address can change while it stays open. Only Retry loads it.
  const [opened, setOpened] = useState(path)
  const address = useRef(path)
  // What the page is called until it says so itself.
  const [title] = useState(() => given ?? nameOf(cache, path))
  const [embedded, setEmbedded] = useState(knowsApp)
  const [shown, setShown] = useState(false)
  const [header, setHeader] =
    useState<Extract<WebMessage, { type: "header" }>>()
  /** The name on the page itself, until it is scrolled away. */
  const [heading, setHeading] = useState("")
  /** The page goes on above what is in sight. */
  const [away, setAway] = useState(false)
  const [overlay, setOverlay] = useState(false)
  const [dimmed, setDimmed] = useState(false)
  const edges = useEdges()
  const barHeight = useHeaderHeight()
  useDimmedBar(dimmed && focused ? Math.max(barHeight, edges.top) : 0)
  const [menu, setMenu] = useState(false)
  const [full, setFull] = useState(false)
  useFullScreen(full && focused)
  const [history, setHistory] = useState(false)
  const [error, setError] = useState(false)
  const [file, setFile] = useState<{
    name: string
    uri?: string
    failed?: () => void
  }>()

  const tell = (event: object) =>
    web.current?.injectJavaScript(
      `window.worktableApp?.dispatch(${JSON.stringify(event)});true;`
    )
  const close = () => nav.goBack()
  function back() {
    if (full) setFull(false)
    else if (error || !shown) close()
    else if (embedded) {
      if (overlay) tell({ type: "back" })
      else close()
    } else if (history) web.current?.goBack()
    else close()
  }
  const latest = useRef(back)
  latest.current = back
  useEffect(() => {
    if (!focused) return
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      latest.current()
      return true
    })
    return () => sub.remove()
  }, [focused])
  useEffect(() => {
    if (shown || error) return
    // Long enough for a slow connection, and then there is something to press.
    const timer = setTimeout(() => setError(true), 20000)
    return () => clearTimeout(timer)
  }, [shown, error, opened])
  const mode: "light" | "dark" = c.dark ? "dark" : "light"
  const [first] = useState(mode)
  useEffect(() => {
    if (shown && embedded) tell({ type: "theme", mode })
  }, [mode, shown, embedded])

  function outside(target: string) {
    void openLink(target, origin, navigate, () => nav.isFocused())
  }
  function visit(target: string, name?: string) {
    if (!nav.isFocused() || !within(origin, origin + target)) return
    // What this page changed shows on the native screen it leads to.
    if (!navigate(target, name)) nav.push("Web", { path: target, title: name })
  }
  async function save(route: string, name: string) {
    setFile({ name })
    try {
      const uri = await download(origin, route, name)
      setFile((current) => current && { name, uri })
    } catch {
      setFile(
        (current) => current && { name, failed: () => void save(route, name) }
      )
    }
  }
  function receive(message: WebMessage) {
    switch (message.type) {
      case "page":
        knowsApp = message.embedded
        setEmbedded(message.embedded)
        setShown(message.ready)
        break
      case "header":
        // The page starts before it knows its name and where it is. What the
        // bar says already is better than half of that.
        setHeader((last) =>
          message.title
            ? message
            : { ...message, title: last?.title, subtitle: last?.subtitle }
        )
        noteRecent(address.current, message.title, message.format)
        break
      case "heading":
        setHeading(message.text)
        setAway(message.away)
        break
      case "overlay":
        setOverlay(message.open)
        setDimmed(message.dims)
        break
      case "navigate":
        visit(message.path, message.title)
        break
      case "replace":
        readdressRecent(address.current, message.path)
        address.current = message.path
        break
      case "close":
        if (nav.isFocused()) close()
        break
      case "print":
        if (nav.isFocused())
          void device
            .print(header?.title ?? title ?? "Worktable")
            .catch(() => Alert.alert("Couldn’t print this page"))
        break
      case "download":
        if ("data" in message) {
          const folder = new Directory(Paths.cache, "thread-files", "made-here")
          folder.create({ intermediates: true, idempotent: true })
          const made = new File(folder, message.name)
          made.create({ overwrite: true })
          made.write(message.data, { encoding: "base64" })
          setFile({ name: message.name, uri: made.uri })
        } else if (
          /^\/api\/spaces\/[\w-]+\/documents\/file\?/.test(message.path)
        )
          void save(message.path.slice("/api/".length), message.name)
        // A whole Worktable is too large to pass through the app.
        else browser(origin + message.path)
    }
  }
  function retry() {
    setError(false)
    setShown(false)
    setHeader(undefined)
    setHeading("")
    setAway(false)
    setOverlay(false)
    setDimmed(false)
    setOpened(address.current)
  }

  // Servers that don't know the app open Settings over Home, on request.
  const settings = /^\/settings(?:\/([a-z-]+))?$/.exec(opened)
  const target = !settings
    ? opened
    : embedded
      ? "/settings" + (settings[1] ? "?section=" + settings[1] : "")
      : "/"
  const uri = origin + target
  // Android's web view follows the phone's text size, up to this, by itself.
  const { fontScale } = useWindowDimensions()
  const size = Platform.OS === "ios" ? Math.min(2, fontScale) : 1
  const actions = header?.actions ?? []
  // The bridge sends selection, primary and secondary in priority order.
  const inBar = actions.filter(({ prominent }) => prominent).slice(0, 1)
  const rest = actions.filter((action) => !inBar.includes(action))
  const inMenu = [...rest].sort((a, b) => rank(a) - rank(b))
  const at = placeOf(address.current)
  const place = at && spaces.find((row) => row.spaceId === at.space)
  const where =
    header?.subtitle ??
    [
      place?.title,
      ...(place ? at.folder.split("/").filter(Boolean).map(folderLabel) : []),
      place && opened.includes("/records/") && "Records",
    ]
      .filter(Boolean)
      .join(" / ")
  const link = !settings && !error
  const canOpen = !overlay && !error && !!(place || inMenu.length || link)
  useEffect(() => {
    nav.setOptions({
      gestureEnabled: !(full || (embedded ? overlay : history)),
    })
  }, [nav, full, embedded, overlay, history])
  const run = (action: WebAction) => tell({ type: "action", id: action.id })
  const bar = !full && (embedded || !shown || error)
  const called = header?.title ?? title ?? (settings ? "Settings" : "Page")
  useLayoutEffect(() => {
    nav.setOptions({ headerShown: bar })
  }, [nav, bar])
  return (
    <View style={s.fill}>
      <Bar
        title={called}
        // Once is enough, and the page's own is the larger.
        bare={shown && !error && heading === called}
        back={back}
        acts={
          error
            ? []
            : inBar.map((action) => {
                const icon = symbol(action.icon)
                const apple = symbols[action.icon ?? ""]
                return {
                  label: action.label,
                  // An icon the phone doesn't have gives way to its words.
                  icon: Platform.OS === "ios" && !apple ? undefined : icon,
                  symbol: apple,
                  disabled: action.disabled || overlay,
                  onPress: () => run(action),
                }
              })
        }
        menu={canOpen ? () => setMenu(true) : undefined}
      />
      {error || !within(origin, uri) ? (
        <Between>
          <Empty
            icon={CloudOff}
            title="Couldn’t open this page"
            action={{ label: "Try Again", onPress: retry }}
          />
        </Between>
      ) : (
        <View style={[s.fill, { paddingTop: edges.top }]}>
          <WebView<object>
            ref={web}
            key={uri}
            source={{ uri }}
            applicationNameForUserAgent="WorktableApp/1"
            style={{ backgroundColor: c.paper }}
            automaticallyAdjustContentInsets={false}
            contentInsetAdjustmentBehavior="never"
            // An iPhone's own bar over the keyboard, on top of the page's tools.
            hideKeyboardAccessoryView
            injectedJavaScriptBeforeContentLoaded={start(nonce, first, size)}
            injectedJavaScript={
              start(nonce, first, size) +
              (settings && !embedded ? openSettings(settings[1]) : "")
            }
            onMessage={(event) => {
              if (!within(origin, event.nativeEvent.url)) return
              const message = webMessage(event.nativeEvent.data, nonce)
              if (message) receive(message)
            }}
            originWhitelist={["*"]}
            onShouldStartLoadWithRequest={(request) => {
              const page = request.isTopFrame !== false
              if (request.url === returnLink) {
                if (page) back()
                return false
              }
              if (request.url.startsWith(returnLink + "visit/")) {
                if (page)
                  try {
                    visit(
                      decodeURIComponent(
                        request.url.slice((returnLink + "visit/").length)
                      )
                    )
                  } catch {}
                return false
              }
              if (within(origin, request.url)) return true
              if (page) outside(request.url)
              return false
            }}
            onOpenWindow={(event) => outside(event.nativeEvent.targetUrl)}
            onNavigationStateChange={(state) => {
              if (!within(origin, state.url) && state.url !== "about:blank") {
                web.current?.stopLoading()
                setError(true)
              }
              setHistory(state.canGoBack)
            }}
            onError={() => setError(true)}
            onHttpError={({ nativeEvent }) => {
              if (nativeEvent.statusCode >= 500 && !shown) setError(true)
              // The bar's own check of the session asks to sign in again.
              if (nativeEvent.statusCode === 401)
                void cache.invalidateQueries({ queryKey: ["workspace"] })
            }}
            onContentProcessDidTerminate={retry}
            onRenderProcessGone={() => setError(true)}
            webviewDebuggingEnabled={false}
            mediaCapturePermissionGrantType="deny"
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            mixedContentMode="never"
            geolocationEnabled={false}
            thirdPartyCookiesEnabled={false}
            javaScriptCanOpenWindowsAutomatically={false}
            cacheEnabled
          />
          {away && bar && !overlay && (
            <View
              pointerEvents="none"
              style={[StyleSheet.absoluteFill, { top: edges.top }]}
            >
              <ScrollFade color={c.paper} />
            </View>
          )}
          {!shown && <Opening top={edges.top} />}
        </View>
      )}
      {!full && (foot ?? <View style={{ height: edges.bottom }} />)}
      {dimmed && !foot && (
        // A web dialog dims its page. This is the rest of the screen.
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            right: 0,
            bottom: 0,
            left: 0,
            height: edges.bottom,
            backgroundColor: c.backdrop,
          }}
        />
      )}
      {menu && (
        <Sheet
          title={header?.title ?? title}
          sub={
            [!place && where, header?.status].filter(Boolean).join(" · ") ||
            undefined
          }
          close={() => setMenu(false)}
        >
          {place && (
            <Choice
              icon={FolderOpen}
              label={where || place.title}
              onPress={() => {
                setMenu(false)
                toSpace(nav, place, at.folder)
              }}
            />
          )}
          {link && (
            <Choice
              icon={LinkIcon}
              label="Copy Link"
              onPress={() => {
                setMenu(false)
                void setStringAsync(origin + address.current)
              }}
            />
          )}
          {header?.format === "worktable.html" && (
            <Choice
              icon={Maximize}
              label="Full Screen"
              onPress={() => {
                setMenu(false)
                setFull(true)
              }}
            />
          )}
          {inMenu.map((action) => (
            <Choice
              key={action.id}
              icon={action.checked ? Check : (symbol(action.icon) ?? Ellipsis)}
              label={action.label}
              detail={action.detail}
              danger={action.danger}
              disabled={action.disabled}
              onPress={() => {
                setMenu(false)
                run(action)
              }}
            />
          ))}
        </Sheet>
      )}
      {full && (
        // Clear of a cutout, and faint enough to read through.
        <View
          style={{
            position: "absolute",
            top: edges.top + 8,
            right: 8,
            opacity: 0.7,
            borderRadius: radius.control,
            backgroundColor: c.card,
          }}
        >
          <Action
            compact
            icon={Minimize}
            label="Exit Full Screen"
            onPress={() => setFull(false)}
          />
        </View>
      )}
      {file && (
        <FilePreview
          name={file.name}
          uri={file.uri}
          loading={!file.uri && !file.failed}
          retry={file.failed}
          close={() => setFile(undefined)}
        />
      )}
    </View>
  )
}

// A Doc's menu runs in the same order here as where the Doc is listed.
const order = [
  "copy-markdown",
  "copy-html",
  "edit-details",
  "move",
  "pin-home",
  "unpin-home",
  "pin",
  "unpin",
  "keep",
  "make-temporary",
  // What only an open Doc has.
  "",
  "archive",
  "restore",
  "delete",
]
const rank = ({ id, danger }: WebAction) =>
  order.includes(id)
    ? order.indexOf(id)
    : order.indexOf("") + (danger ? order.length : 0)

/** Gives a page the whole screen, and the phone's bars back afterwards. */
function useFullScreen(on: boolean) {
  useEffect(() => {
    if (!on) return
    const set = (on: boolean) =>
      Platform.OS === "android"
        ? void device.fullScreen(on).catch(() => {})
        : StatusBar.setHidden(on, "fade")
    set(true)
    return () => set(false)
  }, [on])
}

/** The outline of a page, until the page itself can be seen. */
function Opening({ top }: { top: number }) {
  const c = useColors()
  return (
    <View
      accessibilityLabel="Opening"
      style={[
        StyleSheet.absoluteFill,
        { top },
        s.inset,
        { backgroundColor: c.paper, gap: 14, paddingTop: 24 },
      ]}
    >
      <View
        style={{
          width: "60%",
          height: 30,
          backgroundColor: c.press,
          borderRadius: radius.small,
          marginBottom: 24,
        }}
      />
      {[94, 84, 70].map((width) => (
        <View
          key={width}
          style={{
            width: `${width}%`,
            height: 14,
            backgroundColor: c.press,
            borderRadius: radius.small,
          }}
        />
      ))}
    </View>
  )
}
