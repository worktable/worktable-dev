import { useEffect, useState, type Dispatch, type SetStateAction } from "react"
import { Platform, View } from "react-native"
import { useIsFocused } from "@react-navigation/native"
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
import { useFresh, useSession, homeFeed } from "./session"
import { Spaces } from "./Spaces"
import type { TabsNav } from "./tabs"
import { Threads } from "./Threads"
import { Action, WorktableTile, layout as s, CreateButton, Top } from "./ui"

type Menu = "account" | "add" | undefined

/** The four tabs, or only private notes while no Worktable is connected. */
export function Browse({
  navigation: nav,
  page,
  disconnect,
  incoming,
  setLink,
}: Screen<"Start"> & {
  page: Page
  disconnect: () => void
  incoming?: PendingLink
  setLink: Dispatch<SetStateAction<PendingLink | undefined>>
}) {
  const { origin, workspace } = useSession()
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
  function go(visit: () => void) {
    return () => {
      close()
      visit()
    }
  }
  const capture = go(() => nav.push("Capture", { item: null }))
  const start = go(() => nav.push("New"))
  const create = (
    <CreateButton
      thread={page === "Threads"}
      onPress={page === "Threads" ? start : () => show("add")}
    />
  )
  const search = (
    <Action
      compact
      icon={SearchIcon}
      label="Search"
      onPress={() => nav.push("Search", { threads: page === "Threads" })}
    />
  )
  return (
    <>
      <Top
        leading={page === "Home" ? <WorktableTile /> : undefined}
        title={
          page === "Home"
            ? workspace.name
            : page === "Notes"
              ? "Private Notes"
              : page
        }
        onPress={page === "Home" ? () => show("account") : undefined}
        left={Platform.OS === "ios" && origin ? search : undefined}
        right={
          page === "Notes" ? (
            <Action label="Connect" icon={LockKeyhole} onPress={disconnect} />
          ) : Platform.OS === "ios" ? (
            create
          ) : (
            search
          )
        }
      />
      {page === "Home" ? (
        <Home
          nav={nav}
          shown={focused}
          showInbox={() => nav.getParent<TabsNav>().jumpTo("Inbox")}
        />
      ) : page === "Threads" ? (
        <Threads nav={nav} />
      ) : page === "Spaces" ? (
        <Spaces nav={nav} />
      ) : page === "Notes" ? (
        <Notes nav={nav} />
      ) : (
        <Inbox nav={nav} />
      )}
      {origin ? (
        Platform.OS === "android" && create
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
      {menu === "account" && (
        <AccountSheet nav={nav} disconnect={disconnect} close={close} />
      )}
      {menu === "add" && <CreateSheet nav={nav} close={close} />}
    </>
  )
}
