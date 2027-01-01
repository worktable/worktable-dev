// Worktable's pages inside a chat app. The loader the app opened
// (packages/mcp-router/src/panel-page.ts) starts this with one page to show;
// requests, live connections, images and links then go through the agent's
// connection instead of an address, and the pages themselves are the web
// app's own.

import "@/styles/app.css"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  createMemoryHistory,
  lazyRouteComponent,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  RouterProvider,
  type AnyRoute,
  type AnyRouter,
} from "@tanstack/react-router"
import { guestSpace } from "@/lib/guest-space"
import { guestHome, guestFolder } from "./guest-pages"
import { threadViewSearch, threadMessageSearch } from "@/lib/thread-list-view"
import { useEffect } from "react"
import { createRoot } from "react-dom/client"
import { PageMetaProvider } from "@/components/page-meta-provider"
import { ThemeProvider } from "@/components/theme-provider"
import { startWorkspaceQueries } from "@/lib/boot-facts"
import { saveOpenDrawing } from "@/lib/drawing-drafts"
import { documentQueryKeys } from "@/lib/documents-queries"
import { queryKeys } from "@/lib/queries"
import { registerTeamQueryClient } from "@/lib/team-access"
import { subscribeToSpaceEvents, useSpaceSubscription } from "@/lib/ws"
import { Route as Documents } from "@/routes/spaces/$spaceId/documents/$"
import { Route as Docs } from "@/routes/spaces/$spaceId/docs/$"
import { Route as RecordPage } from "@/routes/spaces/$spaceId/records/$collectionId/$recordId"
import { Route as Records } from "@/routes/spaces/$spaceId/records/$"
import { Route as Widgets } from "@/routes/spaces/$spaceId/widgets/$"
import { installElements } from "./elements"
import { installFonts } from "./fonts"
import { followInsets, loader, type PanelStart } from "./host"
import "./panel.css"
import { installLinks, isPanelPage } from "./links"
import { RecentPages } from "./recent"
import { changesSaved, installRequests, openedAhead } from "./requests"
import { PageFailed, PanelEnded, PanelShell } from "./shell"
import { installSockets, typingSent } from "./sockets"

const THEME_KEY = "worktable-panel-theme"

installRequests()
installSockets()
installElements()
installFonts()
followInsets()

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
})
registerTeamQueryClient(queryClient)
startWorkspaceQueries(queryClient)

const root = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: PanelShell,
  notFoundComponent: () => <Navigate to="/" replace />,
})
const recent = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: guestSpace
    ? () => (
        <Navigate
          to="/spaces/$spaceId"
          params={{ spaceId: guestSpace!.space.id }}
          replace
        />
      )
    : RecentPages,
})
const space = createRoute({
  getParentRoute: () => root,
  path: "/spaces/$spaceId",
  component: function SpacePages() {
    const { spaceId } = space.useParams()
    useSpaceSubscription(spaceId, { reconcileRoute: () => router.invalidate() })
    useEffect(() => followFromHere(spaceId), [spaceId])
    return <Outlet />
  },
})
/**
 * What came ahead of the page is from before the panel heard of changes. Once
 * it does, one check finds any that fell between.
 */
function followFromHere(spaceId: string): (() => void) | undefined {
  if (!openedAhead()) return
  let checked = false
  return subscribeToSpaceEvents(
    spaceId,
    () => undefined,
    (status) => {
      if (checked || status !== "connected") return
      checked = true
      // The page the panel opened on, a document or a collection's table.
      const { _splat: path = "" }: { _splat?: string } =
        router.state.matches.at(-1)?.params ?? {}
      for (const queryKey of [
        documentQueryKeys.page(spaceId, path),
        [...queryKeys.records(spaceId, path), "health"],
      ])
        void queryClient.invalidateQueries({ queryKey, exact: true })
    },
    queryClient
  )
}
/** In chat apps the recent list stands in for Space Home. */
const spaceHome = createRoute({
  getParentRoute: () => space,
  path: "/",
  component: guestSpace
    ? lazyRouteComponent(guestHome)
    : () => <Navigate to="/" replace />,
})
const folders = createRoute({
  getParentRoute: () => space,
  path: "/folders/$",
  component: lazyRouteComponent(guestFolder),
})
const threads = createRoute({
  getParentRoute: () => space,
  path: "/threads/$",
  validateSearch: (search: Record<string, unknown>) => ({
    ...threadViewSearch(search.view),
    ...threadMessageSearch(search.message),
  }),
  component: lazyRouteComponent(() => import("./guest-threads")),
})
// The app's own route objects, placed in this smaller tree. Each reads its
// parameters through itself, so its page works in either.
const page = (route: unknown, path: string) =>
  (route as { update(options: object): AnyRoute }).update({
    id: path,
    path,
    getParentRoute: () => space,
  })

const { href } = loader.start()
const router: AnyRouter = createRouter({
  routeTree: root.addChildren([
    recent,
    space.addChildren([
      spaceHome,
      ...(guestSpace ? [folders, threads] : []),
      page(Documents, "/documents/$"),
      page(Docs, "/docs/$"),
      page(Widgets, "/widgets/$"),
      page(RecordPage, "/records/$collectionId/$recordId"),
      page(Records, "/records/$"),
    ]),
  ]),
  context: { queryClient },
  history: createMemoryHistory({
    initialEntries: [isPanelPage(href) ? href : "/"],
  }),
  defaultPreload: "intent",
  defaultErrorComponent: PageFailed,
  scrollRestoration: true,
}) as unknown as AnyRouter

// The chat app's theme, before the first paint.
const theme = loader.context().theme === "dark" ? "dark" : "light"
try {
  localStorage.setItem(THEME_KEY, theme)
} catch {
  /* Without storage the default below stands. */
}
document.body.classList.add("loaded")

const view = createRoot(document.getElementById("root")!)
const ended = () => view.render(<PanelEnded />)
if (guestSpace)
  window.addEventListener(
    "worktable:ended",
    () => view.render(<PanelEnded guest />),
    { once: true }
  )
installLinks(router, ended)
loader.on("worktable/updated", ended)

// The app gives the panel a moment before it closes it.
loader.on("ui/resource-teardown", async () => {
  await Promise.all([typingSent(), saveOpenDrawing().catch(() => {})])
  await changesSaved()
})
// A frame can't ask, and some apps would answer no for the person. Only an
// unsaved drawing asks: it is saved instead, or kept for its next opening.
window.confirm = () => {
  void saveOpenDrawing().catch(() => {})
  return true
}
// Some apps show the next page in the panel that is already open. The person
// may have gone elsewhere since, so what counts is the page they are on.
loader.on("ui/notifications/tool-result", (result) => {
  const next = (
    result as { _meta?: { "worktable/panel"?: PanelStart } } | undefined
  )?._meta?.["worktable/panel"]
  const start = loader.start()
  if (!next || next.href === router.state.location.href) return
  if (next.worktable !== start.worktable) return
  if (!isPanelPage(next.href)) return
  if (guestSpace) {
    // Cloud already moved the browser's history.
    router.history.replace(next.href)
  } else router.history.push(next.href)
})

view.render(
  <QueryClientProvider client={queryClient}>
    <ThemeProvider storageKey={THEME_KEY} defaultTheme={theme}>
      <PageMetaProvider>
        <RouterProvider router={router} />
      </PageMetaProvider>
    </ThemeProvider>
  </QueryClientProvider>
)
