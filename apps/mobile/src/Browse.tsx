import { useEffect, useState, type Dispatch, type SetStateAction } from "react"
import { BackHandler, View } from "react-native"
import { useIsFocused } from "@react-navigation/native"
import Bell from "lucide-react-native/icons/bell"
import LockKeyhole from "lucide-react-native/icons/lock-keyhole"
import Plus from "lucide-react-native/icons/plus"
import SearchIcon from "lucide-react-native/icons/search"
import { CreateSheet } from "./Create"
import { Home } from "./Home"
import { Inbox } from "./Inbox"
import { openLink, type PendingLink } from "./links"
import type { Page } from "./model"
import { useDestination, type Screen } from "./navigation"
import { Notes } from "./Notes"
import { AccountSheet } from "./AccountSheet"
import { hasNotifications, NotificationSettings } from "./PhoneSettings"
import { useFresh, usePending, useSession, homeFeed } from "./session"
import { Spaces } from "./Spaces"
import { TopContext } from "./tabs"
import { Threads } from "./Threads"
import {
  Action,
  WorktableTile,
  layout as s,
  Navigation,
  Sheet,
  Top,
} from "./ui"

type Menu = "account" | "add" | "notifications" | undefined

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
    pending = usePending()
  const [page, setPage] = useState<Page>(origin ? "Home" : "Notes")
  const [visited, setVisited] = useState<Page[]>([page])
  const [tops] = useState(() => new Map<Page, () => void>())
  const navigate = useDestination(nav)
  const [menu, show] = useState<Menu>()
  const focused = useIsFocused()
  const close = () => show(undefined)
  // Spaces shows what happened in each of them too.
  useFresh(homeFeed, focused && (page === "Home" || page === "Spaces"))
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
  return (
    <TopContext.Provider value={tops}>
      <Top
        place
        leading={page === "Home" ? <WorktableTile /> : undefined}
        title={
          page === "Home"
            ? workspace.name
            : page === "Notes"
              ? "Private Notes"
              : page
        }
        menu={page === "Home"}
        onPress={page === "Home" ? () => show("account") : undefined}
        right={
          page === "Notes" ? (
            <Action label="Connect" icon={LockKeyhole} onPress={disconnect} />
          ) : (
            <>
              {page === "Inbox" && hasNotifications && (
                <Action
                  compact
                  icon={Bell}
                  label="Notifications"
                  onPress={() => show("notifications")}
                />
              )}
              <Action
                compact
                icon={SearchIcon}
                label="Search"
                onPress={() =>
                  nav.push("Search", { threads: page === "Threads" })
                }
              />
            </>
          )
        }
      />
      {visited.map((key) => (
        <View style={[s.fill, key !== page && { display: "none" }]} key={key}>
          {key === "Home" ? (
            <Home
              nav={nav}
              shown={page === "Home"}
              showInbox={() => select("Inbox")}
            />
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
          count={pending.total}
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
      {menu === "notifications" && (
        <Sheet title="Notifications" close={close}>
          <NotificationSettings />
        </Sheet>
      )}
      {menu === "account" && (
        <AccountSheet nav={nav} disconnect={disconnect} close={close} />
      )}
      {menu === "add" && <CreateSheet nav={nav} close={close} />}
    </TopContext.Provider>
  )
}
