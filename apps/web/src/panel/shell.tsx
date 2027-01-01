import { guestSpace } from "@/lib/guest-space"
import { guestHome, guestFolder } from "./guest-pages"
import { useQuery } from "@tanstack/react-query"
import {
  Link,
  Outlet,
  useCanGoBack,
  useParams,
  useRouter,
  useLocation,
} from "@tanstack/react-router"
import {
  ArrowLeft,
  ExternalLink,
  Maximize2,
  MessageCirclePlus,
  type LucideIcon,
} from "lucide-react"
import {
  lazy,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react"
import { Button } from "@worktable/ui/components/button"
import { Toaster, toast } from "@worktable/ui/components/sonner"
import { PageHeaderActions } from "@/components/page-header-actions"
import { useTheme } from "@/components/theme-provider"
import { WorktableAppIcon } from "@/components/worktable-app-icon"
import { useIsMobile } from "@/hooks/use-mobile"
import { useMobileVisualViewport } from "@/hooks/use-mobile-visual-viewport"
import { usePageMeta } from "@/hooks/use-page-meta"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { documentPageQueryOptions } from "@/lib/documents-queries"
import {
  addToChat,
  canAddToChat,
  hostName,
  loader,
  openOutside,
  worktableUrl,
  type HostContext,
} from "./host"
import { current } from "./links"
import { saveTyping, typingState, watchTyping } from "./sockets"

const GuestHomeHeader = lazy(() =>
  guestHome().then((module) => ({ default: module.GuestHomeHeader }))
)

const FolderActions = lazy(() =>
  guestFolder().then((module) => ({ default: module.FolderActions }))
)

function useHostContext(): HostContext {
  const [context, setContext] = useState(() => ({ ...loader.context() }))
  useEffect(
    () =>
      loader.on("ui/notifications/host-context-changed", () =>
        setContext({ ...loader.context() })
      ),
    []
  )
  return context
}

/** The page's name: its own, or its document's while it says none. */
function usePageTitle(): string | undefined {
  const named = usePageMeta()?.titleOverride
  const { spaceId = "", _splat: path = "" } = useParams({ strict: false }) as {
    spaceId?: string
    _splat?: string
  }
  const { data } = useQuery({
    ...documentPageQueryOptions(spaceId, path),
    // Read by the page itself.
    enabled: false,
  })
  return named ?? (data?.kind === "document" ? data.document.title : undefined)
}

function HeaderButton({
  label,
  icon: Icon,
  onClick,
}: {
  label: string
  icon: LucideIcon
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={onClick}
      // Pressing it keeps the text the person selected.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      aria-label={label}
      title={label}
      className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
    >
      <Icon className="size-4" />
    </Button>
  )
}

/**
 * The comment box, before anyone asks for it. Through a chat app its parts
 * take a second or two, and what the person typed meanwhile would replace
 * the text they had selected.
 */
async function loadCommentBox(): Promise<void> {
  try {
    await import("@/components/annotations/annotation-composer")
    await import("@/components/composer")
    await import("@/components/annotations/annotation-panel-content")
  } catch {
    // Asked for again when it opens.
  }
}

/** For an app that asks about every change, one question for all of them. */
function SaveButton() {
  const state = useSyncExternalStore(watchTyping, typingState)
  if (state === "none") return null
  return (
    <Button
      size="sm"
      className="mx-1 shrink-0"
      disabled={state === "saving"}
      // The person goes on typing after it.
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() =>
        void saveTyping().then((saved) => {
          if (!saved) toast.error("Your changes aren’t saved yet.")
        })
      }
    >
      Save
    </Button>
  )
}

function GuestHeader({ isMobile }: { isMobile: boolean }) {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const title = usePageTitle()
  const { href, pathname, state } = useLocation()
  const backToList = usePageMeta()?.backToList
  const home = "/spaces/" + encodeURIComponent(guestSpace!.space.id)
  const atHome = pathname === home || pathname === home + "/"
  const folder = pathname.startsWith(home + "/folders")
  const pageName = atHome
    ? guestSpace!.space.name
    : (title ?? guestSpace!.space.name)
  useEffect(() => {
    if (pathname !== "/")
      loader.notify("worktable/location", { href, title: pageName })
  }, [href, pathname, pageName])
  return atHome ? (
    // The name stands where the header puts it, so only its icons come later.
    <Suspense
      fallback={
        <h1 className="ml-8 min-w-0 flex-1 truncate px-2 text-base font-semibold">
          {pageName}
        </h1>
      }
    >
      <GuestHomeHeader />
    </Suspense>
  ) : (
    <>
      <Button
        variant="ghost"
        size="icon"
        className="size-11 shrink-0"
        aria-label="Back"
        onClick={() => {
          if (backToList && !state.newThread && /\/threads\/?$/.test(pathname))
            backToList.onClick()
          else if (canGoBack) router.history.back()
          else router.history.replace(home)
        }}
      >
        <ArrowLeft />
      </Button>
      <h1 className="min-w-0 flex-1 truncate text-sm font-medium">
        {pageName}
      </h1>
      {folder ? (
        <Suspense fallback={null}>
          <FolderActions />
        </Suspense>
      ) : (
        <PageHeaderActions isMobile={isMobile} inPanel />
      )}
    </>
  )
}

function ChatHeader({
  isMobile,
  context,
}: {
  isMobile: boolean
  context: HostContext
}) {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const title = usePageTitle()
  const add = async () => {
    const quote = window.getSelection()?.toString().trim().slice(0, 8_000)
    try {
      await addToChat({
        title: title ?? "a page",
        path: current(router),
        ...(quote ? { quote } : {}),
      })
      toast.success(quote ? "Selection added to chat" : "Page added to chat")
    } catch {
      toast.error(`${hostName()} couldn’t add this`)
    }
  }

  return (
    <>
      {canGoBack ? (
        <HeaderButton
          label="Back"
          icon={ArrowLeft}
          onClick={() => router.history.back()}
        />
      ) : (
        <Link
          to="/"
          aria-label="Recent pages"
          className="flex size-8 shrink-0 items-center justify-center"
        >
          <WorktableAppIcon className="size-6" />
        </Link>
      )}
      <h1 className="min-w-0 flex-1 truncate px-1 text-sm font-medium">
        {title}
      </h1>
      <SaveButton />
      <PageHeaderActions isMobile={isMobile} inPanel />
      {canAddToChat() ? (
        <HeaderButton
          label="Add to Chat"
          icon={MessageCirclePlus}
          onClick={() => void add()}
        />
      ) : null}
      <HeaderButton
        label="Open in Worktable"
        icon={ExternalLink}
        onClick={() => openOutside(worktableUrl(current(router)))}
      />
      {context.displayMode === "inline" &&
      context.availableDisplayModes?.includes("fullscreen") ? (
        <HeaderButton
          label="Expand"
          icon={Maximize2}
          onClick={() =>
            void loader
              .request("ui/request-display-mode", { mode: "fullscreen" })
              .catch(() => {})
          }
        />
      ) : null}
    </>
  )
}

/** The app around a page in the panel: one row, then the page. */
export function PanelShell() {
  const isMobile = useIsMobile()
  useMobileVisualViewport(isMobile)
  const context = useHostContext()
  const { theme, setTheme } = useTheme()
  const hostTheme = context.theme === "dark" ? "dark" : "light"
  useEffect(() => {
    if (theme !== hostTheme) setTheme(hostTheme)
  }, [theme, hostTheme, setTheme])
  const mainRef = useScrollFade<HTMLElement>()
  useEffect(() => {
    loader.ready()
    if (guestSpace) return
    const timer = setTimeout(() => void loadCommentBox(), 2_000)
    return () => clearTimeout(timer)
  }, [])

  return (
    <div
      className="flex h-dvh flex-col overflow-hidden bg-background text-foreground antialiased"
      style={{
        ...(guestSpace && isMobile
          ? {
              height: "var(--app-visual-viewport-height, 100dvh)",
              marginTop: "var(--app-visual-viewport-offset-top, 0px)",
            }
          : {}),
        paddingTop: "var(--host-inset-top, 0px)",
        paddingRight: "var(--host-inset-right, 0px)",
        paddingBottom: "var(--host-inset-bottom, 0px)",
        paddingLeft: "var(--host-inset-left, 0px)",
      }}
    >
      <header
        data-worktable-app-header
        className="flex h-12 shrink-0 items-center gap-1 px-2 select-none print:hidden"
      >
        {guestSpace ? (
          <GuestHeader isMobile={isMobile} />
        ) : (
          <ChatHeader isMobile={isMobile} context={context} />
        )}
      </header>
      <main
        ref={mainRef}
        className="scroll-fade min-h-0 min-w-0 flex-1 overflow-y-auto"
      >
        <Outlet />
      </main>
      <Toaster theme={hostTheme} />
    </div>
  )
}

/** A page that couldn't open, under the header that leads to the others. */
export function PageFailed({ reset }: { reset: () => void }) {
  const router = useRouter()
  return (
    <div className="flex flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
      <p>Couldn’t open this page.</p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => void router.invalidate().finally(reset)}
      >
        Try Again
      </Button>
    </div>
  )
}

/** Shown when this Worktable was replaced or updated, or access to it ended. */
export function PanelEnded({ guest = false }: { guest?: boolean }) {
  // It can come before any page did, with the loader still covering this.
  useEffect(() => loader.ready(), [])
  return (
    <p className="flex h-dvh items-center justify-center p-6 text-center text-sm text-muted-foreground">
      {guest
        ? "This Space is no longer shared with you."
        : "This Worktable changed. Open the page again from the conversation."}
    </p>
  )
}
