import { useEffect, useState } from "react"
import { Linking, Platform } from "react-native"
import { Alert } from "./alert"
import { device } from "./device"
import { incomingPath, incomingTitle, linkedTarget, pageLink } from "./model"

export type PendingLink = { url: string }

// Listen above the login screen. A second tap during restore supersedes the
// launch intent, and remounting the navigator must not replay a consumed link.
export function useIncomingLink() {
  const [pending, set] = useState<PendingLink>()
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let initial = true
    const listener = Linking.addEventListener("url", ({ url }) => {
      initial = false
      set({ url })
      setReady(true)
    })
    // A slow native request must not hold the login screen or a saved
    // workspace indefinitely. A late link still opens on the active tab.
    const timeout = setTimeout(() => setReady(true), 250)
    void Linking.getInitialURL()
      .then((url) => {
        if (initial && url) set({ url })
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timeout)
        if (initial) setReady(true)
      })
    return () => {
      clearTimeout(timeout)
      initial = false
      listener.remove()
    }
  }, [])
  return { pending, set, ready }
}

export function browser(url: string) {
  if (!pageLink(url)) return
  const open =
    Platform.OS === "android" ? device.openBrowser(url) : Linking.openURL(url)
  void open.catch(() => Alert.alert("Couldn’t open link"))
}

export async function openLink(
  raw: string,
  origin: string,
  visit: (path: string, title?: string) => boolean,
  active: () => boolean,
  title = incomingTitle(raw)
) {
  let path = incomingPath(raw, origin)
  const linked = linkedTarget(raw)
  if (!path && linked && origin && Platform.OS === "android") {
    // Check the current binding on this server only when following a Cloud
    // link. Don't hold on to a previously linked device after a re-link.
    const id = await device.linkedDestination(origin).catch(() => "")
    if (id === linked.id) path = linked.path
  }
  if (!active() || (path && visit(path, title))) return
  const url = pageLink(raw)
  if (!url) return
  Alert.alert(
    "Open in browser?",
    linked
      ? "This link couldn’t be matched to your connected Worktable."
      : url.host,
    [
      { text: "Cancel", style: "cancel" },
      { text: "Open", onPress: () => browser(url.href) },
    ]
  )
}
