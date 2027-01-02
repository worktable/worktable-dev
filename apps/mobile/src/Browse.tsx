import { useState } from "react"
import { View } from "react-native"
import { useIsFocused } from "@react-navigation/native"
import Plus from "lucide-react-native/icons/plus"
import { AccountSheet } from "./AccountSheet"
import { useTopAct } from "./corner"
import { Pinned } from "./edges"
import { Home } from "./Home"
import { Inbox } from "./Inbox"
import type { Page } from "./model"
import { openTab, type Nav } from "./navigation"
import { Notes } from "./Notes"
import { homeFeed, useFresh, useSession } from "./session"
import { Spaces } from "./Spaces"
import { Threads } from "./Threads"
import { Action, Bar, WorktableTile } from "./ui"

const tile = <WorktableTile />

/** One of the places, or only private notes while no Worktable is connected. */
export function Browse({
  nav,
  page,
  disconnect,
  create,
  search,
}: {
  /** Opens pages over all of the places. */
  nav: Nav
  page: Page
  disconnect: () => void
  create: (from: Exclude<Page, "Notes">) => void
  search: (from: Exclude<Page, "Notes">) => void
}) {
  const { workspace } = useSession()
  const [account, show] = useState(false)
  const focused = useIsFocused()
  const act = useTopAct(page === "Threads", {
    create: () => page !== "Notes" && create(page),
    search: () => page !== "Notes" && search(page),
  })
  // Spaces shows what happened in each of them too.
  useFresh(homeFeed, focused && (page === "Home" || page === "Spaces"))
  if (page === "Notes") return <OnlyNotes nav={nav} disconnect={disconnect} />
  return (
    <>
      <Bar
        root
        title={page === "Home" ? workspace.name : page}
        lead={page === "Home" ? tile : undefined}
        menu={page === "Home" ? () => show(true) : undefined}
        acts={[act]}
      />
      {page === "Home" ? (
        <Home
          nav={nav}
          shown={focused}
          showInbox={() => openTab(nav, "Inbox")}
        />
      ) : page === "Threads" ? (
        <Threads nav={nav} />
      ) : page === "Spaces" ? (
        <Spaces nav={nav} />
      ) : (
        <Inbox nav={nav} />
      )}
      {account && (
        <AccountSheet
          nav={nav}
          disconnect={disconnect}
          close={() => show(false)}
        />
      )}
    </>
  )
}

function OnlyNotes({ nav, disconnect }: { nav: Nav; disconnect: () => void }) {
  return (
    <>
      <Bar
        root
        title="Private Notes"
        acts={[{ label: "Connect", onPress: disconnect }]}
      />
      <Pinned
        foot={
          <View style={{ padding: 12 }}>
            <Action
              icon={Plus}
              label="New Private Note"
              primary
              onPress={() => nav.push("Capture", { item: null })}
            />
          </View>
        }
      >
        <Notes nav={nav} />
      </Pinned>
    </>
  )
}
