// The web app inside the mobile app: one page at a time, and what connects it
// to the bar and the Back around it. Only the mobile app loads this.

import { Outlet, type AnyRouter } from "@tanstack/react-router"
import { Toaster } from "@worktable/ui/components/sonner"
import { BillingRoot } from "@/components/billing/billing-root"
import { BrowserAnalyticsChoice } from "@/components/browser-analytics-choice"
import { MoveHost } from "@/components/docs/move-host"
import { WelcomeHost } from "@/components/help/welcome-host"
import { PageMetaProvider } from "@/components/page-meta-provider"
import { ScreenViews } from "@/components/screen-views"
import { useTheme } from "@/components/theme-provider"
import { WorkspaceOperationObserver } from "@/components/workspace-operation-observer"
import { SidebarContext } from "@/hooks/use-sidebar"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import type { EmbeddedStart } from "@/lib/embedded"
import { onOpenSettings, settingsAgent } from "@/lib/settings-open"
import { showTheme } from "@/lib/theme"
import { receive, send } from "./bridge"
import { EmbeddedHeader, runAction } from "./header"
import { takeNavigation } from "./navigation"
import { closeTopOverlay, trackOverlays } from "./overlays"

let started = false

/** Connect the page to the app. Call it before anything renders. */
export function startEmbedded(router: AnyRouter): void {
  if (started) return
  started = true
  const { theme } =
    (window as Window & { __worktableApp?: Partial<EmbeddedStart> })
      .__worktableApp ?? {}
  if (theme === "light" || theme === "dark") showTheme(theme)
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

// No sidebar here; pages only read whether one is open beside them.
const NO_SIDEBAR = { open: false, setOpen: () => {}, toggle: () => {} }

/** The open page and its dialogs, with nothing of the web app around it. */
export function EmbeddedShell() {
  const { theme } = useTheme()
  const mainRef = useScrollFade<HTMLElement>(8, { top: false })
  return (
    <PageMetaProvider>
      <SidebarContext.Provider value={NO_SIDEBAR}>
        <WelcomeHost onlyAgain>
          <WorkspaceOperationObserver />
          <BrowserAnalyticsChoice />
          <ScreenViews settingsOpen={false} />
          <EmbeddedHeader />
          <div
            data-worktable-app-shell
            data-perf="app-shell"
            data-worktable-sidebar-open="false"
            className="relative flex h-dvh flex-col overflow-hidden bg-background text-foreground antialiased"
          >
            <BillingRoot />
            <main
              ref={mainRef}
              className="scroll-fade min-h-0 min-w-0 flex-1 overflow-y-auto"
              style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
            >
              <Outlet />
            </main>
          </div>
          <Toaster theme={theme} />
        </WelcomeHost>
        <MoveHost />
      </SidebarContext.Provider>
    </PageMetaProvider>
  )
}
