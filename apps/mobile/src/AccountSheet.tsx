import { useState } from "react"
import { Platform, Text } from "react-native"
import Constants from "expo-constants"
import Bell from "lucide-react-native/icons/bell"
import History from "lucide-react-native/icons/history"
import Library from "lucide-react-native/icons/library"
import Link2 from "lucide-react-native/icons/link-2"
import LogOut from "lucide-react-native/icons/log-out"
import Settings from "lucide-react-native/icons/settings"
import SunMoon from "lucide-react-native/icons/sun-moon"
import { Actions, acts } from "./actions"
import type { Nav } from "./navigation"
import {
  hasNotifications,
  LinkSettings,
  LookSettings,
  NotificationSettings,
  useLook,
} from "./PhoneSettings"
import { useSession } from "./session"
import { layout as s, SectionTitle, Sheet, useColors } from "./ui"

const inside = {
  notifications: "Notifications",
  look: "Appearance",
  links: "Open Links in Worktable",
}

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
