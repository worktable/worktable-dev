import { useEffect, useState } from "react"
import {
  ActivityIndicator,
  AppState,
  PermissionsAndroid,
  Platform,
  Text,
  View,
} from "react-native"
import { Alert } from "./alert"
import Bell from "lucide-react-native/icons/bell"
import BellOff from "lucide-react-native/icons/bell-off"
import Settings from "lucide-react-native/icons/settings"
import { device, type AlertsStatus } from "./device"
import { cloudOrigin } from "./model"
import { scopeOf, useSession } from "./session"
import { usePref } from "./prefs"
import { Choice, layout as s, Option, useColors } from "./ui"

export const hasNotifications =
  Platform.OS === "android" && Number(Platform.Version) >= 26

export function NotificationSettings() {
  const { origin, workspace } = useSession()
  const scope = scopeOf(workspace)
  const c = useColors()
  const [status, set] = useState<AlertsStatus>()
  const [busy, setBusy] = useState(false)
  const [problem, report] = useState("")
  useEffect(() => {
    const check = async () => {
      try {
        const current = await device.alerts(origin, scope, "status")
        if (
          current === "blocked" &&
          Number(Platform.Version) >= 33 &&
          !(await PermissionsAndroid.check(
            PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
          ))
        ) {
          set("off")
        } else set(current)
      } catch {
        report("Couldn’t check notifications.")
      }
    }
    check()
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") void check()
    })
    return () => listener.remove()
  }, [origin, scope])

  async function run(action: "on" | "off" | "test" | "settings") {
    if (busy) return
    report("")
    setBusy(true)
    try {
      if (
        action === "on" &&
        Number(Platform.Version) >= 33 &&
        (await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
        )) !== "granted"
      ) {
        set("blocked")
        return
      }
      if (action !== "settings") set(await device.alerts(origin, scope, action))
      else await device.alerts(origin, scope, action)
    } catch {
      report("Couldn’t change notifications. Try again.")
    } finally {
      setBusy(false)
    }
  }
  const on = status === "on"
  return (
    <>
      <Text style={[s.body, s.inset, { color: c.muted, marginBottom: 8 }]}>
        {problem ||
          (on
            ? "On. Names and messages stay hidden on the lock screen."
            : status === "blocked"
              ? "Android is blocking notifications from Worktable."
              : status === "old"
                ? "This Worktable needs an update before it can send notifications."
                : status === "unavailable"
                  ? "Notifications need Google Play services, which this phone doesn’t have."
                  : "Hear about replies and questions when the app is closed.")}
      </Text>
      {busy || (!status && !problem) ? (
        <ActivityIndicator style={s.item} color={c.focus} />
      ) : (
        <>
          {on && (
            <Choice
              icon={Bell}
              label="Send a Test"
              onPress={() => void run("test")}
            />
          )}
          {(!status || status === "off") && (
            <Choice
              icon={Bell}
              label="Turn On"
              onPress={() => void run("on")}
            />
          )}
          {(on || status === "blocked") && (
            <Choice
              icon={Settings}
              label="Android Settings"
              onPress={() => void run("settings")}
            />
          )}
          {on && (
            <Choice
              icon={BellOff}
              label="Turn Off"
              onPress={() => void run("off")}
            />
          )}
        </>
      )}
    </>
  )
}

export function LinkSettings() {
  const { origin } = useSession()
  const c = useColors()
  const [hosts, setHosts] = useState<Record<string, boolean>>()
  const direct = new URL(origin).hostname
  useEffect(() => {
    const check = () =>
      void device.linkHosts().then(setHosts, () => setHosts({}))
    check()
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "active") check()
    })
    return () => listener.remove()
  }, [])
  const rows = Object.entries(hosts ?? {}).filter(
    ([host]) => host === direct || host === new URL(cloudOrigin).hostname
  )
  return (
    <>
      {!hosts ? (
        <ActivityIndicator color={c.focus} />
      ) : (
        <>
          {rows.some(([, on]) => !on) && (
            <Text style={[s.body, s.inset, { color: c.muted }]}>
              In Android settings, turn on “Open supported links” and add the
              addresses below.
            </Text>
          )}
          {rows.map(([host, on]) => (
            <View key={host} style={s.item}>
              <Text
                numberOfLines={1}
                style={[s.fill, s.label, { color: c.ink }]}
              >
                {host}
              </Text>
              <Text style={[s.body, { color: on ? c.focus : c.muted }]}>
                {on ? "On" : "Off"}
              </Text>
            </View>
          ))}
          {!(direct in hosts) && (
            <Text style={[s.body, s.inset, { color: c.muted }]}>
              For a link to {direct}, choose Share → Worktable → Open.
            </Text>
          )}
          <Choice
            icon={Settings}
            label="Android Settings"
            onPress={() =>
              void device
                .linkSettings()
                .catch(() => Alert.alert("Couldn’t open Android Settings"))
            }
          />
        </>
      )}
    </>
  )
}

const looks = [
  [undefined, "System"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const
export function useLook() {
  const [look] = usePref("look")
  return looks.find(([key]) => key === look)![1]
}
export function LookSettings({ done }: { done: () => void }) {
  const [look, choose] = usePref("look")
  return looks.map(([key, label]) => (
    <Option
      key={label}
      label={label}
      on={key === look}
      onPress={() => {
        done()
        choose(key)
      }}
    />
  ))
}
