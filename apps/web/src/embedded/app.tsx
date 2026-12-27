// The web app inside the mobile app: one page at a time.

import { Outlet } from "@tanstack/react-router"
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
import { EmbeddedHeader } from "./header"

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
