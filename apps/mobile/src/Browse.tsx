import { useEffect, useState, type Dispatch, type SetStateAction } from "react"
import {
  BackHandler,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native"
import { useIsFocused } from "@react-navigation/native"
import Bell from "lucide-react-native/icons/bell"
import ChevronDown from "lucide-react-native/icons/chevron-down"
import FileText from "lucide-react-native/icons/file-text"
import FolderPlus from "lucide-react-native/icons/folder-plus"
import History from "lucide-react-native/icons/history"
import Library from "lucide-react-native/icons/library"
import Link2 from "lucide-react-native/icons/link-2"
import LockKeyhole from "lucide-react-native/icons/lock-keyhole"
import LogOut from "lucide-react-native/icons/log-out"
import Plus from "lucide-react-native/icons/plus"
import SearchIcon from "lucide-react-native/icons/search"
import Settings from "lucide-react-native/icons/settings"
import SquarePen from "lucide-react-native/icons/square-pen"
import StickyNote from "lucide-react-native/icons/sticky-note"
import { Home } from "./Home"
import { Inbox } from "./Inbox"
import { openLink, type PendingLink } from "./links"
import type { Page } from "./model"
import { useDestination, type Screen } from "./navigation"
import { Notes } from "./Notes"
import { hasNotifications, LinkSettings, Notifications } from "./PhoneSettings"
import { useFresh, usePending, useSession, useSpaces } from "./session"
import { ChooseSpace, NewSpace, Spaces } from "./Spaces"
import { TopContext } from "./tabs"
import { Threads } from "./Threads"
import {
  Action,
  WorktableTile,
  Choice,
  Navigation,
  Sheet,
  layout as s,
  useColors,
} from "./ui"

type Menu =
  "account" | "add" | "doc" | "space" | "notifications" | "links" | undefined

/** The four tabs, or only private notes while no Worktable is connected. */
export function Browse({
  navigation: nav,
  route,
  disconnect,
  incoming,
  setLink,
}: Screen<"Start"> & {
  disconnect: () => void
  incoming?: PendingLink
  setLink: Dispatch<SetStateAction<PendingLink | undefined>>
}) {
  const { origin, workspace } = useSession(),
    c = useColors(),
    pending = usePending(),
    spaces = useSpaces()
  const [page, setPage] = useState<Page>(origin ? "Home" : "Notes")
  const [visited, setVisited] = useState<Page[]>([page])
  const [tops] = useState(() => new Map<Page, () => void>())
  const navigate = useDestination(nav)
  const [menu, show] = useState<Menu>()
  const focused = useIsFocused()
  const close = () => show(undefined)
  useFresh("home", focused && page === "Home")
  useEffect(() => {
    if (!origin || !incoming) return
    let active = true
    close()
    void openLink(incoming.url, origin, navigate, () => active).finally(() => {
      if (active)
        setLink((current) => (current === incoming ? undefined : current))
    })
    return () => {
      active = false
    }
  }, [origin, incoming, setLink])
  function select(next: Page) {
    if (next === page) tops.get(next)?.()
    setPage(next)
    setVisited((list) => (list.includes(next) ? list : [...list, next]))
  }
  useEffect(() => {
    if (route.params?.page) {
      select(route.params.page)
      nav.setParams({ page: undefined })
    }
  }, [route.params?.page, nav])
  // Back leaves the app from Home, and goes to Home from anywhere else.
  useEffect(() => {
    if (!focused || !origin || page === "Home") return
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      setPage("Home")
      return true
    })
    return () => back.remove()
  }, [focused, origin, page])
  function go(visit: () => void) {
    return () => {
      close()
      visit()
    }
  }
  const capture = go(() => nav.push("Capture", { item: null }))
  const start = go(() => nav.push("New"))
  const web = (path: string, title: string) =>
    go(() => nav.push("Web", { path, title }))
  return (
    <TopContext.Provider value={tops}>
      <View
        style={[
          s.bar,
          {
            gap: 0,
            paddingLeft: 16,
            paddingRight: 8,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderColor: c.line,
          },
        ]}
      >
        {page === "Home" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={workspace.name + ", Menu"}
            onPress={() => show("account")}
            style={[s.row, s.fill, { minHeight: 48, gap: 8 }]}
          >
            <WorktableTile />
            <Text
              style={[s.title, { color: c.ink, fontSize: 18, flexShrink: 1 }]}
              numberOfLines={1}
            >
              {workspace.name}
            </Text>
            <ChevronDown size={16} color={c.muted} />
          </Pressable>
        ) : (
          <Text
            accessibilityRole="header"
            style={[
              s.fill,
              s.title,
              { fontSize: 21, lineHeight: 29, color: c.ink },
            ]}
          >
            {page === "Notes" ? "Private Notes" : page}
          </Text>
        )}
        {page === "Inbox" && hasNotifications && (
          <Action
            compact
            icon={Bell}
            label="Notifications"
            onPress={() => show("notifications")}
          />
        )}
        {page === "Notes" ? (
          <Action label="Connect" icon={LockKeyhole} onPress={disconnect} />
        ) : (
          <Action
            compact
            icon={SearchIcon}
            label="Search"
            onPress={() => nav.push("Search", { threads: page === "Threads" })}
          />
        )}
      </View>
      {visited.map((key) => (
        <View style={[s.fill, key !== page && { display: "none" }]} key={key}>
          {key === "Home" ? (
            <Home nav={nav} showInbox={() => select("Inbox")} />
          ) : key === "Threads" ? (
            <Threads nav={nav} />
          ) : key === "Spaces" ? (
            <Spaces nav={nav} />
          ) : key === "Notes" ? (
            <Notes nav={nav} />
          ) : (
            <Inbox nav={nav} />
          )}
        </View>
      ))}
      {origin ? (
        <Navigation
          page={page}
          select={select}
          create={page === "Threads" ? start : () => show("add")}
          count={pending.data?.total ?? 0}
        />
      ) : (
        <View style={[s.inset, { padding: 12 }]}>
          <Action
            icon={Plus}
            label="New Private Note"
            primary
            onPress={capture}
          />
        </View>
      )}
      {menu === "links" && <LinkSettings close={close} />}
      {menu === "notifications" && <Notifications close={close} />}
      {menu === "doc" && (
        <ChooseSpace
          pick={(row) => {
            close()
            nav.push("Space", { row, create: true })
          }}
          close={close}
        />
      )}
      {menu === "space" && (
        <NewSpace close={close} opened={(row) => nav.push("Space", { row })} />
      )}
      {menu === "account" && (
        <Sheet title={workspace.name} close={close}>
          <Text style={[s.caption, s.inset, { color: c.muted }]}>
            {new URL(origin).host}
          </Text>
          <Choice
            icon={History}
            label="Activity"
            onPress={web("/activity", "Activity")}
          />
          <Choice
            icon={Library}
            label="Library"
            onPress={web("/library/", "Library")}
          />
          {hasNotifications && (
            <Choice
              icon={Bell}
              label="Notifications"
              onPress={() => show("notifications")}
            />
          )}
          {Platform.OS === "android" && (
            <Choice
              icon={Link2}
              label="Open Links in Worktable"
              onPress={() => show("links")}
            />
          )}
          <Choice
            icon={Settings}
            label="Settings"
            onPress={web("/settings", "Settings")}
          />
          <Choice
            icon={LogOut}
            label="Forget Worktable"
            danger
            onPress={go(disconnect)}
          />
        </Sheet>
      )}
      {menu === "add" && (
        <Sheet title="Create" close={close}>
          <Choice icon={SquarePen} label="New Thread" onPress={start} />
          {spaces.rows.some((row) => !row.readOnly) && (
            <Choice
              icon={FileText}
              label="New Doc"
              onPress={() => show("doc")}
            />
          )}
          <Choice
            icon={FolderPlus}
            label="New Space"
            onPress={() => show("space")}
          />
          <Choice icon={StickyNote} label="Private Note" onPress={capture} />
        </Sheet>
      )}
    </TopContext.Provider>
  )
}
