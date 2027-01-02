// Connects the page to the bar, the menu and the Back the mobile app draws
// around it.

import type { AnyRouter } from "@tanstack/react-router"
import type { EmbeddedStart } from "@/lib/embedded"
import { noteCreated } from "@/hooks/use-new-doc"
import { onOpenSettings, settingsAgent } from "@/lib/settings-open"
import { showTheme } from "@/lib/theme"
import { runAction, offerPrint } from "./actions"
import { receive, send } from "./bridge"
import { documentAt, takeNavigation } from "./navigation"
import { closeTopOverlay, trackOverlays } from "./overlays"

let started = false

/** Connect the page to the app. Call it before anything renders. */
export function startEmbedded(router: AnyRouter): void {
  if (started) return
  started = true
  const { theme, prints, created } =
    (window as Window & { __worktableApp?: Partial<EmbeddedStart> })
      .__worktableApp ?? {}
  if (theme === "light" || theme === "dark") showTheme(theme)
  if (prints) {
    offerPrint()
    window.print = () => send({ type: "print" })
  }
  const doc = created && documentAt(window.location.pathname)
  if (doc) noteCreated(doc.spaceId, doc.path)
  trackOverlays()
  takeNavigation(router, router.options.context.queryClient)
  onOpenSettings((section) => {
    void router.navigate({
      to: "/settings",
      search: { section, agent: settingsAgent() },
    })
  })
  receive((event) => {
    if (event.type === "action") runAction(event.id)
    else if (event.type === "theme") showTheme(event.mode)
    // The app asks only while something is open. Nothing is left to close if
    // it closed on the way, so the page itself is what goes.
    else if (event.type === "back" && !closeTopOverlay())
      send({ type: "close" })
  })
}
