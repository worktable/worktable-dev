import { useState } from "react"
import { Platform, Text } from "react-native"
import Constants from "expo-constants"
import Bell from "lucide-react-native/icons/bell"
import Clock from "lucide-react-native/icons/clock-3"
import History from "lucide-react-native/icons/history"
import Library from "lucide-react-native/icons/library"
import Link2 from "lucide-react-native/icons/link-2"
import LogOut from "lucide-react-native/icons/log-out"
import PanelBottom from "lucide-react-native/icons/panel-bottom"
import Settings from "lucide-react-native/icons/settings"
import SunMoon from "lucide-react-native/icons/sun-moon"
import { Actions, acts } from "./actions"
import { useCorner } from "./corner"
import { useStartTemporary } from "./creating"
import type { Nav } from "./navigation"
import {
  hasNotifications,
  LinkSettings,
  LookSettings,
  NotificationSettings,
  useLook,
} from "./PhoneSettings"
import { useSession } from "./session"
import { layout as s, Option, SectionTitle, Sheet, useColors } from "./ui"

const inside = {
  notifications: "Notifications",
  look: "Appearance",
  corner: "Bottom Button",
  links: "Open Links in Worktable",
}

const corners = { create: "Create", search: "Search" }

/** Behind the Worktable's name: its other places, and this phone's settings. */
export function AccountSheet({
  nav,
  disconnect,
  close,
}: {
  nav: Pick<Nav, "push">
  disconnect: () => void
  close: () => void
}) {
  const { origin, workspace } = useSession()
  const c = useColors()
  const [at, show] = useState<keyof typeof inside>()
  const back = () => show(undefined)
  const look = useLook()
  const [corner, choose] = useCorner()
  const [temporary, turn] = useStartTemporary()
  const web = (path: string, title: string) => () =>
    nav.push("Web", { path, title })
  return (
    <Sheet
      title={at ? inside[at] : workspace.name}
      sub={at ? undefined : new URL(origin).host}
      back={at && back}
      close={close}
    >
      {at === "notifications" ? (
        <NotificationSettings />
      ) : at === "look" ? (
        <LookSettings done={back} />
      ) : at === "corner" ? (
        (["create", "search"] as const).map((which) => (
          <Option
            key={which}
            label={corners[which]}
            on={which === corner}
            onPress={() => {
              close()
              choose(which)
            }}
          />
        ))
      ) : at === "links" ? (
        <LinkSettings />
      ) : (
        <>
          <Actions
            close={close}
            of={[
              {
                icon: History,
                label: "Activity",
                run: () => nav.push("Activity"),
              },
              {
                icon: Library,
                label: "Library",
                run: web("/library/", "Library"),
              },
              {
                icon: Settings,
                label: "Settings",
                run: web("/settings", "Settings"),
              },
            ]}
          />
          <SectionTitle title="This Phone" />
          <Actions
            close={close}
            of={acts(
              hasNotifications && {
                icon: Bell,
                label: "Notifications",
                leads: true,
                run: () => show("notifications"),
              },
              {
                icon: SunMoon,
                label: "Appearance",
                detail: look,
                leads: true,
                run: () => show("look"),
              },
              {
                icon: PanelBottom,
                label: inside.corner,
                detail: corners[corner],
                leads: true,
                run: () => show("corner"),
              },
              {
                icon: Clock,
                label: "New Docs",
                detail: temporary ? "Temporary" : "Kept",
                leads: true,
                run: turn,
              },
              Platform.OS === "android" && {
                icon: Link2,
                label: "Open Links in Worktable",
                leads: true,
                run: () => show("links"),
              },
              {
                icon: LogOut,
                label: "Forget Worktable",
                danger: true,
                run: disconnect,
              }
            )}
          />
          <Text
            style={[s.small, s.inset, { color: c.muted, paddingVertical: 10 }]}
          >
            Version {Constants.expoConfig?.version}
          </Text>
        </>
      )}
    </Sheet>
  )
}
