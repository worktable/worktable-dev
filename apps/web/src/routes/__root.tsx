import { RUNTIME_BASE_PATH, runtimePath } from "@/lib/runtime-path"
/// <reference types="vite/client" />
import {
  DocumentLifetimeChip,
  DocumentOrganizeMenuItems,
} from "@/components/document-organize"
import { DEPLOYMENT_QUERY_KEY } from "@/hooks/use-deployment-info"
import type { DeploymentInfo } from "@/lib/system-api"
import { WorkspaceOperationObserver } from "@/components/workspace-operation-observer"
import { BrowserAnalyticsChoice } from "@/components/browser-analytics-choice"
import { ScreenViews } from "@/components/screen-views"
import { WorkspaceStorageGate } from "@/components/workspace-storage-gate"
import appStylesheet from "@/styles/app.css?url"
import {
  DocumentOpening,
  DocumentOpeningData,
  documentOpeningLayoutScript,
  documentOpeningPreloadScript,
} from "@/components/document-opening"

import {
  Fragment,
  Suspense,
  lazy,
  memo,
  startTransition,
  useState,
  useCallback,
  useEffect,
  useMemo,
  type ComponentType,
} from "react"
import type { CSSProperties, ReactNode } from "react"
import {
  createRootRouteWithContext,
  Link,
  Outlet,
  useRouterState,
  useRouter,
  HeadContent,
  Scripts,
} from "@tanstack/react-router"
import type { QueryClient } from "@tanstack/react-query"
import { QueryClientProvider, useQueryClient } from "@tanstack/react-query"
import {
  PanelLeft,
  PanelRight,
  MessageSquareText,
  MoreVertical,
  Pencil,
  Loader2,
  Search,
} from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { THEME_SHELL_COLORS } from "@worktable/ui/theme"
import {
  PRODUCT_FONT_PATH,
  PRODUCT_FONT_STYLE_ID,
  productFontFaceCss,
} from "@worktable/ui/lib/fonts"
import { ResizeHandle } from "@worktable/ui/components/resize-handle"
import { useResizable } from "@worktable/ui/hooks/use-resizable"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@worktable/ui/components/dropdown-menu"
import { Toaster } from "@worktable/ui/components/sonner"
// Only header actions that explain themselves load the tooltip.
const HeaderActionTooltip = lazy(
  () => import("@/components/header-action-tooltip")
)
const SettingsDialog = lazy(() =>
  import("@/components/settings/settings-dialog").then((module) => ({
    default: module.SettingsDialog,
  }))
)
import type { SettingsSectionId } from "@/components/settings/sections"
import { onOpenSettings } from "@/lib/settings-open"
import { isSearchShortcut, openSearch } from "@/lib/search-open"
import { onOpenWelcome } from "@/lib/help/welcome-open"
import { UpdateNudge } from "@/components/update-nudge"
import { BillingRoot } from "@/components/billing/billing-root"
import { UpdateIndicatorDot } from "@/components/update-indicator"
import { ShareDocumentAction } from "@/components/share-document-action"
import { WorktableAppIcon } from "@/components/worktable-app-icon"
import { useIsMobile } from "@/hooks/use-mobile"
import { useMobileVisualViewport } from "@/hooks/use-mobile-visual-viewport"
import { SidebarContext, useSidebar } from "@/hooks/use-sidebar"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { useWorkspace } from "@/lib/queries"
import { bootFactsJson } from "@/lib/boot-facts"
import { BOOT_FACTS_ID } from "@worktable/ui/lib/page-json"
import { themeBootstrapScript } from "@/lib/theme"
import { ThemeProvider, useTheme } from "@/components/theme-provider"
import {
  usePageLifecyclePersistence,
  DiscardRecoveryOverlay,
  useRestoreDiscardedPage,
} from "@/hooks/use-page-lifecycle"
import {
  PageContextualActionContext,
  PageMetaContext,
  SetPageContextualActionContext,
  SetPageMetaContext,
  narrowHeaderAction,
  resolvePageContextualAction,
  usePageContextualAction,
  usePageMeta,
  type OwnedPageContextualAction,
  type PageMeta,
  type SetPageContextualAction,
} from "@/hooks/use-page-meta"
import { Breadcrumb } from "@/components/breadcrumb"
import { useBreadcrumbs } from "@/hooks/use-breadcrumbs"
import { PageMenu } from "@/components/page-menu"
import { TraceProfiler } from "@/components/trace-profiler"
import { onBrowserLogout } from "@/lib/auth-events"
import { rendererPreloads } from "@/lib/document-renderers"
import { preloadWhenIdle, whenQuiet } from "@/lib/idle-preload"
import { useUpdateWaiting } from "@/hooks/use-update-availability"
import { WelcomeHost } from "@/components/help/welcome-host"
import { MoveHost } from "@/components/docs/move-host"
import { RecentColumn } from "@/components/recent-column"
// Only Worktable Desktop offers to move agents and answers its own update
// requests, so browsers never load them. Desktop injects its bridge before
// any page script runs.
const inDesktop = typeof window !== "undefined" && "__TAURI__" in window
const DesktopHosts = lazy(() =>
  import("@/components/desktop-hosts").then((module) => ({
    default: module.DesktopHosts,
  }))
)
const Onboarding = lazy(() =>
  import("@/components/onboarding/onboarding").then((module) => ({
    default: module.Onboarding,
  }))
)

interface RouterContext {
  queryClient: QueryClient
}

export const Route = createRootRouteWithContext<RouterContext>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content: "width=device-width, initial-scale=1.0, viewport-fit=cover",
      },
      { title: "Worktable" },
      {
        name: "description",
        content:
          "AI agent workspace | Dashboards, docs, and data your agents can control",
      },
      {
        name: "theme-color",
        content: THEME_SHELL_COLORS.dark,
      },
      {
        name: "apple-mobile-web-app-capable",
        content: "yes",
      },
      {
        name: "apple-mobile-web-app-status-bar-style",
        content: "black-translucent",
      },
    ],
    links: [
      { rel: "stylesheet", href: runtimePath(appStylesheet) },
      { rel: "icon", href: runtimePath("/favicon.ico"), sizes: "48x48" },
      {
        rel: "icon",
        href: runtimePath("/favicon.svg"),
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        rel: "apple-touch-icon",
        href: runtimePath("/apple-touch-icon-180x180.png"),
      },
      {
        rel: "manifest",
        href: runtimePath("/manifest.webmanifest"),
        crossOrigin: "use-credentials",
      },
    ],
  }),
  ssr: false, // Pure SPA — all rendering happens on the client
  shellComponent: RootShell,
  component: RootLayoutWithProviders,
  pendingComponent: InitialLoader,
  // Do not retain the startup logo after hydration/data are already ready.
  pendingMinMs: 0,
})

// ── HTML Shell (always SSRed / prerendered) ──────────────────

function InitialLoader() {
  return (
    <div className="initial-loader">
      <WorktableAppIcon className="initial-loader-icon" />
    </div>
  )
}

// The server versions this face, or empties it when no font is installed.
// Hydrate the face it served, as DocumentOpeningData does for its snapshot.
const productFontCss =
  (typeof document === "undefined"
    ? undefined
    : document.getElementById(PRODUCT_FONT_STYLE_ID)?.textContent) ??
  productFontFaceCss(runtimePath(PRODUCT_FONT_PATH))

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script
          id={BOOT_FACTS_ID}
          type="application/json"
          dangerouslySetInnerHTML={{ __html: bootFactsJson }}
        />
        <DocumentOpeningData />
        <HeadContent />
        <script dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
        <style
          id={PRODUCT_FONT_STYLE_ID}
          dangerouslySetInnerHTML={{ __html: productFontCss }}
        />
        <script
          dangerouslySetInnerHTML={{ __html: documentOpeningLayoutScript }}
        />
        <script
          dangerouslySetInnerHTML={{ __html: documentOpeningPreloadScript }}
        />
        <style
          dangerouslySetInnerHTML={{
            __html: `
              html { background-color: ${THEME_SHELL_COLORS.dark}; color-scheme: dark; }
              html.light { background-color: ${THEME_SHELL_COLORS.light}; color-scheme: light; }
              body { margin: 0; overflow: hidden; }
              body.loaded { overflow: auto; }
              #worktable-opening-preview:not(:empty) { position: fixed; inset: calc(3rem + env(safe-area-inset-top, 0px)) 0 0; z-index: 10000; background: var(--background); }
              @media (min-width: 768px) { #worktable-opening-preview:not(:empty) { left: var(--worktable-opening-sidebar, 320px); } }
              .initial-loader {
                display: flex;
                align-items: center;
                justify-content: center;
                height: 100dvh;
                flex-direction: column;
                gap: 16px;
              }
              .initial-loader-icon {
                width: 40px;
                height: 40px;
                animation: worktable-startup 1.5s ease-in-out infinite;
              }
              @keyframes worktable-startup {
                0%, 100% { opacity: 0.6; }
                50% { opacity: 1; }
              }
              @media (prefers-reduced-motion: reduce) { .initial-loader-icon { animation: none; } }
              @keyframes loading-bar {
                0% { transform: translateX(-100%); }
                100% { transform: translateX(200%); }
              }
            `,
          }}
        />
      </head>
      <body>
        <DocumentOpening />
        {children}
        <Scripts />
      </body>
    </html>
  )
}

// ── Route Loading Bar ────────────────────────────────────────

function RouteLoadingBar() {
  const isLoading = useRouterState({ select: (s) => s.isLoading })
  if (!isLoading) return null
  return (
    <div className="fixed top-0 right-0 left-0 z-[9999] h-[2px] overflow-hidden">
      <div className="h-full w-1/2 animate-[loading-bar_1s_ease-in-out_infinite] bg-primary" />
    </div>
  )
}

// ── Sidebar ──────────────────────────────────────────────────

/** Whether the open screen is still loading what it shows. */
function screenBusy(router: ReturnType<typeof useRouter>): boolean {
  const { queryClient } = router.options.context
  return (
    router.state.status === "pending" ||
    // The renderer can still be opening after its requests finish.
    document.querySelector("[data-document-loading]") !== null ||
    queryClient.isFetching() > 0 ||
    queryClient.isMutating() > 0
  )
}

/**
 * The longest the sidebar waits for the screen. React held it this long
 * after the page first showed while it sat behind Suspense.
 */
const SIDEBAR_WAIT_MS = 300

/**
 * The sidebar, whose code loads apart from the page's so that no screen
 * waits for it. Mounting it keeps the main thread for a while, so it follows
 * what the screen is loading instead of landing on it: behind Suspense it
 * appeared a fixed 300 ms after the page, just as a slower screen's content
 * arrived, and that content then waited for the sidebar. It mounts as a
 * transition, which the screen's own updates interrupt.
 */
function AppSidebarWhenQuiet() {
  const router = useRouter()
  const [Sidebar, setSidebar] = useState<ComponentType | null>(null)
  useEffect(() => {
    let current = true
    const sidebar = import("@/components/app-sidebar").then(
      (module): ComponentType => memo(module.AppSidebar),
      // Code that can't load fails the page, as a lazy component's does.
      (error: unknown): ComponentType =>
        () => {
          throw error
        }
    )
    void whenQuiet(() => screenBusy(router), SIDEBAR_WAIT_MS)
      .then(() => sidebar)
      .then((component) => {
        if (current) startTransition(() => setSidebar(() => component))
      })
    return () => {
      current = false
    }
  }, [router])
  if (!Sidebar) return null
  return (
    // For what the sidebar itself loads late.
    <Suspense fallback={null}>
      <TraceProfiler id="sidebar">
        <Sidebar />
      </TraceProfiler>
    </Suspense>
  )
}

// ── Mobile Sidebar Overlay ───────────────────────────────────

function MobileSidebarOverlay({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  // Lock body scroll when open
  useEffect(() => {
    if (open) {
      document.body.style.overflow = "hidden"
    } else {
      document.body.style.overflow = ""
    }
    return () => {
      document.body.style.overflow = ""
    }
  }, [open])

  return (
    <>
      {/* Backdrop */}
      <div
        data-slot="mobile-navigation-backdrop"
        className={`navigation-backdrop fixed inset-0 z-40 transition-opacity duration-200 ${
          open ? "opacity-100" : "pointer-events-none opacity-0"
        }`}
        onClick={onClose}
      />
      {/* Drawer (slides from right) — stable shell surface */}
      <div
        data-slot="mobile-navigation-drawer"
        className={`navigation-drawer fixed inset-y-0 right-0 z-50 w-[min(21rem,calc(100vw-2.5rem))] transform overflow-hidden transition-transform duration-200 ease-out ${
          open ? "translate-x-0" : "translate-x-full"
        }`}
      >
        <AppSidebarWhenQuiet />
      </div>
    </>
  )
}

function MobileSidebarToggle({ onClick }: { onClick: () => void }) {
  const updateAvailable = useUpdateWaiting()
  const label = updateAvailable
    ? "Toggle sidebar, update available"
    : "Toggle sidebar"

  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onClick}
      aria-label={label}
      title={label}
      data-perf="sidebar-toggle"
      className="relative size-8 shrink-0 text-muted-foreground hover:text-foreground"
    >
      <PanelRight className="size-4" />
      {updateAvailable ? (
        <UpdateIndicatorDot className="absolute top-1.5 right-1.5" />
      ) : null}
    </Button>
  )
}

/**
 * Opens search from the header, where the sidebar's own field is out of
 * sight: on a phone, and beside a closed sidebar.
 */
function SearchButton() {
  // The shortcut belongs to the shell, so it works before the sidebar and
  // its search have loaded, and never on the bare login page.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSearchShortcut(event)) return
      event.preventDefault()
      openSearch()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])
  const { open } = useSidebar()
  const isMobile = useIsMobile()
  if (open && !isMobile) return null
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={openSearch}
      aria-label="Search"
      data-perf="header-search"
      className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
    >
      <Search className="size-4" />
    </Button>
  )
}

// ── Root Layout with Providers ───────────────────────────────

function RootLayoutWithProviders() {
  const router = useRouter()
  const queryClient = router.options.context.queryClient
  const [hydrated, setHydrated] = useState(false)

  useEffect(() => {
    setHydrated(true)
  }, [])

  // The static SPA shell is built at `/`, while the first browser URL may be
  // any route. Keep the hydration tree independent of route, viewport, theme,
  // and persisted sidebar state; mount the route-aware app immediately after.
  if (!hydrated) return <InitialLoader />

  return (
    <QueryClientProvider client={queryClient}>
      <WorkspaceTitle />
      <ThemeProvider>
        <WorkspaceStorageGate>
          <RootLayout />
        </WorkspaceStorageGate>
      </ThemeProvider>
    </QueryClientProvider>
  )
}

// ── Root Layout ──────────────────────────────────────────────

/**
 * Holds the open page's header meta and any active contextual action. A change
 * re-renders only the header parts that read it, not the shell or the page
 * that set it.
 */
function PageMetaProvider({ children }: { children: ReactNode }) {
  const [pageMeta, setPageMeta] = useState<PageMeta | null>(null)
  const [contextual, setContextual] =
    useState<OwnedPageContextualAction | null>(null)

  const setContextualAction = useCallback<SetPageContextualAction>(
    (owner, action) => {
      setContextual((current) =>
        resolvePageContextualAction(current, owner, action)
      )
    },
    []
  )

  return (
    <SetPageMetaContext.Provider value={setPageMeta}>
      <PageMetaContext.Provider value={pageMeta}>
        <SetPageContextualActionContext.Provider value={setContextualAction}>
          <PageContextualActionContext.Provider
            value={contextual?.action ?? null}
          >
            {children}
          </PageContextualActionContext.Provider>
        </SetPageContextualActionContext.Provider>
      </PageMetaContext.Provider>
    </SetPageMetaContext.Provider>
  )
}

/**
 * The tab title: the open page's name, or "Worktable" where no page is open,
 * prefixed for non-daily workspaces (cheapest unmistakable signal). The root
 * sets it on every screen, including onboarding and loading; the shell sets
 * it again with the page's name, after the root. Re-applied after each
 * navigation, where TanStack's HeadContent resets the document title to the
 * static root "Worktable".
 */
function WorkspaceTitle({ page }: { page?: string }) {
  const mode = useWorkspace().data?.mode
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  useEffect(() => {
    const prefix =
      mode === "sandbox"
        ? "Sandbox · "
        : mode === "staging"
          ? "Staging · "
          : mode === "fixture"
            ? "Fixture · "
            : ""
    document.title = `${prefix}${page || "Worktable"}`
  }, [mode, page, pathname])
  return null
}

/** Names the tab after the page, as the breadcrumb's last crumb names it. */
function PageTitle() {
  return <WorkspaceTitle page={useBreadcrumbs().at(-1)?.label} />
}

function RootLayout() {
  // The shell reads queries without subscribing: a re-render here re-renders
  // the whole sidebar in one blocking task.
  const queryClient = useQueryClient()
  const workspaceQuery = useWorkspace()
  const isLoginPage = useRouterState({
    select: (s) => s.location.pathname === "/login",
  })
  const isMobile = useIsMobile()
  const [sidebarOpen, setSidebarOpen] = useState(!isMobile)
  const [workspaceChanged, setWorkspaceChanged] = useState(false)
  useEffect(() => {
    const reset = () => setWorkspaceChanged(true)
    window.addEventListener("worktable:workspace-changed", reset)
    return () =>
      window.removeEventListener("worktable:workspace-changed", reset)
  }, [])
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Kept mounted after the first open so closing can animate.
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>()
  const router = useRouter()
  const { theme } = useTheme()

  // Phase 4: Page lifecycle persistence
  usePageLifecyclePersistence(router)
  const discarded = useRestoreDiscardedPage()
  useMobileVisualViewport(isMobile)

  // Settings actions can arrive before the deferred sidebar mounts. The shell
  // owns their state; the dialog loads on first open and each tab's contents
  // on its first visit.
  useEffect(
    () =>
      onOpenSettings((requested) => {
        setSettingsSection(requested)
        setSettingsLoaded(true)
        setSettingsOpen(true)
      }),
    []
  )
  // Settings > Help's Show Again: the welcome takes the screen, and
  // Settings closes so it can't sit over the welcome on a phone.
  useEffect(() => onOpenWelcome(() => setSettingsOpen(false)), [])

  // Mark body as loaded
  useEffect(() => {
    document.body.classList.add("loaded")
  }, [])

  // Only Desktop needs its link handling, so only Desktop loads it.
  useEffect(() => {
    if (!("__TAURI__" in globalThis)) return
    let stop: (() => void) | undefined
    let unmounted = false
    void import("@/lib/desktop-external-links").then(
      ({ openExternalLinksThroughDesktop }) => {
        if (!unmounted) stop = openExternalLinksThroughDesktop(window)
      }
    )
    return () => {
      unmounted = true
      stop?.()
    }
  }, [])

  useEffect(
    () =>
      onBrowserLogout(() => {
        const deployment =
          queryClient.getQueryData<DeploymentInfo>(DEPLOYMENT_QUERY_KEY)
        // A Worktable mounted under /t/<id> is on Cloud even before the
        // deployment is read. Navigation unloads this tab and closes its /ws
        // and /yjs connections.
        window.location.replace(
          deployment?.mode === "cloud" || RUNTIME_BASE_PATH
            ? "/signed-out"
            : runtimePath("/login")
        )
      }),
    [queryClient]
  )

  const workspace = workspaceQuery.data

  // Close sidebar on mobile when route changes
  useEffect(() => {
    if (!isMobile) return

    const unsubscribe = router.subscribe("onBeforeNavigate", () => {
      setSidebarOpen(false)
    })

    return unsubscribe
  }, [isMobile, router])

  // When switching between mobile/desktop, adjust sidebar default
  useEffect(() => {
    setSidebarOpen(!isMobile)
  }, [isMobile])

  const toggle = useCallback(() => {
    setSidebarOpen((prev) => !prev)
  }, [])

  // Desktop sidebar drag-resize; width persists across sessions.
  const sidebarResize = useResizable({
    edge: "right",
    defaultSize: 320,
    minSize: 220,
    maxSize: 480,
    storageKey: "worktable-sidebar-width",
  })

  // Published as a CSS variable on the root layout div for fixed-position UI
  // (e.g. the doc sync pill) that must clear the sidebar but renders too deep
  // in the tree to receive it as a prop. Declarative on purpose: an effect
  // mutating <html> style raced the prerendered shell's hydration and made
  // React discard client state on recovery.
  const effectiveSidebarWidth =
    !isMobile && sidebarOpen ? sidebarResize.size : 0

  // Print always renders on white (see print.css); strip the dark class for
  // the duration of the print job. BlockNote themes off its container's
  // data-color-scheme attribute (not html.dark), so flip that too or rich
  // docs print dark text colors on the white page. Listening on the window
  // covers Cmd+P and the browser menu, not just the in-app Print action.
  useEffect(() => {
    // Some browsers fire beforeprint more than once per print job; capture
    // the pre-print state only on the first and hold it until afterprint,
    // or a repeat would read the already-stripped state and never restore.
    let printState: {
      wasDark: boolean
      darkContainers: Element[]
    } | null = null
    const beforePrint = () => {
      if (printState) return
      printState = {
        wasDark: document.documentElement.classList.contains("dark"),
        darkContainers: [
          ...document.querySelectorAll(
            '.bn-container[data-color-scheme="dark"]'
          ),
        ],
      }
      if (printState.wasDark) document.documentElement.classList.remove("dark")
      for (const el of printState.darkContainers)
        el.setAttribute("data-color-scheme", "light")
    }
    const afterPrint = () => {
      if (!printState) return
      if (printState.wasDark) document.documentElement.classList.add("dark")
      for (const el of printState.darkContainers)
        el.setAttribute("data-color-scheme", "dark")
      printState = null
    }
    window.addEventListener("beforeprint", beforePrint)
    window.addEventListener("afterprint", afterPrint)
    return () => {
      window.removeEventListener("beforeprint", beforePrint)
      window.removeEventListener("afterprint", afterPrint)
    }
  }, [])

  const mainScrollRef = useScrollFade<HTMLElement>(8, { top: false })

  // Document metadata updates the header repeatedly during opening. It should
  // not rebuild the whole navigation tree or invalidate its sidebar context.
  const sidebarCtx = useMemo(
    () => ({ open: sidebarOpen, setOpen: setSidebarOpen, toggle }),
    [sidebarOpen, toggle]
  )

  // The login page renders bare, outside the sidebar/header chrome. Keep all
  // hooks above this branch so hook order stays stable across renders.
  if (isLoginPage) {
    return <Outlet />
  }

  if (workspaceQuery.isPending || workspaceChanged) return <InitialLoader />

  // Setup is the owner's; people who join skip it.
  if (
    workspace?.onboarding?.status === "pending" &&
    (workspace.person?.role ?? "owner") === "owner"
  ) {
    return (
      <>
        <Suspense fallback={<InitialLoader />}>
          <Onboarding workspace={workspace} />
        </Suspense>
        <Toaster theme={theme} />
      </>
    )
  }

  return (
    <PageMetaProvider>
      <SidebarContext.Provider value={sidebarCtx}>
        <WorkspaceOperationObserver />
        <BrowserAnalyticsChoice />
        <ScreenViews settingsOpen={settingsOpen} />
        <div
          data-worktable-app-shell
          data-perf="app-shell"
          data-worktable-sidebar-open={sidebarOpen ? "true" : "false"}
          className="relative flex h-dvh overflow-hidden bg-background text-foreground antialiased"
          style={
            {
              "--app-sidebar-width": `${effectiveSidebarWidth}px`,
            } as CSSProperties
          }
        >
          <RouteLoadingBar />

          {/* Desktop sidebar — glass pane level 1 */}
          {!isMobile && (
            <aside
              className={`desktop-sidebar-surface relative shrink-0 overflow-hidden border-r border-sidebar-border print:hidden ${
                sidebarResize.isResizing
                  ? ""
                  : "transition-[width] duration-300 ease-in-out"
              }`}
              style={{ width: sidebarOpen ? sidebarResize.size : 0 }}
            >
              <div
                className="glass h-full"
                style={{ width: sidebarResize.size }}
              >
                <AppSidebarWhenQuiet />
              </div>
            </aside>
          )}

          {/* Sidebar resize handle — a sibling of the aside (which clips its
            overflow for the collapse animation) so the grab strip can
            straddle the border instead of sitting on top of the sidebar's
            overlay scrollbar. */}
          {!isMobile && sidebarOpen && (
            <ResizeHandle
              {...sidebarResize.handleProps}
              aria-label="Resize sidebar"
              className="z-40 -translate-x-1/2"
              style={{ left: sidebarResize.size }}
            />
          )}

          {/* Mobile sidebar */}
          {isMobile && (
            <MobileSidebarOverlay
              open={sidebarOpen}
              onClose={() => setSidebarOpen(false)}
            />
          )}

          {/* Main column */}
          <div className="flex min-w-0 flex-1 flex-col">
            {/* Header */}
            <TraceProfiler id="header">
              <header
                data-tauri-drag-region="deep"
                data-worktable-app-header
                className="glass sticky top-0 z-30 flex shrink-0 items-center gap-3 border-b border-border/60 px-3 transition-[padding-left] duration-300 ease-in-out select-none sm:pr-4 print:hidden"
                style={{
                  background: "oklch(from var(--background) l c h / 0.75)",
                  paddingTop: "env(safe-area-inset-top, 0px)",
                  minHeight: "calc(3rem + env(safe-area-inset-top, 0px))",
                }}
              >
                {/* Desktop sidebar toggle, and search while the sidebar is
                    closed. Grouped closer than the header's gap, so the space
                    between the two icons matches the space before the text. */}
                {!isMobile && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={toggle}
                      aria-label="Toggle sidebar"
                      className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
                    >
                      <PanelLeft className="size-4" />
                    </Button>
                    <SearchButton />
                  </div>
                )}

                {/* Logo icon (mobile only) */}
                {isMobile && (
                  <Link
                    to="/"
                    aria-label="Worktable home"
                    className="flex items-center"
                  >
                    <WorktableAppIcon className="size-7" />
                  </Link>
                )}

                {/* Breadcrumb */}
                <div className="min-w-0 flex-1">
                  {isMobile ? <PageMenu /> : <Breadcrumb />}
                </div>
                <PageTitle />

                <PageHeaderActions isMobile={isMobile} />

                {isMobile && <SearchButton />}
                {/* Mobile hamburger on the right */}
                {isMobile && <MobileSidebarToggle onClick={toggle} />}
              </header>
            </TraceProfiler>

            <BillingRoot />
            {/* Main content */}
            <div className="flex min-h-0 flex-1">
              <RecentColumn />
              <main
                ref={mainScrollRef}
                className="scroll-fade min-w-0 flex-1 overflow-y-auto"
                style={{ paddingBottom: "env(safe-area-inset-bottom, 0px)" }}
              >
                <TraceProfiler id="outlet">
                  <Outlet />
                </TraceProfiler>
              </main>
            </div>
          </div>
        </div>
        {settingsLoaded ? (
          <Suspense fallback={null}>
            <SettingsDialog
              open={settingsOpen}
              onOpenChange={setSettingsOpen}
              initialSection={settingsSection}
            />
          </Suspense>
        ) : null}
        <Toaster theme={theme} />
        <WelcomeHost />
        <MoveHost />
        {/* After the login guard above, so an unauthenticated page never polls. */}
        <UpdateNudge />
        {inDesktop ? (
          <Suspense fallback={null}>
            <DesktopHosts />
          </Suspense>
        ) : null}
        {workspace ? <PreloadScreensWhenIdle /> : null}
        {/* Last, so a socket the page opens on mount counts as reconnecting. */}
        <DiscardRecoveryOverlay discarded={discarded} />
      </SidebarContext.Provider>
    </PageMetaProvider>
  )
}

/**
 * Once the workspace is open, load the code of the screens people open next
 * while the tab is idle, so a first visit waits only on its data. Documents
 * come first; a renderer the open screen is already loading is the same
 * download, so nothing else starts until it arrives.
 */
function PreloadScreensWhenIdle() {
  const router = useRouter()
  useEffect(() => {
    const { queryClient } = router.options.context
    const route = (id: keyof typeof router.routesById) => () =>
      router.loadRouteChunk(router.routesById[id])
    return preloadWhenIdle(
      [
        // Every Space's tree, so opening one in the sidebar shows it at once.
        // Its loader is only ever needed here, so it loads with it.
        () =>
          import("@/lib/sidebar-contents").then((module) =>
            module.loadSidebarContents(queryClient)
          ),
        route("/spaces/$spaceId"),
        // Space Home's page is its own chunk. Loaded ahead, a first visit
        // renders it at once instead of suspending, which React holds for
        // 300 ms before it reveals.
        () =>
          import("@/components/spaces/space-overview-loader").then((module) =>
            module.loadSpaceOverview()
          ),
        route("/spaces/$spaceId/documents/$"),
        ...rendererPreloads,
        route("/spaces/$spaceId/threads/$"),
        route("/threads/$"),
        // Settings' dialog and its first section, so a first open waits
        // on nothing it could have had.
        () => import("@/components/settings/settings-dialog"),
      ],
      () => screenBusy(router)
    )
  }, [router])
  return null
}

/** The open page's header actions, from the meta it set. */
const PageHeaderActions = memo(function PageHeaderActions({
  isMobile,
}: {
  isMobile: boolean
}) {
  const pageMeta = usePageMeta()
  const contextualAction = usePageContextualAction()
  const ContextualActionIcon = contextualAction?.icon
  const primaryAction = pageMeta?.primaryAction
  const PrimaryActionIcon = primaryAction?.icon ?? Pencil
  const secondaryAction = pageMeta?.secondaryAction
  const SecondaryActionIcon = secondaryAction?.icon

  return (
    <>
      {/* Narrow screens keep one action; the page menu holds the rest. */}
      {secondaryAction &&
        SecondaryActionIcon &&
        (!isMobile ||
          (!contextualAction &&
            narrowHeaderAction(pageMeta) === "secondary")) &&
        (() => {
          const button = (
            <Button
              variant={secondaryAction.displayLabel ? "outline" : "ghost"}
              size={secondaryAction.displayLabel ? "sm" : "icon"}
              className={
                secondaryAction.displayLabel
                  ? "h-8 shrink-0 gap-1.5 px-2.5 max-sm:size-8 max-sm:px-0"
                  : "size-8 shrink-0 text-muted-foreground hover:text-foreground"
              }
              onClick={secondaryAction.onClick}
              aria-label={secondaryAction.label}
              {...(secondaryAction.description
                ? {}
                : { title: secondaryAction.label })}
              disabled={secondaryAction.disabled || secondaryAction.pending}
            >
              {secondaryAction.pending ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <SecondaryActionIcon className="size-4" />
              )}
              {secondaryAction.displayLabel ? (
                <span className="hidden sm:inline">
                  {secondaryAction.displayLabel}
                </span>
              ) : null}
            </Button>
          )
          return secondaryAction.description ? (
            <Suspense fallback={button}>
              <HeaderActionTooltip
                label={secondaryAction.label}
                description={secondaryAction.description}
              >
                {button}
              </HeaderActionTooltip>
            </Suspense>
          ) : (
            button
          )
        })()}

      {!isMobile && pageMeta?.annotations && (
        <Button
          variant={pageMeta.annotations.open ? "secondary" : "ghost"}
          size="sm"
          onClick={pageMeta.annotations.onToggle}
          aria-label={`${pageMeta.annotations.count} open comments`}
          aria-pressed={pageMeta.annotations.open}
          className="h-8 shrink-0 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
        >
          <MessageSquareText className="size-4" />
          <span className="text-xs tabular-nums">
            {pageMeta.annotations.count}
          </span>
        </Button>
      )}

      {contextualAction ? (
        <Button
          size="sm"
          className="h-8 shrink-0 gap-1.5 px-2.5"
          data-preserve-selection={
            contextualAction.preserveSelection ? "true" : undefined
          }
          onPointerDown={
            contextualAction.preserveSelection
              ? (event) => event.preventDefault()
              : undefined
          }
          onMouseDown={
            contextualAction.preserveSelection
              ? (event) => event.preventDefault()
              : undefined
          }
          onClick={contextualAction.onClick}
          aria-label={contextualAction.label}
          title={contextualAction.label}
          disabled={contextualAction.disabled || contextualAction.pending}
        >
          {contextualAction.pending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : ContextualActionIcon ? (
            <ContextualActionIcon className="size-3.5" />
          ) : null}
          <span>
            {contextualAction.pending
              ? (contextualAction.pendingLabel ?? contextualAction.label)
              : contextualAction.label}
          </span>
        </Button>
      ) : (
        primaryAction && (
          <Button
            size="sm"
            className="h-8 shrink-0 gap-1.5 px-2.5"
            onClick={primaryAction.onClick}
            aria-label={primaryAction.label}
            title={primaryAction.label}
            disabled={primaryAction.disabled || primaryAction.pending}
          >
            <PrimaryActionIcon className="size-3.5" />
            <span className="hidden sm:inline">
              {primaryAction.pending
                ? (primaryAction.pendingLabel ?? primaryAction.label)
                : (primaryAction.displayLabel ?? primaryAction.label)}
            </span>
          </Button>
        )
      )}

      {!isMobile && pageMeta?.document && !pageMeta.document.lifetimeInPage && (
        <DocumentLifetimeChip
          key={`${pageMeta.document.spaceId}:${pageMeta.document.path}`}
          spaceId={pageMeta.document.spaceId}
          path={pageMeta.document.path}
        />
      )}

      {!isMobile && pageMeta?.shareTarget && (
        <ShareDocumentAction
          key={`${pageMeta.shareTarget.kind}:${pageMeta.shareTarget.spaceId}:${pageMeta.shareTarget.artifactKey}`}
          target={pageMeta.shareTarget}
        />
      )}

      {!isMobile &&
      (pageMeta?.overflowActions?.length || pageMeta?.document) ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label="More actions"
            title="More actions"
            className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            render={<button type="button" />}
          >
            <MoreVertical className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" sideOffset={4} className="min-w-44">
            {(pageMeta.overflowActions ?? []).map((action) => {
              const ActionIcon = action.icon
              return (
                <Fragment key={action.id}>
                  {action.separatorBefore ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem
                    disabled={action.disabled}
                    variant={
                      action.tone === "destructive" ? "destructive" : undefined
                    }
                    onClick={action.onSelect}
                  >
                    <ActionIcon className="mr-2 size-4" />
                    {action.label}
                  </DropdownMenuItem>
                </Fragment>
              )
            })}
            {pageMeta.document && (
              <DocumentOrganizeMenuItems
                spaceId={pageMeta.document.spaceId}
                path={pageMeta.document.path}
                separatorBefore={Boolean(pageMeta.overflowActions?.length)}
              />
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  )
})
