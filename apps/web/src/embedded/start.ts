// Connects the page to the bar, the menu and the Back the mobile app draws
// around it.

import type { AnyRouter } from "@tanstack/react-router"
import type { EmbeddedStart } from "@/lib/embedded"
import { onOpenSettings, settingsAgent } from "@/lib/settings-open"
import { showTheme } from "@/lib/theme"
import { runAction, offerPrint } from "./actions"
import { receive, send } from "./bridge"
import { takeNavigation } from "./navigation"
import { closeTopOverlay, trackOverlays } from "./overlays"

let started = false

/** Connect the page to the app. Call it before anything renders. */
export function startEmbedded(router: AnyRouter): void {
  if (started) return
  started = true
  const { theme, prints } =
    (window as Window & { __worktableApp?: Partial<EmbeddedStart> })
      .__worktableApp ?? {}
  if (theme === "light" || theme === "dark") showTheme(theme)
  if (prints) {
    offerPrint()
    window.print = () => send({ type: "print" })
  }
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
