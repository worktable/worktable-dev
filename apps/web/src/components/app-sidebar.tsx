import { Dialog } from "@base-ui/react/dialog"
import { useInboxCount } from "@/lib/activity"
import { TruncatedText } from "@worktable/ui/components/truncated-text"
import type { SpaceView } from "@/lib/api"
import { browserTeamMemberId } from "@/lib/team-context"
import { DeferredMount } from "@worktable/ui/components/deferred-mount"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import { DrawingUnsavedError } from "@/lib/drawing-drafts"
import {
  createContext,
  lazy,
  Suspense,
  memo,
  useCallback,
  useContext,
  useState,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react"
import {
  Link,
  useNavigate,
  useRouter,
  useRouterState,
} from "@tanstack/react-router"
import {
  ChevronRight,
  File,
  History,
  Folder,
  FolderInput,
  FolderOpen,
  AlertTriangle,
  Inbox,
  LayoutDashboard,
  Library as LibraryIcon,
  Plus,
  Pin,
  Archive,
  AppWindow,
  Copy,
  Database,
  MessageCircle,
  MoreVertical,
  Pencil,
  RotateCcw,
  Settings,
  Trash,
} from "lucide-react"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@worktable/ui/components/collapsible"
import { ScrollFadeArea } from "@/components/scroll-fade-area"
import { TemporaryMark } from "@/components/sidebar/temporary-mark"
// The folder list travels in the sidebar's code; pages take it from here
// through lib/folder-list-loader.
export { FolderList, FolderRoutePage } from "@/components/spaces/folder-list"
export { RecentList, RecentPage } from "@/components/sidebar/recent"
import { RecentSidebarSection } from "@/components/sidebar/recent"
import {
  compactFolders,
  folderRows,
  foldersOnly,
  pathIsAtOrBelow,
  browseFolder,
  listRecent,
  markTreeNavigation,
  noteRouteChange,
  openingDocument,
  routeFolder,
  routePlace,
  setShowArchived,
  useListBeside,
  useRevealed,
  useRevealedIn,
  useShowArchived,
  useSidebarLayout,
} from "@/lib/sidebar-live"
import { useFolderColumnFits } from "@/lib/list-beside"
import { useCollectionToOpen } from "@/lib/last-collection"
import { WorktableHeader } from "@/components/sidebar/worktable-header"
import { SpaceIcon } from "@/components/spaces/space-icon"
import { ProfileMenu } from "@/components/sidebar/profile-menu"
import {
  GroupActions,
  NewSpaceOrGroupButton,
  SectionHeading,
} from "@/components/sidebar/space-groups"
import { rememberedOpen, rememberOpen } from "@/lib/sidebar-open-state"
import {
  collapsiblePanel,
  transitionOpenChange,
  transitionSidebar,
} from "@/lib/sidebar-transition"
import {
  addGroup,
  moveToGroup,
  newGroupId,
  removeGroup,
  renameGroup,
  restoreGroup,
  sortedGroups,
  togglePin,
  usePersonalNavigation,
} from "@/lib/personal-navigation"
import type { PersonalGroup } from "@worktable/types"
import { recognitionColor } from "@worktable/types/recognition"
import {
  useSpaces,
  useSpaceSharing,
  useRecordCollections,
  useSpace,
  queryKeys,
  recordCollectionsQueryOptions,
  spaceQueryOptions,
  workspaceQueryOptions,
} from "@/lib/queries"
import { spaceDocsQueryOptions, useSpaceDocs } from "@/lib/docs-queries"
import { useLiveSpaceCatalog } from "@/hooks/use-live-space-catalog"
import { useSpaceEvents } from "@/hooks/use-space-events"
import { useSidebar } from "@/hooks/use-sidebar"
import { useIsMobile } from "@/hooks/use-mobile"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { flattenTreeOrder } from "@/lib/tree"
import type { DocSortMode } from "@/lib/tree"
import {
  createSpace,
  updateSpace,
  updateDocOrder,
  deleteSpace,
  archiveSpace,
  restoreSpace,
} from "@/lib/api"
// Only Worktable Desktop has its own update control, so browsers never load
// it. Desktop injects its bridge before any page script runs.
const DesktopUpdateControl = lazy(() =>
  import("@/components/sidebar/desktop-update-control").then((module) => ({
    default: module.DesktopUpdateControl,
  }))
)
// Loaded when first opened, like New Space.
const GroupNameDialog = lazy(() =>
  import("@/components/sidebar/group-name-dialog").then((module) => ({
    default: module.GroupNameDialog,
  }))
)
const NewSpaceDialog = lazy(() =>
  import("@/components/spaces/new-space-dialog").then((module) => ({
    default: module.NewSpaceDialog,
  }))
)
const DeleteDialog = lazy(() =>
  import("@/components/docs/delete-dialog").then((module) => ({
    default: module.DeleteDialog,
  }))
)
const UnpinDocumentButton = lazy(() =>
  import("@/components/sidebar/unpin-document-button").then((module) => ({
    default: module.UnpinDocumentButton,
  }))
)
export { SearchHost } from "@/components/search/search-host"
import { SidebarSearchButton } from "@/components/search/sidebar-search-button"
export { RecentOpensRecorder } from "@/components/search/recent-opens-recorder"
import { openSettings } from "@/lib/settings-open"
import { useUpdateWaiting } from "@/hooks/use-update-availability"
import { UpdateIndicatorDot } from "@/components/update-indicator"
import { mayHaveDesktopUpdates } from "@/lib/desktop-updates"
import { SharedSpaceMark } from "@/components/spaces/share-space-action"
import { SpaceContextMenuButton } from "@/components/spaces/space-context-menu"
import {
  NewMenu,
  NewSubmenu,
  SpaceNewActions,
} from "@/components/spaces/space-new-menu"
import { DocContextMenuButton } from "@/components/docs/doc-context-menu"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
} from "@worktable/ui/components/responsive-dialog"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { RenameDialog } from "@/components/docs/rename-dialog"
import {
  hiddenNameError,
  moveRefusal,
  openMove,
  pathInFolder,
  takenNameError,
  type MoveKind,
} from "@/lib/move-item"
import { useMoveItem } from "@/hooks/use-move-item"
import { moveRecentOpens } from "@/lib/recent-opens"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { useSkillLibrariesEnabled } from "@/hooks/use-deployment-info"
import {
  renameDoc,
  retitleDoc,
  deleteDoc,
  archiveDoc,
  restoreDoc,
  exportDocMarkdown,
  downloadDocMarkdown,
} from "@/lib/docs-api"
import { copyText } from "@/lib/clipboard"
import {
  archiveWidget,
  deleteWidget,
  exportWidgetHtml,
  moveWidget,
  restoreWidget,
} from "@/lib/widgets-api"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { GettingStartedRow } from "@/components/sidebar/getting-started-row"
import { useGettingStartedShortcut } from "@/lib/setup"
import { toast } from "@worktable/ui/components/sonner"
import type {
  DocListEntry,
  DocumentListItem,
  SpaceFile,
} from "@worktable/types"
import type { TreeNode } from "@/lib/tree"
import {
  mutateDocument,
  archiveDocumentFolder,
  deleteDocument,
  deleteDocumentFolder,
  moveDocumentFolder,
  restoreDocumentFolder,
} from "@/lib/documents-api"
import {
  documentQueryKeys,
  documentsQueryOptions,
  useDocuments,
} from "@/lib/documents-queries"
import {
  documentPathIsAtOrBelow,
  documentPathKey,
  specializedDocumentView,
} from "@/lib/document-views"
import { canonicalConflictPath, HttpError } from "@/lib/http"
import { DocumentNodeIcon } from "@/components/document-node-icon"
import {
  documentListItemArchived,
  findTreeNode,
  getDocOrder,
  getDocSort,
  spaceDocumentIndex,
  spaceDocumentTrees,
  type SpaceDocumentIndex,
} from "@/lib/space-document-tree"

function isSpaceArchived(space: SpaceFile) {
  return !!getSpaceArchiveInfo(space)
}

function folderLifecycleError(error: unknown, fallback: string): string {
  return error instanceof HttpError && [404, 409].includes(error.status)
    ? error.message
    : fallback
}

// ── Active route ─────────────────────────────────────────────
// Each row selects only how the current route relates to it, so a navigation
// re-renders the rows it leaves and enters instead of the whole sidebar.

type RouteRelation = "self" | "inside" | null

function routeRelation(pathname: string, route: string): RouteRelation {
  if (pathname === route) return "self"
  return pathname.startsWith(`${route}/`) ? "inside" : null
}

function useRouteRelation(route: string): RouteRelation {
  return useRouterState({
    select: (state) => routeRelation(state.location.pathname, route),
  })
}

function useIsCurrentRoute(route: string): boolean {
  return useRouterState({
    select: (state) => state.location.pathname === route,
  })
}

function documentRoutePrefix(spaceId: string): string {
  return `/spaces/${spaceId}/documents/`
}

/** The document path the route opens in this Space, if any. */
function routeDocumentPath(pathname: string, spaceId: string): string | null {
  const prefix = documentRoutePrefix(spaceId)
  return pathname.startsWith(prefix) ? pathname.slice(prefix.length) : null
}

/** The open document's or folder's path in this Space, for what a tree reveals. */
function useCurrentPlace(spaceId: string): string | null {
  return useRouterState({
    select: (state) => routePlace(state.location.pathname, spaceId)?.path ?? null,
  })
}

/**
 * Opens a folder with its list beside the page: at the document its list
 * shows first, in one navigation, or at the folder's page when it holds
 * only folders or the screen is too narrow for the list.
 */
function FolderOpenLink({
  spaceId,
  path,
  items,
  onNavigate,
  className,
  seeAll = false,
  children,
}: {
  spaceId: string
  path: string
  items: readonly TreeNode[]
  onNavigate: () => void
  className: string
  /** A See All row, marked with the folder it lists. */
  seeAll?: boolean
  children: ReactNode
}) {
  const marked = seeAll ? { "data-see-all": path } : {}
  const fits = useFolderColumnFits()
  // Reading a document in this folder already: the list slides in beside
  // it, with nothing to load.
  const here = useRouterState({
    select: (state) =>
      routePlace(state.location.pathname, spaceId)?.kind === "document" &&
      routeFolder(state.location.pathname, spaceId) === path,
  })
  const open = () => {
    onNavigate()
    browseFolder(spaceId, path)
  }
  if (fits && here) {
    return (
      <button
        type="button"
        onClick={open}
        className={`${className} w-full text-left`}
        {...marked}
      >
        {children}
      </button>
    )
  }
  const opens = fits ? openingDocument(items) : null
  const props = {
    onClick: open,
    draggable: false,
    className,
    children,
    ...marked,
  }
  return opens ? (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{ spaceId, _splat: opens }}
      {...props}
    />
  ) : (
    <Link to="/spaces/$spaceId/folders/$" params={{ spaceId, _splat: path }} {...props} />
  )
}

/** See All, or a Space's loose docs in Folders Only. */
function FolderPlaceLink({
  spaceId,
  path,
  items,
  onNavigate,
  label,
  holdsCurrent,
}: {
  spaceId: string
  path: string
  items: readonly TreeNode[]
  onNavigate: () => void
  /** See All; otherwise the Space's loose docs. */
  label?: string
  /** The open document is further down this list. */
  holdsCurrent?: boolean
}) {
  const listBeside = useListBeside(spaceId)
  const seeAll = label !== undefined
  // See All stands for the rows it hides: with the open document among
  // them it is marked, as the document's row would be.
  const current = seeAll ? holdsCurrent === true : listBeside === path
  return (
    <FolderOpenLink
      spaceId={spaceId}
      path={path}
      items={items}
      onNavigate={onNavigate}
      seeAll={seeAll}
      className={`flex min-h-10 min-w-0 items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors duration-180 sm:min-h-0 ${
        current
          ? "bg-sidebar-accent font-medium text-sidebar-primary"
          : seeAll
            ? "text-sidebar-foreground/50 hover:bg-sidebar-hover hover:text-sidebar-foreground"
            : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
      }`}
    >
      {seeAll ? (
        <span aria-hidden className="size-4 shrink-0" />
      ) : (
        <File
          className={`size-4 shrink-0 ${current ? "text-sidebar-primary" : "text-sidebar-foreground/30"}`}
        />
      )}
      <span>{label ?? "Docs"}</span>
      {/* See All opens the folder's list beside the page. */}
      {seeAll && <ChevronRight aria-hidden className="-ml-1 size-3.5 shrink-0" />}
    </FolderOpenLink>
  )
}

/**
 * What a Space's rows share: the folder whose list sits beside the page,
 * and the whole tree, which Folders Only filters to folders. While a list
 * sits beside the page the tree holds still: it marks that folder instead
 * of unfolding to the open document.
 */
const TreeFrame = createContext<{
  listBeside: string | null
  fullTree: TreeNode[]
  /** A document opened from outside the tree, shown wherever it is. */
  revealed: { path: string; seq: number } | null
}>({ listBeside: null, fullTree: [], revealed: null })

/** A folder's own contents, docs included even in Folders Only. */
function useFolderItems(path: string): readonly TreeNode[] {
  const { fullTree } = useContext(TreeFrame)
  return path ? (findTreeNode(fullTree, path)?.children ?? []) : fullTree
}

const NO_DOCS: DocListEntry[] = []
const NO_DOCUMENTS: DocumentListItem[] = []

async function atCurrentHtmlDocumentPath<T>(
  attemptedPath: string,
  action: (path: string) => Promise<T>
): Promise<{ path: string; result: T }> {
  try {
    return { path: attemptedPath, result: await action(attemptedPath) }
  } catch (error) {
    const canonicalPath = canonicalConflictPath(error, attemptedPath)
    if (!canonicalPath) throw error
    return { path: canonicalPath, result: await action(canonicalPath) }
  }
}

// ── Settings entry point (sidebar footer) ────────────────────

function SettingsButton() {
  // Passive (cache-only) signal — a dot on the entry point is the durable
  // "a server update is waiting" indicator; the one-time toast lives in the
  // shell. Desktop's own update has its control just above.
  const updateAvailable = useUpdateWaiting()
  const settingsLabel = updateAvailable
    ? "Settings, update available"
    : "Settings"

  return (
    <button
      type="button"
      onClick={() => openSettings()}
      aria-label={settingsLabel}
      data-perf="settings-open"
      title={settingsLabel}
      className="relative flex size-10 shrink-0 items-center justify-center rounded-lg text-sidebar-foreground/50 transition-colors duration-180 hover:bg-sidebar-hover hover:text-sidebar-foreground"
    >
      <Settings className="size-4" />
      {updateAvailable && (
        <UpdateIndicatorDot className="absolute top-2 right-2" />
      )}
    </button>
  )
}

// ── Space Section ────────────────────────────────────────────

/** What an opened Space shows at once: its pins, Docs and record collections. */
const spaceContents = (spaceId: string) =>
  [
    spaceQueryOptions(spaceId),
    spaceDocsQueryOptions(spaceId),
    documentsQueryOptions(spaceId),
    recordCollectionsQueryOptions(spaceId),
  ] as const

function spaceContentsLoaded(queryClient: QueryClient, spaceId: string) {
  return spaceContents(spaceId).every(
    (options) => queryClient.getQueryData(options.queryKey) !== undefined
  )
}

function loadSpaceContents(queryClient: QueryClient, spaceId: string) {
  return Promise.all([
    queryClient.ensureQueryData(spaceQueryOptions(spaceId)),
    queryClient.ensureQueryData(spaceDocsQueryOptions(spaceId)),
    queryClient.ensureQueryData(documentsQueryOptions(spaceId)),
    queryClient.ensureQueryData(recordCollectionsQueryOptions(spaceId)),
  ]).then(
    () => undefined,
    // The opened Space shows its own error states.
    () => undefined
  )
}

/** How long the pointer rests on a Space before its contents load. */
const INTENT_MS = 80

/**
 * How long an opened Space waits for all its contents before showing the
 * tree anyway; each section then shows its own loading or error state.
 */
const REVEAL_WAIT_MS = 500

type RowNewActionsProps = {
  spaceId: string
  folder?: string
  label: string
  onCreated: () => void
  /** Renders the row's own menu, given the creation choices it should list. */
  children: (newItems: ReactNode | undefined) => ReactNode
}

/**
 * A Space or folder row's + and its menu. On phones the actions always show,
 * so the + would repeat on every row; its choices open from the menu instead.
 */
function RowNewActions({
  canCreate,
  ...props
}: RowNewActionsProps & { canCreate: boolean }) {
  if (!canCreate) return <>{props.children(undefined)}</>
  return <EditableRowNewActions {...props} />
}

function EditableRowNewActions({
  spaceId,
  folder,
  label,
  onCreated,
  children,
}: RowNewActionsProps) {
  const isMobile = useIsMobile()
  return (
    <SpaceNewActions spaceId={spaceId} folder={folder} onCreated={onCreated}>
      {(items) => (
        <>
          {!isMobile && (
            <NewMenu
              trigger={
                <button
                  type="button"
                  aria-label={label}
                  title="New"
                  className="flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/35 transition-colors hover:bg-sidebar-hover hover:text-sidebar-foreground data-[popup-open]:bg-sidebar-accent data-[popup-open]:text-sidebar-foreground"
                >
                  <Plus className="size-3.5 transition-transform duration-200 active:scale-90" />
                </button>
              }
            >
              {items}
            </NewMenu>
          )}
          {children(isMobile ? items : undefined)}
        </>
      )}
    </SpaceNewActions>
  )
}

/** Which copies of each Space are open: a pinned Space is listed twice. */
const openSpaceCopies = new Map<string, Set<string>>()

const SpaceSection = memo(function SpaceSection({
  space,
  followRoute = true,
  copy = "list",
  onNewGroup,
}: {
  space: SpaceView
  /** Which listing this row is, for remembering whether it was left open. */
  copy?: "pinned" | "list"
  /**
   * A pinned Space is listed twice. Only one copy opens itself when the
   * route enters the Space, so its tree is not shown twice.
   */
  followRoute?: boolean
  /** Opens New Group for this Space, when the person has groups to keep. */
  onNewGroup?: (spaceId: string) => void
}) {
  const { navigation, update } = usePersonalNavigation()
  const pinned = navigation?.pins.includes(space.id) ?? false
  const { overlay: isMobile, setOpen } = useSidebar()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const archived = isSpaceArchived(space)
  const { shared, available } = useSpaceSharing(space.id)
  const archivedShown = useShowArchived(space.id)

  const spaceRoute = `/spaces/${space.id}`
  const relation = useRouteRelation(spaceRoute)
  const isInSpace = relation !== null
  const openKey = `${copy}:${space.id}`
  // Entering a Space opens its pinned copy, or its only copy, unless the
  // person already opened a copy of it; a copy they opened stays open.
  const anotherCopyOpen = () =>
    copy === "pinned" &&
    (openSpaceCopies.get(space.id)?.has("list") === true ||
      rememberedOpen("space", `list:${space.id}`) === true)
  const [expanded, setExpandedState] = useState(
    () =>
      rememberedOpen("space", openKey) ??
      (followRoute && isInSpace && !anotherCopyOpen())
  )
  const setExpanded = useCallback(
    (open: boolean) => {
      rememberOpen("space", openKey, open)
      setExpandedState(open)
    },
    [openKey]
  )
  const userCollapsedRef = useRef(false)

  useEffect(() => {
    if (!expanded) return
    const copies = openSpaceCopies.get(space.id) ?? new Set<string>()
    copies.add(copy)
    openSpaceCopies.set(space.id, copies)
    return () => {
      copies.delete(copy)
    }
  }, [expanded, space.id, copy])

  useEffect(() => {
    // Following the route is not the person's choice, so it isn't kept.
    if (
      followRoute &&
      isInSpace &&
      !expanded &&
      !userCollapsedRef.current &&
      !anotherCopyOpen()
    ) {
      setRevealed(spaceContentsLoaded(queryClient, space.id))
      setExpandedState(true)
    }
    // Reset manual collapse flag when navigating away from the space
    if (!isInSpace) {
      userCollapsedRef.current = false
    }
    // anotherCopyOpen reads the copies as they are when the route changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [followRoute, isInSpace, expanded])

  // The panel takes the height of what it holds when it opens. Opening
  // once the contents are in lets it grow to the whole tree in one motion
  // instead of easing to a placeholder and jumping when the tree arrives.
  const intent = useRef<number | undefined>(undefined)
  const rowRef = useRef<HTMLDivElement>(null)
  // A Space opens at once, with what has loaded. Its tree waits until all
  // of its contents are in and then slides in as one, so it renders once
  // and rows never jump in piecemeal. Resting the pointer or a press starts
  // loading what is missing, so the contents are usually in by the click.
  const [revealed, setRevealed] = useState(() =>
    spaceContentsLoaded(queryClient, space.id)
  )
  const preload = () => void loadSpaceContents(queryClient, space.id)
  const animate = (update: () => void) => {
    const root = rowRef.current?.parentElement
    if (!root) return update()
    transitionSidebar(root, update, () => collapsiblePanel(root))
  }
  const handleToggleExpanded = (open: boolean) => {
    if (!open) {
      if (isInSpace) userCollapsedRef.current = true
      animate(() => setExpanded(false))
      return
    }
    // A closed Space's data can be gone by the next open; check again.
    const loaded = spaceContentsLoaded(queryClient, space.id)
    animate(() => {
      setExpanded(true)
      setRevealed(loaded)
    })
  }
  // Reveal the tree once its contents are in, however the Space opened,
  // or after a short wait if a request stalls.
  useEffect(() => {
    if (!expanded || revealed) return
    let current = true
    void Promise.race([
      loadSpaceContents(queryClient, space.id),
      new Promise((resolve) => setTimeout(resolve, REVEAL_WAIT_MS)),
    ]).then(() => {
      const root = rowRef.current?.parentElement
      if (!current || !root) return
      // Only the rows below move; the tree itself appears in place.
      transitionSidebar(root, () => setRevealed(true), () => null)
    })
    return () => {
      current = false
    }
  }, [expanded, revealed, queryClient, space.id])

  // A document opened from outside the tree opens this Space to show it,
  // even if the person folded it while here.
  // Only a new reveal opens the Space, as it renders.
  const revealSeq = useRevealedIn(space.id)?.seq
  const [handledReveal, setHandledReveal] = useState(revealSeq)
  if (revealSeq !== handledReveal) {
    setHandledReveal(revealSeq)
    if (revealSeq !== undefined && followRoute && !expanded && !anotherCopyOpen()) {
      setRevealed(spaceContentsLoaded(queryClient, space.id))
      setExpandedState(true)
    }
  }

  const handleNavigate = useCallback(() => {
    // The tree opened this, so the tree holds still for it.
    markTreeNavigation()
    // Opening something from the tree closes a folder's list; See All opens
    // it again after this.
    browseFolder(space.id, null)
    if (isMobile) setOpen(false)
  }, [isMobile, setOpen, space.id])

  const handleRename = async (newName: string) => {
    try {
      await updateSpace(space.id, { name: newName })
      await queryClient.invalidateQueries({
        queryKey: queryKeys.spaces,
        exact: true,
      })
      toast.success("Space renamed")
    } catch (err) {
      toast.error("Failed to rename space")
      console.error("Failed to rename space:", err)
    }
  }

  const handleDelete = async () => {
    try {
      await deleteSpace(space.id)
      await queryClient.invalidateQueries({
        queryKey: queryKeys.spaces,
        exact: true,
      })
      if (routeRelation(router.state.location.pathname, spaceRoute)) {
        navigate({ to: "/" })
      }
      toast.success("Space moved to trash")
    } catch (err) {
      // A refusal names what in the Space can't be deleted.
      toast.error(
        err instanceof HttpError && err.status === 409
          ? err.message
          : "Failed to delete space"
      )
      console.error("Failed to delete space:", err)
    }
  }

  const handleArchive = async () => {
    try {
      await archiveSpace(space.id)
      await queryClient.invalidateQueries({
        queryKey: queryKeys.spaces,
        exact: true,
      })
      toast.success("Space archived")
    } catch (err) {
      toast.error("Failed to archive space")
      console.error("Failed to archive space:", err)
    }
  }

  const handleRestore = async () => {
    try {
      await restoreSpace(space.id)
      await queryClient.invalidateQueries({
        queryKey: queryKeys.spaces,
        exact: true,
      })
      toast.success("Space restored")
    } catch (err) {
      toast.error("Failed to restore space")
      console.error("Failed to restore space:", err)
    }
  }

  const handleChangeDocSort = async (sort: DocSortMode) => {
    try {
      await updateDocOrder(space.id, { sort })
      await queryClient.invalidateQueries({
        queryKey: queryKeys.spaces,
        exact: true,
      })
    } catch (err) {
      toast.error("Failed to change sort order")
      console.error("Failed to change doc sort:", err)
    }
  }

  // Creation lives on the space row (hover-revealed +) so the tree below starts
  // immediately — no toolbar row between the space header and its content.
  const afterCreate = () => {
    // Shows the new document; like following the route, it isn't kept.
    setExpandedState(true)
    if (isMobile) setOpen(false)
  }

  return (
    <>
      <Collapsible open={expanded} onOpenChange={handleToggleExpanded}>
        <div
          ref={rowRef}
          data-tree-row
          data-current={isInSpace ? "" : undefined}
          className="group/space relative flex items-center rounded-md transition-colors duration-180 hover:bg-sidebar-hover"
        >
          {/* The whole row folds and unfolds the Space; its overview is the
            first row inside. */}
          <CollapsibleTrigger
            className={`flex min-h-10 min-w-0 flex-1 items-center gap-2.5 py-2 pr-2 pl-2.5 text-left text-sm font-medium sm:min-h-0 ${
              isInSpace ? "text-sidebar-foreground" : "text-sidebar-space-foreground"
            }`}
            render={<button type="button" aria-expanded={expanded} />}
            data-perf="space-toggle"
            onPointerEnter={(event) => {
              if (event.pointerType !== "mouse" || expanded) return
              intent.current = window.setTimeout(preload, INTENT_MS)
            }}
            onPointerLeave={() => window.clearTimeout(intent.current)}
            onPointerDown={() => {
              if (!expanded) preload()
            }}
          >
            <SpaceIcon space={space} variant="glyph" />
            <TruncatedText text={space.name} />
            {!archived && <SharedSpaceMark waiting={shared?.waiting} />}
          </CollapsibleTrigger>
          {/* Always visible on touch (no hover exists) and on keyboard focus;
            hover-revealed on desktop pointers. This cluster is the primary
            create entry point now that the tabs toolbar is gone. */}
          <div className="flex shrink-0 items-center pr-1 opacity-100 transition-opacity focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 sm:opacity-0 sm:group-hover/space:opacity-100">
            {navigation && (
              // Touch screens keep Pin in the menu instead.
              <button
                type="button"
                aria-label={pinned ? `Unpin ${space.name}` : `Pin ${space.name}`}
                title={pinned ? "Unpin" : "Pin"}
                aria-pressed={pinned}
                onClick={() => void update(togglePin(space.id))}
                className="hidden size-6 shrink-0 items-center justify-center rounded-md text-sidebar-foreground/35 transition-colors hover:bg-sidebar-hover hover:text-sidebar-foreground sm:flex"
              >
                <Pin className={`size-3.5 ${pinned ? "fill-current" : ""}`} />
              </button>
            )}
            <RowNewActions
              spaceId={space.id}
              label={`New in ${space.name}`}
              canCreate={space.permissions?.edit !== false}
              onCreated={afterCreate}
            >
              {(newItems) => (
                <SpaceContextMenuButton
                  canShare={available}
                  newItems={newItems}
                  spaceId={space.id}
                  canEdit={space.permissions?.edit !== false}
                  canManageAccess={Boolean(browserTeamMemberId() && space.permissions?.manage)}
                  spaceName={space.name}
                  spaceIcon={space.icon}
                  spaceColor={recognitionColor(space.settings?.color, space.id)}
                  archived={archived}
                  personal={
                    navigation && onNewGroup
                      ? {
                          pinned,
                          groups: navigation.groups,
                          groupId: navigation.spaceGroups[space.id] ?? null,
                          onTogglePin: () => void update(togglePin(space.id)),
                          onChangeGroup: (groupId) =>
                            void update(moveToGroup(space.id, groupId)),
                          onNewGroup: () => onNewGroup(space.id),
                        }
                      : undefined
                  }
                  docSort={getDocSort(space)}
                  onChangeDocSort={handleChangeDocSort}
                  showArchived={{
                    on: archivedShown,
                    onToggle: () => setShowArchived(space.id, !archivedShown),
                  }}
                  onRename={handleRename}
                  onChangeIcon={async (icon: string) => {
                    try {
                      await updateSpace(space.id, { icon })
                      await queryClient.invalidateQueries({
                        queryKey: queryKeys.spaces,
                        exact: true,
                      })
                    } catch {
                      toast.error("Failed to change icon")
                    }
                  }}
                  onChangeColor={async (color) => {
                    try {
                      await updateSpace(space.id, { color })
                      await queryClient.invalidateQueries({
                        queryKey: queryKeys.spaces,
                        exact: true,
                      })
                    } catch {
                      toast.error("Failed to change color")
                    }
                  }}
                  onArchive={handleArchive}
                  onRestore={handleRestore}
                  onDelete={handleDelete}
                />
              )}
            </RowNewActions>
          </div>
        </div>

        <CollapsibleContent className="collapsible-instant">
          <div className="ml-4 pl-2" data-space-id={space.id}>
            <SpaceContent
              space={space}
              revealed={revealed}
              onNavigate={handleNavigate}
            />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </>
  )
})

// ── Space Content (merged doc + widget tree) ────────────────

const SpaceContent = memo(function SpaceContent({
  space,
  revealed,
  onNavigate,
}: {
  space: SpaceView
  /** False until all of the Space's contents are in; then they show at once. */
  revealed: boolean
  onNavigate: () => void
}) {
  const spaceId = space.id
  const { data: docs, refetch } = useSpaceDocs(spaceId)
  const {
    data: documents,
    isLoading: documentsLoading,
    isError: documentsError,
    error: documentsFailure,
    refetch: refetchDocuments,
  } = useDocuments(spaceId)
  // A Space too large to list says so, and how to fix it.
  const tooLargeMessage =
    documentsFailure instanceof HttpError &&
    (documentsFailure.body as { code?: unknown } | null)?.code === "SPACE_TOO_LARGE"
      ? documentsFailure.message
      : undefined
  const queryClient = useQueryClient()
  useLiveSpaceCatalog(spaceId)

  // HTML Docs are listed with the Space's documents; pins come with the
  // Space itself.
  const refreshWidgets = useStableCallback(async (widgetId?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: queryKeys.space(spaceId),
        exact: true,
      }),
      queryClient.invalidateQueries({ queryKey: ["search"] }),
      queryClient.invalidateQueries({
        queryKey: documentQueryKeys.list(spaceId),
        exact: true,
      }),
      // An open HTML doc shows its name and archive state from its page check.
      ...(widgetId
        ? [
            queryClient.invalidateQueries({
              queryKey: queryKeys.widget(spaceId, widgetId),
              exact: true,
            }),
            queryClient.invalidateQueries({
              queryKey: documentQueryKeys.page(spaceId, widgetId),
              exact: true,
            }),
          ]
        : []),
    ])
  })
  const handleRefresh = useStableCallback(async () => {
    await Promise.all([refetch(), refetchDocuments()])
  })

  return (
    <div className="mt-1">
      <SpaceOverviewLink spaceId={spaceId} onNavigate={onNavigate} />
      {revealed && (
        <>
          <SpaceTreeSection
            space={space}
            documents={documents ?? NO_DOCUMENTS}
            docs={docs ?? NO_DOCS}
            isLoading={documentsLoading}
            loadFailed={documentsError}
            loadFailedMessage={tooLargeMessage}
            onNavigate={onNavigate}
            onRefresh={handleRefresh}
            onWidgetRefresh={refreshWidgets}
          />
          <RecordsSidebarSection spaceId={spaceId} onNavigate={onNavigate} />
          <ThreadsSidebarEntry spaceId={spaceId} onNavigate={onNavigate} />
        </>
      )}
    </div>
  )
})

/** The Space's own page, first inside it now that its row only folds. */
function SpaceOverviewLink({
  spaceId,
  onNavigate,
}: {
  spaceId: string
  onNavigate: () => void
}) {
  const isActive = useIsCurrentRoute(`/spaces/${spaceId}`)
  return (
    <Link
      to="/spaces/$spaceId"
      params={{ spaceId }}
      onClick={onNavigate}
      className={`mb-1 flex min-h-10 min-w-0 items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors duration-180 sm:min-h-0 ${
        isActive
          ? "bg-sidebar-accent font-medium text-sidebar-primary"
          : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
      }`}
    >
      <LayoutDashboard
        className={`size-4 shrink-0 ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/30"}`}
      />
      <TruncatedText text="Space Home" />
    </Link>
  )
}

function ThreadsSidebarEntry({
  spaceId,
  onNavigate,
}: {
  spaceId: string
  onNavigate: () => void
}) {
  const isActive = useRouteRelation(`/spaces/${spaceId}/threads`) !== null
  return (
    <div className="mt-0.5">
      <Link
        to="/spaces/$spaceId/threads/$"
        params={{ spaceId, _splat: "" }}
        onClick={onNavigate}
        className={`flex min-h-10 min-w-0 items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors duration-180 sm:min-h-0 ${
          isActive
            ? "bg-sidebar-accent font-medium text-sidebar-primary"
            : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
        }`}
      >
        <MessageCircle
          className={`size-4 shrink-0 ${
            isActive ? "text-sidebar-primary" : "text-sidebar-foreground/30"
          }`}
        />
        <span>Threads</span>
      </Link>
    </div>
  )
}

// ── Records section (collections under the doc/widget tree) ─

function RecordsSidebarSection({
  spaceId,
  onNavigate,
}: {
  spaceId: string
  onNavigate: () => void
}) {
  // Only fires for expanded spaces (this component mounts inside the
  // collapsible). Collections are listed on the Records page and in its
  // header, so the tree keeps one row however many there are.
  const { data: collections } = useRecordCollections(spaceId)
  const isActive = useRouteRelation(`/spaces/${spaceId}/records`) !== null
  const opens = useCollectionToOpen(spaceId, collections ?? [])
  if (!collections || collections.length === 0) return null

  return (
    <div className="mt-0.5">
      <Link
        to="/spaces/$spaceId/records/$"
        // Straight to the collection last open here, or the first.
        params={{ spaceId, _splat: opens ?? "" }}
        onClick={onNavigate}
        className={`flex min-h-10 min-w-0 items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors duration-180 sm:min-h-0 ${
          isActive
            ? "bg-sidebar-accent font-medium text-sidebar-primary"
            : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
        }`}
      >
        <Database
          className={`size-4 shrink-0 ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/30"}`}
        />
        <span className="min-w-0 flex-1 truncate">Records</span>
      </Link>
    </div>
  )
}

function WidgetDeleteDialog({
  open,
  onClose,
  widgetName,
  onConfirm,
}: {
  open: boolean
  onClose: () => void
  widgetName: string
  onConfirm: () => Promise<void>
}) {
  const [pending, setPending] = useState(false)

  useEffect(() => {
    if (open) setPending(false)
  }, [open])

  const handleConfirm = async () => {
    setPending(true)
    try {
      await onConfirm()
      onClose()
    } finally {
      setPending(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-lg bg-destructive/10">
            <Trash className="h-5 w-5 text-destructive" />
          </div>
          <ResponsiveDialogTitle>Delete HTML doc</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Delete{" "}
            <span className="font-medium text-foreground">{widgetName}</span>{" "}
            from this space?
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          <p className="text-sm text-muted-foreground">
            This removes the HTML doc files and cannot be undone. Archive it
            instead if you may need it later.
          </p>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={handleConfirm}
            disabled={pending}
          >
            {pending ? "Deleting…" : "Delete"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

// ── Widget Tree Item ────────────────────────────────────────

function WidgetTreeActions({
  spaceId,
  widgetId,
  documentName,
  archived,
  onRefresh,
  onRenameFolder,
  onMoveFolder,
  folderArchived,
  onArchiveFolder,
  onRestoreFolder,
  onDeleteFolder,
  newItems,
}: {
  spaceId: string
  widgetId: string
  documentName: string
  archived: boolean
  onRefresh: (widgetId?: string) => Promise<void>
  onRenameFolder?: () => void
  onMoveFolder?: () => void
  folderArchived?: boolean
  onArchiveFolder?: () => void
  onRestoreFolder?: () => void
  onDeleteFolder?: () => void
  newItems?: ReactNode
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const router = useRouter()
  const [renameOpen, setRenameOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const isOpen = () =>
    router.state.location.pathname ===
    `${documentRoutePrefix(spaceId)}${widgetId}`

  const handleCopyHtml = async () => {
    try {
      const html = await exportWidgetHtml(spaceId, widgetId)
      await copyText(html)
      toast.success("Copied HTML")
    } catch (err) {
      toast.error("Failed to copy HTML")
      console.error("Failed to copy HTML doc source:", err)
    }
  }

  const handleRename = async (newPath: string) => {
    try {
      const wasOpen = isOpen()
      const result = await moveWidget(spaceId, widgetId, newPath)
      const worktableId = queryClient.getQueryData(
        workspaceQueryOptions().queryKey
      )?.id
      if (worktableId) {
        moveRecentOpens(worktableId, spaceId, widgetId, result.to)
      }
      await onRefresh()
      if (wasOpen) {
        void navigate({
          to: "/spaces/$spaceId/documents/$",
          params: { spaceId, _splat: result.to },
        })
      }
      toast.success("HTML doc renamed")
      return true
    } catch (err) {
      const hidden = hiddenNameError(err)
      if (hidden) return hidden
      toast.error("Failed to rename HTML doc")
      console.error("Failed to rename HTML doc:", err)
      return false
    }
  }

  const handleArchive = async () => {
    try {
      const archivedDocument = await atCurrentHtmlDocumentPath(
        widgetId,
        (path) => archiveWidget(spaceId, path)
      )
      await onRefresh(archivedDocument.path)
      toast.success("HTML doc archived")
    } catch (err) {
      toast.error("Failed to archive HTML doc")
      console.error("Failed to archive HTML doc:", err)
    }
  }

  const handleRestore = async () => {
    try {
      const restoredDocument = await atCurrentHtmlDocumentPath(
        widgetId,
        (path) => restoreWidget(spaceId, path)
      )
      await onRefresh(restoredDocument.path)
      toast.success("HTML doc restored")
    } catch (err) {
      toast.error("Failed to restore HTML doc")
      console.error("Failed to restore HTML doc:", err)
    }
  }

  const handleDelete = async () => {
    try {
      const wasOpen = isOpen()
      await deleteWidget(spaceId, widgetId)
      await onRefresh()
      if (wasOpen)
        void navigate({ to: "/spaces/$spaceId", params: { spaceId } })
      toast.success("HTML doc deleted")
    } catch (err) {
      toast.error("Failed to delete HTML doc")
      console.error("Failed to delete HTML doc:", err)
    }
  }

  return (
    <>
      <WidgetContextMenuButton
        documentName={documentName}
        archived={archived}
        newItems={newItems}
        onRenameFolder={onRenameFolder}
        onMoveFolder={onMoveFolder}
        folderArchived={folderArchived}
        onArchiveFolder={onArchiveFolder}
        onRestoreFolder={onRestoreFolder}
        onDeleteFolder={onDeleteFolder}
        onCopyHtml={handleCopyHtml}
        onRename={() => setRenameOpen(true)}
        onMove={() => openMove({ spaceId, path: widgetId })}
        onArchive={handleArchive}
        onRestore={handleRestore}
        onDelete={() => setDeleteOpen(true)}
      />
      <DeferredMount active={renameOpen}>
        <RenameDialog
          open={renameOpen}
          onClose={() => setRenameOpen(false)}
          onRename={handleRename}
          currentPath={widgetId}
        />
      </DeferredMount>
      <DeferredMount active={deleteOpen}>
        <WidgetDeleteDialog
          open={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          widgetName={documentName}
          onConfirm={handleDelete}
        />
      </DeferredMount>
    </>
  )
}

function WidgetTreeItem({
  node,
  spaceId,
  onNavigate,
  onRefresh,
  reorder,
  rowActions,
}: {
  node: TreeNode
  spaceId: string
  onNavigate: () => void
  onRefresh: (widgetId?: string) => Promise<void>
  reorder?: DocReorder
  rowActions?: ReactNode
}) {
  // With a list beside the page, that list marks the open document.
  const isCurrent = useIsCurrentRoute(
    `${documentRoutePrefix(spaceId)}${node.path}`
  )
  const { listBeside } = useContext(TreeFrame)
  const isActive = isCurrent && listBeside === null
  const archived = !!node.archived
  const { dragProps, dropIndicator, isDragging } = treeDragPresentation(
    node,
    reorder
  )

  return (
    <>
      <div
        data-tree-row
        data-tree-path={node.path}
        data-current-row={isCurrent ? "" : undefined}
        className={`group/widget relative flex items-center rounded-md transition-[background-color,opacity] duration-180 ${
          isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-hover"
        } ${isDragging ? "opacity-50" : ""}`}
        {...dragProps}
      >
        {dropIndicator}
        <Link
          to="/spaces/$spaceId/documents/$"
          params={{ spaceId, _splat: node.path }}
          onClick={onNavigate}
          draggable={false}
          className={`flex min-h-10 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-sm sm:min-h-0 ${
            isActive
              ? "font-medium text-sidebar-primary"
              : "text-sidebar-item-foreground hover:text-sidebar-foreground"
          }`}
        >
          <AppWindow
            className={`size-4 shrink-0 ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/30"}`}
          />
          <TruncatedText text={node.label} />
        </Link>
        <RowMeta node={node} />
        <div className="flex shrink-0 items-center pr-1 opacity-100 transition-opacity focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 sm:opacity-0 sm:group-hover/widget:opacity-100">
          {rowActions}
          <WidgetTreeActions
            key={node.path}
            spaceId={spaceId}
            widgetId={node.path}
            documentName={node.label}
            archived={archived}
            onRefresh={onRefresh}
          />
        </div>
      </div>
    </>
  )
}

function WidgetContextMenuButton({
  documentName,
  archived,
  onRenameFolder,
  onMoveFolder,
  folderArchived,
  onArchiveFolder,
  onRestoreFolder,
  onDeleteFolder,
  onCopyHtml,
  onRename,
  onMove,
  onArchive,
  onRestore,
  onDelete,
  newItems,
}: {
  documentName: string
  archived?: boolean
  onRenameFolder?: () => void
  onMoveFolder?: () => void
  folderArchived?: boolean
  onArchiveFolder?: () => void
  onRestoreFolder?: () => void
  onDeleteFolder?: () => void
  onCopyHtml: () => void
  onRename: () => void
  onMove: () => void
  onArchive: () => void
  onRestore: () => void
  onDelete: () => void
  newItems?: ReactNode
}) {
  const hasFolderActions = Boolean(
    onRenameFolder ||
      onMoveFolder ||
      onArchiveFolder ||
      onRestoreFolder ||
      onDeleteFolder
  )

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className="flex size-9 items-center justify-center rounded-md text-sidebar-foreground/30 transition-colors hover:bg-sidebar-hover hover:text-sidebar-foreground data-[popup-open]:bg-sidebar-accent data-[popup-open]:text-sidebar-foreground sm:size-6"
        render={
          <button type="button" aria-label={`Actions for ${documentName}`} />
        }
      >
        <MoreVertical className="h-3.5 w-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={4} className="min-w-44">
        {newItems && <NewSubmenu>{newItems}</NewSubmenu>}
        {/* A path can hold an HTML Doc and docs inside it; each has its own
          actions, so the menu names which one they act on. */}
        <DropdownMenuGroup>
          {hasFolderActions && <DropdownMenuLabel>HTML Doc</DropdownMenuLabel>}
          <DropdownMenuItem onClick={onCopyHtml}>
            <Copy className="mr-2 h-4 w-4" />
            Copy HTML
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onRename}>
            <Pencil className="mr-2 h-4 w-4" />
            Rename
          </DropdownMenuItem>
          {/* With things under it, the HTML Doc moves with its folder. */}
          {!hasFolderActions && !archived && (
            <DropdownMenuItem onClick={onMove}>
              <FolderInput className="mr-2 h-4 w-4" />
              Move
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={archived ? onRestore : onArchive}>
            {archived ? (
              <RotateCcw className="mr-2 h-4 w-4" />
            ) : (
              <Archive className="mr-2 h-4 w-4" />
            )}
            {archived ? "Restore" : "Archive"}
          </DropdownMenuItem>
          {!hasFolderActions && <DropdownMenuSeparator />}
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash className="mr-2 h-4 w-4" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuGroup>
        {hasFolderActions && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Folder</DropdownMenuLabel>
              {onRenameFolder && (
                <DropdownMenuItem onClick={onRenameFolder}>
                  <Pencil className="mr-2 h-4 w-4" />
                  Rename
                </DropdownMenuItem>
              )}
              {onMoveFolder && (
                <DropdownMenuItem onClick={onMoveFolder}>
                  <FolderInput className="mr-2 h-4 w-4" />
                  Move
                </DropdownMenuItem>
              )}
              {(folderArchived ? onRestoreFolder : onArchiveFolder) && (
                <DropdownMenuItem
                  onClick={folderArchived ? onRestoreFolder : onArchiveFolder}
                >
                  {folderArchived ? (
                    <RotateCcw className="mr-2 h-4 w-4" />
                  ) : (
                    <Archive className="mr-2 h-4 w-4" />
                  )}
                  {folderArchived ? "Restore" : "Archive"}
                </DropdownMenuItem>
              )}
              {onDeleteFolder && (
                <DropdownMenuItem variant="destructive" onClick={onDeleteFolder}>
                  <Trash className="mr-2 h-4 w-4" />
                  Delete
                </DropdownMenuItem>
              )}
            </DropdownMenuGroup>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ── Space Docs Sub-Section ───────────────────────────────────

/**
 * Where a drag would land on a row: beside it, to reorder, or into it, to
 * move there when the row is a folder.
 */
interface DropHint {
  path: string
  after: boolean
  into: boolean
}

/** Drag state and callbacks shared by every row of one doc tree. */
interface DocReorder {
  dragPath: string | null
  dropHint: DropHint | null
  canDrop: (target: TreeNode) => boolean
  canDropInto: (target: TreeNode) => boolean
  onDragStart: (node: TreeNode) => void
  onDragOver: (node: TreeNode, after: boolean, into: boolean) => void
  onClearHint: () => void
  onDrop: () => void
  onDropInto: (target: TreeNode) => void
  onEnd: () => void
}

function treeDragPresentation(node: TreeNode, reorder?: DocReorder) {
  const isDragging = reorder?.dragPath === node.path
  const dropHere =
    reorder?.dropHint?.path === node.path ? reorder.dropHint : null
  const dragProps = reorder
    ? {
        draggable: true,
        onDragStart: (event: React.DragEvent) => {
          event.dataTransfer.effectAllowed = "move"
          event.dataTransfer.setData("text/plain", node.path)
          reorder.onDragStart(node)
        },
        onDragOver: (event: React.DragEvent) => {
          const rect = event.currentTarget.getBoundingClientRect()
          const offset = (event.clientY - rect.top) / rect.height
          // The middle of a folder's row moves into it; its edges reorder.
          const into =
            reorder.canDropInto(node) &&
            (!reorder.canDrop(node) || (offset > 0.25 && offset < 0.75))
          if (!into && !reorder.canDrop(node)) {
            reorder.onClearHint()
            return
          }
          event.preventDefault()
          event.dataTransfer.dropEffect = "move"
          reorder.onDragOver(node, offset > 0.5, into)
        },
        onDrop: (event: React.DragEvent) => {
          event.preventDefault()
          const hint = reorder.dropHint?.path === node.path ? reorder.dropHint : null
          if (hint?.into && reorder.canDropInto(node)) reorder.onDropInto(node)
          else if (hint && reorder.canDrop(node)) reorder.onDrop()
          reorder.onEnd()
        },
        onDragEnd: () => reorder.onEnd(),
      }
    : {}
  const dropIndicator =
    dropHere &&
    (dropHere.into ? (
      <span className="pointer-events-none absolute inset-0 z-10 rounded-md ring-2 ring-inset ring-sidebar-primary" />
    ) : (
      <span
        className={`pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-sidebar-primary ${
          dropHere.after ? "-bottom-px" : "-top-px"
        }`}
      />
    ))
  return { dragProps, dropIndicator, isDragging }
}

function parentOf(path: string): string {
  const i = path.lastIndexOf("/")
  return i === -1 ? "" : path.slice(0, i)
}

function findSiblings(nodes: TreeNode[], parent: string): TreeNode[] | null {
  if (parent === "") return nodes
  for (const n of nodes) {
    if (n.path === parent) return n.children
    if (parent.startsWith(n.path + "/")) return findSiblings(n.children, parent)
  }
  return null
}

/** A copy of the tree with `parent`'s children replaced; the tree is shared. */
function withSiblings(
  nodes: TreeNode[],
  parent: string,
  siblings: TreeNode[]
): TreeNode[] {
  if (parent === "") return siblings
  return nodes.map((n) =>
    n.path === parent
      ? { ...n, children: siblings }
      : parent.startsWith(n.path + "/")
        ? { ...n, children: withSiblings(n.children, parent, siblings) }
        : n
  )
}

function SpecializedDocumentLink({
  spaceId,
  path,
  onClick,
  className,
  children,
}: {
  spaceId: string
  path: string
  onClick: () => void
  className: string
  children: React.ReactNode
}) {
  return (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{ spaceId, _splat: path }}
      onClick={onClick}
      draggable={false}
      className={className}
    >
      {children}
    </Link>
  )
}

function SpaceTreeSection({
  space,
  documents,
  docs,
  isLoading,
  loadFailed,
  loadFailedMessage,
  onNavigate,
  onRefresh,
  onWidgetRefresh,
}: {
  space: SpaceView
  documents: DocumentListItem[]
  docs: DocListEntry[]
  isLoading: boolean
  loadFailed: boolean
  loadFailedMessage?: string | undefined
  onNavigate: () => void
  onRefresh: () => Promise<void>
  onWidgetRefresh: (widgetId?: string) => Promise<void>
}) {
  const spaceId = space.id
  const queryClient = useQueryClient()
  const docOrder = useMemo(() => getDocOrder(space), [space])
  const docSort = getDocSort(space)
  // Optimistic overrides: applied on drop, dropped again once the refetched
  // space settings carry the saved values (or on save failure).
  const [localOrder, setLocalOrder] = useState<string[] | null>(null)
  const [localSort, setLocalSort] = useState<DocSortMode | null>(null)
  const prefsKey = `${docSort} ${docOrder?.join("\n") ?? ""}`
  useEffect(() => {
    setLocalOrder(null)
    setLocalSort(null)
  }, [prefsKey])
  const effectiveOrder = localOrder ?? docOrder
  const effectiveSort = localSort ?? docSort

  const [drag, setDrag] = useState<{ path: string; isFolder: boolean } | null>(
    null
  )
  const [dropHint, setDropHint] = useState<DropHint | null>(null)
  const move = useMoveItem(spaceId)
  const dragPath = drag?.path ?? null
  const pendingSaveRef = useRef<string[] | null>(null)
  const saveChainRef = useRef<Promise<void>>(Promise.resolve())

  // Every document stays in its folder; a temporary one carries a clock.
  // Both the trees and the row lookups are built once per catalog read.
  const { active: fullTree, archived: archivedTree } = spaceDocumentTrees({
    documents,
    docs,
    sort: effectiveSort,
    order: effectiveOrder,
    live: true,
  })
  const layout = useSidebarLayout()
  const index = spaceDocumentIndex({ documents, docs })
  const { archivedCount, archivedPaths } = useMemo(() => {
    const archivedDocumentPaths = documents.flatMap((item) =>
      item.kind === "document" && documentListItemArchived(item)
        ? [item.path]
        : []
    )
    return {
      archivedCount: documents.filter(documentListItemArchived).length,
      archivedPaths: new Set(archivedDocumentPaths),
    }
  }, [documents])
  // Folders only: the open folder lists its documents beside the page.
  const tree = compactFolders(
    layout === "folders" ? foldersOnly(fullTree) : fullTree
  )
  const hasLooseDocuments =
    layout === "folders" &&
    fullTree.some((node) => !(node.isFolder && node.kind === "folder"))

  const canDrop = useStableCallback(
    (target: TreeNode) =>
      drag !== null &&
      target.path !== drag.path &&
      parentOf(target.path) === parentOf(drag.path) &&
      // Folders stay grouped before leaves, so cross-group drops would have no
      // visible effect. Every common document format otherwise shares ordering.
      target.isFolder === drag.isFolder
  )

  // A drop in the middle of a folder's row moves the item into that folder.
  const canDropInto = useStableCallback(
    (target: TreeNode) =>
      drag !== null &&
      target.isFolder &&
      !target.archived &&
      !pathIsAtOrBelow(target.path, drag.path) &&
      documentPathKey(parentOf(drag.path)) !== documentPathKey(target.path) &&
      (!drag.isFolder || index.folderSupports(drag.path, "move"))
  )

  const handleDropInto = useStableCallback((target: TreeNode) => {
    if (!drag) return
    const kind: MoveKind = drag.isFolder
      ? "folder"
      : index.isHtmlDocument(drag.path)
        ? "html"
        : "document"
    void move({
      kind,
      path: drag.path,
      folder: target.path,
      label: target.label,
    }).catch((error: unknown) => {
      toast.error(
        moveRefusal(
          error,
          pathInFolder(drag.path, target.path),
          drag.isFolder ? "folder" : "doc"
        ) ?? "Couldn’t move it. Try again."
      )
    })
  })

  const handleDrop = useStableCallback(() => {
    if (!dragPath || !dropHint) return
    const parent = parentOf(dragPath)
    const siblings = findSiblings(tree, parent)
    if (!siblings) return
    const moved = siblings.find((n) => n.path === dragPath)
    if (!moved || dropHint.path === dragPath) return
    const rest = siblings.filter((n) => n.path !== dragPath)
    const targetIdx = rest.findIndex((n) => n.path === dropHint.path)
    if (targetIdx === -1) return
    rest.splice(targetIdx + (dropHint.after ? 1 : 0), 0, moved)

    // A drag always lands in custom mode: the captured order is exactly the
    // display order the user just arranged, whatever mode produced it.
    // Entries not in the visible active tree (archived docs) keep their
    // original positions: walk the previous order, emitting untouched
    // entries as-is and active entries in their newly dragged sequence.
    const activeOrder = flattenTreeOrder(withSiblings(tree, parent, rest))
    const activeSet = new Set(activeOrder)
    const prevOrder = effectiveOrder ?? []
    const merged: string[] = []
    let nextActive = 0
    for (const path of prevOrder) {
      if (activeSet.has(path)) {
        if (nextActive < activeOrder.length)
          merged.push(activeOrder[nextActive++])
      } else {
        merged.push(path)
      }
    }
    while (nextActive < activeOrder.length)
      merged.push(activeOrder[nextActive++])
    const seen = new Set<string>()
    const newOrder = merged.filter((p) =>
      seen.has(p) ? false : (seen.add(p), true)
    )

    setLocalOrder(newOrder)
    setLocalSort("custom")
    // Rapid consecutive drops each carry the FULL order, so an earlier PUT
    // finishing after a later one would overwrite the final arrangement.
    // Latest-wins queue: remember only the newest pending order and chain
    // saves so at most one request is in flight.
    pendingSaveRef.current = newOrder
    saveChainRef.current = saveChainRef.current.then(async () => {
      const order = pendingSaveRef.current
      if (!order) return
      pendingSaveRef.current = null
      try {
        await updateDocOrder(spaceId, { order, sort: "custom" })
        await queryClient.invalidateQueries({
          queryKey: queryKeys.spaces,
          exact: true,
        })
      } catch (err) {
        console.error("Failed to save doc order:", err)
        toast.error("Failed to save order")
        setLocalOrder(null)
        setLocalSort(null)
      }
    })
  })

  // Stable while nothing is being dragged, so rows skip re-rendering.
  const reorder = useMemo<DocReorder>(
    () => ({
      dragPath,
      dropHint,
      canDrop,
      canDropInto,
      onDragStart: (node) =>
        setDrag({ path: node.path, isFolder: node.isFolder }),
      onDragOver: (node, after, into) => {
        setDropHint((prev) =>
          prev?.path === node.path && prev.after === after && prev.into === into
            ? prev
            : { path: node.path, after, into }
        )
      },
      onClearHint: () => setDropHint(null),
      onDrop: handleDrop,
      onDropInto: handleDropInto,
      onEnd: () => {
        setDrag(null)
        setDropHint(null)
      },
    }),
    [dragPath, dropHint, canDrop, canDropInto, handleDrop, handleDropInto]
  )
  // Use the common catalog so every archived format keeps its current row visible.
  const hasArchivedCurrent = useRouterState({
    select: (state) =>
      archivedPaths.has(
        routeDocumentPath(state.location.pathname, spaceId) ?? ""
      ),
  })
  const [archivedOpen, setArchivedOpen] = useState(hasArchivedCurrent)

  useEffect(() => {
    if (hasArchivedCurrent) {
      setArchivedOpen(true)
    }
  }, [hasArchivedCurrent])

  // Archived documents stay out of the tree unless the Space's menu shows
  // them, or one of them is open.
  const showArchived = useShowArchived(spaceId) || hasArchivedCurrent
  const hasContent =
    !isLoading &&
    (tree.length > 0 || hasLooseDocuments || (showArchived && archivedTree.length > 0))
  const rowProps = {
    spaceId,
    index,
    onNavigate,
    onRefresh,
    onWidgetRefresh,
    canEdit: space.permissions?.edit !== false,
  }
  const { data: detail } = useSpace(spaceId)
  const pins = (detail?.pins ?? []).filter((pin) => pin.status === "active")
  const currentPath = useRouterState({
    select: (state) => routeDocumentPath(state.location.pathname, spaceId),
  })
  const currentPlace = useCurrentPlace(spaceId)
  const listBeside = useListBeside(spaceId)
  // Only Folders Only marks the listed folder; otherwise the tree ignores
  // the list, so opening or closing it changes nothing here.
  const frameList = layout === "folders" ? listBeside : null
  // The compiler keeps this stable while its parts are the same.
  const revealTarget = useRevealedIn(spaceId)
  const revealedHere = revealTarget
    ? { path: revealTarget.path, seq: revealTarget.seq }
    : null
  const frame = { listBeside: frameList, fullTree, revealed: revealedHere }
  // The top of a Space reads like a folder: its first rows, then See All.
  const {
    shown: topRows,
    hidden: topHidden,
    currentHidden: topCurrentHidden,
  } = folderRows(tree, currentPlace, revealTarget?.path ?? null)
  const revealCurrent =
    !currentPath ||
    !pins.some((pin) => pin.path === currentPath)

  return (
    <TreeFrame.Provider value={frame}>
    <RevealCurrent.Provider value={revealCurrent && frameList === null}>
      {pins.length > 0 && (
        <div className="mb-2">
          <p className="px-3 py-1 text-[10px] font-semibold tracking-wider text-sidebar-foreground/40 uppercase">
            Pinned
          </p>
          <nav aria-label="Pinned" className="space-y-0.5">
            {pins.map((pin) => (
              <TreeItem
                key={pin.path}
                {...rowProps}
                node={{
                  kind: "document",
                  path: pin.path,
                  name: pin.path.split("/").at(-1) ?? pin.path,
                  label: pin.title ?? pin.path,
                  format: pin.format,
                  health: documents.find(
                    (item) => item.kind === "document" && item.path === pin.path
                  )?.health,
                  // Pins open the document itself, without unfolding its children.
                  isFolder: false,
                  children: [],
                }}
                folderArchived={false}
                rowActions={
                  <DeferredMount active>
                    <UnpinDocumentButton
                      spaceId={spaceId}
                      path={pin.path}
                      title={pin.title ?? pin.path}
                    />
                  </DeferredMount>
                }
              />
            ))}
          </nav>
          <p className="mt-2 px-3 py-1 text-[10px] font-semibold tracking-wider text-sidebar-foreground/40 uppercase">
            Docs
          </p>
        </div>
      )}
      {loadFailed ? (
        <div className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
          <p className="text-sidebar-foreground/40">
            {loadFailedMessage ?? "Couldn’t load docs"}
          </p>
          <button
            type="button"
            className="shrink-0 text-sidebar-item-foreground hover:text-sidebar-foreground"
            onClick={onRefresh}
          >
            Try again
          </button>
        </div>
      ) : hasContent ? (
        <div className="space-y-0.5">
          {/* See All lists the loose docs too, when the Space has one. */}
          {hasLooseDocuments && topHidden === 0 && (
            <FolderPlaceLink
              spaceId={spaceId}
              path=""
              items={fullTree}
              onNavigate={onNavigate}
            />
          )}
          {topRows.length > 0 && (
            <nav aria-label="Active documents" className="space-y-0.5">
              {topRows.map((node) => (
                <TreeItem
                  key={`${node.kind}:${node.isFolder ? "f" : "l"}:${node.path}`}
                  node={node}
                  {...rowProps}
                  folderArchived={false}
                  reorder={space.permissions?.edit !== false ? reorder : undefined}
                />
              ))}
              {topHidden > 0 && (
                <FolderPlaceLink
                  spaceId={spaceId}
                  path=""
                  items={fullTree}
                  onNavigate={onNavigate}
                  label="See All"
                  holdsCurrent={topCurrentHidden}
                />
              )}
            </nav>
          )}

          {showArchived && archivedTree.length > 0 && (
            <TreeSection
              label="Archived"
              icon={Archive}
              count={archivedCount}
              open={archivedOpen}
              onOpenChange={transitionOpenChange(setArchivedOpen)}
              dimmed
            >
              {archivedTree.map((node) => (
                <TreeItem
                  key={`${node.kind}:${node.isFolder ? "f" : "l"}:${node.path}`}
                  node={node}
                  {...rowProps}
                  folderArchived
                />
              ))}
            </TreeSection>
          )}
        </div>
      ) : !isLoading ? (
        <p className="px-3 py-2 text-xs text-sidebar-foreground/30">
          No docs yet
        </p>
      ) : null}
    </RevealCurrent.Provider>
    </TreeFrame.Provider>
  )
}

/**
 * Temporary and Archived: folder-like rows at the end of a Space's tree, so
 * they read as part of the Space rather than as sidebar headings. Archived
 * Spaces end the Spaces list the same way.
 */
function TreeSection({
  label,
  icon: Icon,
  count,
  open,
  onOpenChange,
  dimmed = false,
  listLabel = `${label} documents`,
  spaceRows = false,
  children,
}: {
  label: string
  icon: typeof Archive
  count: number
  /** Quiets each row inside, nested ones too, except the open and hovered rows. */
  dimmed?: boolean
  listLabel?: string
  /** Holds Spaces: its icon and name line up with the Space rows around it. */
  spaceRows?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  const ListElement = spaceRows ? "div" : "nav"
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <CollapsibleTrigger
        className={`flex min-h-10 w-full min-w-0 items-center rounded-md py-2 text-sm text-sidebar-foreground/50 transition-colors duration-180 hover:bg-sidebar-hover hover:text-sidebar-foreground sm:min-h-0 ${
          spaceRows ? "gap-2.5 pr-2 pl-2.5" : "gap-2 px-3"
        }`}
        data-tree-row
        render={<button type="button" />}
      >
        {spaceRows ? (
          <span aria-hidden className="flex size-5 shrink-0 items-center justify-center">
            <Icon className="size-4 text-sidebar-foreground/30" />
          </span>
        ) : (
          <Icon className="size-4 shrink-0 text-sidebar-foreground/30" />
        )}
        <TruncatedText text={label} />
        {!open && (
          <span className="ml-auto shrink-0 text-[11px] text-sidebar-foreground/35 tabular-nums">
            {count}
          </span>
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="collapsible-instant">
        {/* Spaces hold navigation of their own, so their list is a group. */}
        <ListElement
          role={spaceRows ? "group" : undefined}
          aria-label={listLabel}
          data-dim-rows={dimmed ? "" : undefined}
          className="ml-4 space-y-0.5 pl-2"
        >
          {children}
        </ListElement>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * Whether folders open to show the open document. Not when it already shows
 * among the Space's pins, so it doesn't take two places in the sidebar.
 */
const RevealCurrent = createContext(true)

/** A temporary document's clock, at the end of its row. */
function RowMeta({ node }: { node: TreeNode }) {
  if (!node.temporary) return null
  return <TemporaryMark archiveOn={node.temporary.archiveOn} />
}

// ── Tree Item dispatcher (doc/folder vs widget leaf) ────────

interface TreeRowProps {
  node: TreeNode
  spaceId: string
  index: SpaceDocumentIndex
  depth?: number
  onNavigate: () => void
  onRefresh: () => Promise<void>
  onWidgetRefresh: (widgetId?: string) => Promise<void>
  folderArchived: boolean
  reorder?: DocReorder
  /** Whether this person can create in the Space (false for read access). */
  canEdit: boolean
  /** Extra actions for a shortcut, before the document's usual menu. */
  rowActions?: ReactNode
}

/**
 * One tree row. Memoized with stable props, so a row re-renders only when its
 * own node, the catalog, a drag, or its relation to the route changes.
 */
const TreeItem = memo(function TreeItem(props: TreeRowProps) {
  const {
    node,
    spaceId,
    index,
    onNavigate,
    onWidgetRefresh,
    reorder,
    rowActions,
  } = props
  const view = specializedDocumentView(node)
  if (view === "html" && !node.isFolder) {
    return (
      <WidgetTreeItem
        node={node}
        spaceId={spaceId}
        onNavigate={onNavigate}
        onRefresh={onWidgetRefresh}
        reorder={reorder}
        rowActions={rowActions}
      />
    )
  }
  if (view === "doc" && !node.isFolder && index.doc(node.path, node.archived)) {
    return <DocTreeItem {...props} />
  }
  // Drawings and files have rows of their own, with every action; anything
  // else without a working view reads as a plain file.
  if (
    !node.isFolder &&
    !(
      (node.format?.id === "worktable.quickdraw" ||
        node.format?.id === "worktable.file") &&
      node.health === "supported"
    )
  ) {
    return (
      <UnavailableDocumentTreeItem
        node={node}
        spaceId={spaceId}
        onNavigate={onNavigate}
        reorder={reorder}
        rowActions={rowActions}
      />
    )
  }
  return <DocTreeItem {...props} />
})

function UnavailableDocumentTreeItem({
  node,
  spaceId,
  onNavigate,
  reorder,
  rowActions,
}: {
  node: TreeNode
  spaceId: string
  onNavigate: () => void
  reorder?: DocReorder
  rowActions?: ReactNode
}) {
  const { dragProps, dropIndicator, isDragging } = treeDragPresentation(
    node,
    reorder
  )
  // An entry without a working view reads as a plain file, whatever its format.
  const StateIcon = node.kind === "conflict" ? AlertTriangle : File
  // With a list beside the page, that list marks the open document.
  const isCurrent = useIsCurrentRoute(
    `${documentRoutePrefix(spaceId)}${node.path}`
  )
  const { listBeside } = useContext(TreeFrame)
  const isActive = isCurrent && listBeside === null
  return (
    <div
      data-tree-row
      data-tree-path={node.path}
      data-current-row={isCurrent ? "" : undefined}
      className={`group/doc relative flex items-center rounded-md transition-colors ${
        isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-hover"
      } ${isDragging ? "opacity-50" : ""}`}
      {...dragProps}
    >
      {dropIndicator}
      <Link
        to="/spaces/$spaceId/documents/$"
        params={{ spaceId, _splat: node.path }}
        onClick={onNavigate}
        draggable={false}
        className={`flex min-h-10 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-sm sm:min-h-0 ${
          isActive
            ? "font-medium text-sidebar-primary"
            : "text-sidebar-item-foreground"
        }`}
      >
        <StateIcon
          className={`size-4 shrink-0 ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/30"}`}
        />
        <TruncatedText text={node.format?.id === "worktable.file" ? node.name : node.label}>
          {node.label}
        </TruncatedText>
      </Link>
      <RowMeta node={node} />
      {rowActions && (
        <div className="shrink-0 pr-1 opacity-100 transition-opacity focus-within:opacity-100 sm:opacity-0 sm:group-hover/doc:opacity-100">
          {rowActions}
        </div>
      )}
    </div>
  )
}

// ── Doc Tree Item ────────────────────────────────────────────

function DocTreeItem({
  node,
  spaceId,
  index,
  depth = 0,
  onNavigate,
  onRefresh,
  onWidgetRefresh,
  folderArchived,
  reorder,
  canEdit,
  rowActions,
}: TreeRowProps) {
  const documentFullPath = `${documentRoutePrefix(spaceId)}${node.path}`
  // A folder auto-expands when the current route lives under it — the active
  // item may be a doc OR a widget nested inside this folder.
  const relation = useRouteRelation(documentFullPath)
  const { listBeside, revealed: revealTarget } = useContext(TreeFrame)
  // With a list beside the page, that list marks the open document.
  const isActive = relation === "self" && listBeside === null
  const containsCurrent = relation === "inside"
  const hasDocumentAtFolder = node.isFolder && node.kind !== "folder"
  const folderKey = `${spaceId}:${node.path}`
  const revealCurrent = useContext(RevealCurrent)
  const layout = useSidebarLayout()
  const currentPlace = useCurrentPlace(spaceId)
  const folderItems = useFolderItems(node.isFolder ? node.path : "\0")
  // Folders Only: a folder opens with its list beside the page.
  const folderPage = layout === "folders" && node.isFolder && !hasDocumentAtFolder
  // The folder whose list is beside the page is the place marked.
  const folderPageOpen = node.isFolder && listBeside === node.path
  // A Doc that holds files or sub-Docs opens without unfolding them, as a
  // page does; they unfold when one of them is open, or from the chevron.
  // With a list beside the page, folders open only on the way to it.
  const routeOpens =
    listBeside !== null
      ? listBeside !== node.path && pathIsAtOrBelow(listBeside, node.path)
      : (containsCurrent && revealCurrent) || (isActive && !hasDocumentAtFolder)
  const [open, setOpenStored] = useState(
    () =>
      routeOpens ||
      (node.isFolder && (rememberedOpen("folder", folderKey) ?? false))
  )
  const setOpenState = (next: boolean) => {
    if (node.isFolder) rememberOpen("folder", folderKey, next)
    setOpenStored(next)
  }
  const userCollapsedNodeRef = useRef(false)
  const isFile = node.format?.id === "worktable.file"

  // A document opened from outside the tree opens the folders down to it,
  // even ones the person folded.
  // Only a new reveal opens folders, as they render.
  const revealSeq = revealTarget?.seq
  const [handledReveal, setHandledReveal] = useState(revealSeq)
  if (revealSeq !== handledReveal) {
    setHandledReveal(revealSeq)
    if (
      revealTarget !== null &&
      node.isFolder &&
      revealTarget.path !== node.path &&
      pathIsAtOrBelow(revealTarget.path, node.path)
    ) {
      setOpenStored(true)
    }
  }

  useEffect(() => {
    if (
      node.isFolder &&
      routeOpens &&
      !open &&
      !userCollapsedNodeRef.current
    ) {
      // Like a Space, a folder opened by the route is not kept open.
      setOpenStored(true)
    }
    if (!containsCurrent && !isActive) {
      userCollapsedNodeRef.current = false
    }
  }, [containsCurrent, isActive, open, node.isFolder, routeOpens])

  const folderRowRef = useRef<HTMLDivElement>(null)
  const handleToggleNode = (nextOpen: boolean) => {
    if (!nextOpen && (containsCurrent || isActive)) {
      userCollapsedNodeRef.current = true
    }
    const root = folderRowRef.current?.parentElement
    if (!root) return setOpenState(nextOpen)
    transitionSidebar(
      root,
      () => setOpenState(nextOpen),
      () => collapsiblePanel(root)
    )
  }

  const { dragProps, dropIndicator, isDragging } = treeDragPresentation(
    node,
    reorder
  )

  // Archived folders list everything; live ones their newest few.
  const {
    shown: shownChildren,
    hidden: hiddenChildren,
    currentHidden,
  } = folderArchived
    ? { shown: node.children, hidden: 0, currentHidden: false }
    : folderRows(node.children, currentPlace, revealTarget?.path ?? null)

  if (node.isFolder) {
    return (
      <>
        <Collapsible open={open} onOpenChange={handleToggleNode}>
          <div
            ref={folderRowRef}
            data-tree-row
            data-tree-path={node.path}
            data-current-row={
              relation === "self" || folderPageOpen ? "" : undefined
            }
            className={`group/folder relative flex items-center rounded-md transition-colors duration-180 ${
              isActive || folderPageOpen ? "bg-sidebar-accent" : "hover:bg-sidebar-hover"
            } ${isDragging ? "opacity-50" : ""}`}
            {...dragProps}
          >
            {dropIndicator}
            {hasDocumentAtFolder ? (
              // A document can also own a path with descendants. It keeps its
              // own icon, which turns into a chevron on hover to fold them;
              // its name opens the document.
              <div className="flex min-h-10 min-w-0 flex-1 items-center sm:min-h-0">
                <CollapsibleTrigger
                  className="group/fold relative flex h-full shrink-0 items-center py-2 pr-1 pl-3"
                  render={
                    <button
                      type="button"
                      aria-label={open ? `Collapse ${node.label}` : `Expand ${node.label}`}
                    />
                  }
                >
                  <DocumentNodeIcon
                    node={node}
                    className={`size-4 shrink-0 transition-opacity sm:group-hover/folder:opacity-0 group-focus-visible/fold:opacity-0 ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/30"}`}
                  />
                  <ChevronRight
                    aria-hidden
                    className={`absolute left-3 size-4 text-sidebar-foreground/60 opacity-0 transition-[opacity,transform] sm:group-hover/folder:opacity-100 group-focus-visible/fold:opacity-100 ${open ? "rotate-90" : ""}`}
                  />
                </CollapsibleTrigger>
                <SpecializedDocumentLink
                  spaceId={spaceId}
                  path={node.path}
                  onClick={onNavigate}
                  className={`flex min-w-0 flex-1 items-center py-2 pr-3 pl-1 text-sm ${
                    isActive
                      ? "font-medium text-sidebar-primary"
                      : "text-sidebar-item-foreground"
                  }`}
                >
                  <TruncatedText text={node.label} />
                </SpecializedDocumentLink>
              </div>
            ) : folderPage ? (
              // Its name opens its list; its icon turns into a chevron on
              // hover to fold the folders inside.
              <div className="flex min-h-10 min-w-0 flex-1 items-center sm:min-h-0">
                {node.children.length > 0 ? (
                  <CollapsibleTrigger
                    className="group/fold relative flex h-full shrink-0 items-center py-2 pr-1 pl-3"
                    render={
                      <button
                        type="button"
                        aria-label={open ? `Collapse ${node.label}` : `Expand ${node.label}`}
                      />
                    }
                  >
                    <Folder
                      className={`size-4 shrink-0 transition-opacity sm:group-hover/folder:opacity-0 group-focus-visible/fold:opacity-0 ${folderPageOpen ? "text-sidebar-primary" : "text-primary/60"}`}
                    />
                    <ChevronRight
                      aria-hidden
                      className={`absolute left-3 size-4 text-sidebar-foreground/60 opacity-0 transition-[opacity,transform] sm:group-hover/folder:opacity-100 group-focus-visible/fold:opacity-100 ${open ? "rotate-90" : ""}`}
                    />
                  </CollapsibleTrigger>
                ) : (
                  <span className="flex shrink-0 items-center py-2 pr-1 pl-3">
                    <Folder
                      className={`size-4 shrink-0 ${folderPageOpen ? "text-sidebar-primary" : "text-primary/60"}`}
                    />
                  </span>
                )}
                <FolderOpenLink
                  spaceId={spaceId}
                  path={node.path}
                  items={folderItems}
                  onNavigate={onNavigate}
                  className={`flex min-w-0 flex-1 items-center py-2 pr-3 pl-1 text-sm ${
                    folderPageOpen
                      ? "font-medium text-sidebar-primary"
                      : "text-sidebar-item-foreground"
                  }`}
                >
                  <TruncatedText text={node.label} />
                </FolderOpenLink>
              </div>
            ) : (
              <CollapsibleTrigger
                className="flex min-h-10 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-sm text-sidebar-item-foreground sm:min-h-0"
                render={<button type="button" />}
              >
                {open ? (
                  <FolderOpen className="size-4 shrink-0 text-primary/60" />
                ) : (
                  <Folder className="size-4 shrink-0 text-primary/60" />
                )}
                <TruncatedText text={node.label} />
              </CollapsibleTrigger>
            )}
            <RowMeta node={node} />
            <div className="flex shrink-0 items-center pr-1 opacity-100 transition-opacity focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 sm:opacity-0 sm:group-hover/folder:opacity-100">
              <RowNewActions
                spaceId={spaceId}
                folder={node.path}
                label={`New in ${node.label}`}
                canCreate={canEdit}
                onCreated={onNavigate}
              >
                {(newItems) => (
                  <DocRowMenu
                    node={node}
                    spaceId={spaceId}
                    index={index}
                    folderArchived={folderArchived}
                    onRefresh={onRefresh}
                    onWidgetRefresh={onWidgetRefresh}
                    newItems={newItems}
                  />
                )}
              </RowNewActions>
            </div>
          </div>
          <CollapsibleContent className="collapsible-instant">
            <div className="ml-4 pl-2">
              {shownChildren.map((child) => (
                <TreeItem
                  key={`${child.kind}:${child.isFolder ? "f" : "l"}:${child.path}`}
                  node={child}
                  spaceId={spaceId}
                  index={index}
                  depth={depth + 1}
                  onNavigate={onNavigate}
                  onRefresh={onRefresh}
                  onWidgetRefresh={onWidgetRefresh}
                  folderArchived={folderArchived}
                  reorder={reorder}
                  canEdit={canEdit}
                />
              ))}
              {hiddenChildren > 0 && (
                <FolderPlaceLink
                  spaceId={spaceId}
                  path={node.path}
                  items={folderItems}
                  onNavigate={onNavigate}
                  label="See All"
                  holdsCurrent={currentHidden}
                />
              )}
            </div>
          </CollapsibleContent>
        </Collapsible>
      </>
    )
  }

  return (
    <>
      <div
        data-tree-row
        data-tree-path={node.path}
        data-current-row={relation === "self" ? "" : undefined}
        className={`group/doc relative flex items-center rounded-md transition-[background-color,opacity] duration-180 ${
          isActive ? "bg-sidebar-accent" : "hover:bg-sidebar-hover"
        } ${isDragging ? "opacity-50" : ""}`}
        {...dragProps}
      >
        {dropIndicator}
        <Link
          to="/spaces/$spaceId/documents/$"
          params={{ spaceId, _splat: node.path }}
          onClick={onNavigate}
          draggable={false}
          className={`flex min-h-10 min-w-0 flex-1 items-center gap-2 px-3 py-2 text-sm sm:min-h-0 ${
            isActive
              ? "font-medium text-sidebar-primary"
              : "text-sidebar-item-foreground"
          }`}
        >
          <DocumentNodeIcon
            node={node}
            className={`size-4 shrink-0 ${isActive ? "text-sidebar-primary" : "text-sidebar-foreground/30"}`}
          />
          <TruncatedText text={isFile ? node.name : node.label}>
            {node.label}
          </TruncatedText>
        </Link>
        <RowMeta node={node} />
        <div className="flex shrink-0 items-center pr-1 opacity-100 transition-opacity focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 sm:opacity-0 sm:group-hover/doc:opacity-100">
          {rowActions}
          <DocRowMenu
            node={node}
            spaceId={spaceId}
            index={index}
            folderArchived={folderArchived}
            onRefresh={onRefresh}
            onWidgetRefresh={onWidgetRefresh}
          />
        </div>
      </div>
    </>
  )
}

// ── Row menu ─────────────────────────────────────────────────

/**
 * A Doc, file or folder row's menu and the dialogs it opens, as the sidebar
 * shows it. Folder lists show the same menu on their rows.
 */
export function DocRowMenu({
  node,
  spaceId,
  index,
  folderArchived,
  onRefresh,
  onWidgetRefresh,
  newItems,
}: {
  node: TreeNode
  spaceId: string
  index: SpaceDocumentIndex
  folderArchived?: boolean
  onRefresh: () => Promise<void>
  onWidgetRefresh: (widgetId?: string) => Promise<void>
  /** Creation choices a folder's menu lists first, where it has no + of its own. */
  newItems?: ReactNode
}) {
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  const view = specializedDocumentView(node)
  const docEntry =
    view === "doc" ? index.doc(node.path, node.archived) : undefined
  const documentFullPath = `${documentRoutePrefix(spaceId)}${node.path}`
  // An HTML doc open below this folder, read when a folder action needs it.
  const openWidgetUnderNode = () => {
    const openPath = routeDocumentPath(router.state.location.pathname, spaceId)
    return openPath !== null &&
      index.isHtmlDocument(openPath) &&
      documentPathIsAtOrBelow(openPath, node.path)
      ? openPath
      : undefined
  }
  const hasDocumentAtFolder = node.isFolder && node.kind !== "folder"
  const folderMoveUnavailable =
    node.isFolder && !index.folderSupports(node.path, "move")
  const folderArchiveUnavailable =
    node.isFolder && !index.folderSupports(node.path, "archive")
  const folderDeleteUnavailable =
    node.isFolder && !index.folderSupports(node.path, "delete")
  const exactDocumentArchived = (docEntry?.archived ?? node.archived) === true
  const archived = node.isFolder ? folderArchived : exactDocumentArchived
  const [renameOpen, setRenameOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const moveThis = () => openMove({ spaceId, path: node.path })
  const filesOn = useDeploymentInfo().data?.capabilities.files ?? false
  const isFile = node.format?.id === "worktable.file"
  // Files and drawings use the common document operations; with files on,
  // Docs do too, so a Doc's folder goes with it.
  const commonOperations =
    isFile || node.format?.id === "worktable.quickdraw" || filesOn
  const noun = isFile ? "File" : "Doc"

  // A Doc's name is its title; other documents are named by their path.
  const namedByTitle =
    !node.isFolder &&
    (node.format?.id === "worktable.rich-text" ||
      node.format?.id === "worktable.markdown")
  const handleRename = async (newPath: string) => {
    const openPath = router.state.location.pathname
    // Keep an open document on screen where it now lives.
    const follow = async (renamed: Array<{ from: string; to: string }>) => {
      const worktableId = queryClient.getQueryData(
        workspaceQueryOptions().queryKey
      )?.id
      if (worktableId) {
        for (const { from, to } of renamed) {
          moveRecentOpens(worktableId, spaceId, from, to)
        }
      }
      await Promise.all([
        onRefresh(),
        ...(node.isFolder ? [onWidgetRefresh()] : []),
      ])
      if (!routeRelation(openPath, documentFullPath)) return
      const oldOpenPath = `${node.path}${openPath.slice(documentFullPath.length)}`
      const target = renamed.find((r) => r.from === oldOpenPath)?.to
      if (target && target !== oldOpenPath) {
        void navigate({
          to: "/spaces/$spaceId/documents/$",
          params: { spaceId, _splat: target },
        })
      }
    }
    try {
      // The server slugifies the target, so follow its from→to mapping rather
      // than the human-typed newPath when re-navigating an open document.
      const result = node.isFolder
        ? await moveDocumentFolder(spaceId, node.path, newPath)
        : node.format?.id === "worktable.quickdraw" || isFile
          ? await mutateDocument(spaceId, "move", node.path, newPath).then(
              (result) => ({
                renamed: [{ from: node.path, to: result.to ?? newPath }],
              })
            )
          : namedByTitle
            ? await retitleDoc(spaceId, node.path, newPath)
            : await renameDoc(spaceId, node.path, newPath, "document")
      await follow(result.renamed ?? [])
      toast.success(node.isFolder ? "Folder renamed" : `${noun} renamed`)
      return true
    } catch (error) {
      // A doc can move before setting its title fails.
      const moved =
        error instanceof HttpError &&
        Array.isArray((error.body as { renamed?: unknown } | null)?.renamed)
          ? (error.body as { renamed: Array<{ from: string; to: string }> })
              .renamed
          : []
      if (moved.length > 0) await follow(moved)
      const refused =
        hiddenNameError(error) ??
        takenNameError(error, newPath, node.isFolder ? "folder" : "doc")
      if (refused) return refused
      toast.error(
        error instanceof DrawingUnsavedError
          ? error.message
          : node.isFolder
            ? "Failed to rename folder"
            : "Failed to rename doc"
      )
      return false
    }
  }

  /** `keep`: what in a Doc's folder stays; the server decides when omitted. */
  const handleDelete = async (keep?: string[]): Promise<boolean> => {
    try {
      const openRelation = routeRelation(
        router.state.location.pathname,
        documentFullPath
      )
      const navigateAfterDelete = node.isFolder
        ? openRelation !== null
        : openRelation === "self"
      if (node.isFolder && !(filesOn && hasDocumentAtFolder)) {
        await deleteDocumentFolder(spaceId, node.path)
      } else if (commonOperations) {
        await deleteDocument(spaceId, node.path, keep)
      } else {
        await deleteDoc(spaceId, node.path)
      }
      if (navigateAfterDelete) {
        await navigate({ to: "/spaces/$spaceId", params: { spaceId } })
      }
      if (node.isFolder) {
        await Promise.all([onRefresh(), onWidgetRefresh()])
      } else {
        await onRefresh()
      }
      toast.success(
        node.isFolder && !(filesOn && hasDocumentAtFolder)
          ? "Folder deleted"
          : `${noun} deleted`
      )
      return true
    } catch (error) {
      toast.error(
        node.isFolder
          ? folderLifecycleError(error, "Couldn’t delete folder. Try again.")
          : `Couldn’t delete this ${noun.toLowerCase()}. Try again.`
      )
      return false
    }
  }

  const handleArchive = async () => {
    try {
      if (commonOperations) await mutateDocument(spaceId, "archive", node.path)
      else await archiveDoc(spaceId, node.path)
      await onRefresh()
      toast.success(`${noun} archived`)
    } catch {
      toast.error(`Failed to archive ${noun.toLowerCase()}`)
    }
  }

  const handleRestore = async () => {
    try {
      if (commonOperations) await mutateDocument(spaceId, "restore", node.path)
      else await restoreDoc(spaceId, node.path)
      await onRefresh()
      toast.success(`${noun} restored`)
    } catch {
      toast.error(`Failed to restore ${noun.toLowerCase()}`)
    }
  }

  const handleArchiveFolder = async () => {
    const openWidget = openWidgetUnderNode()
    try {
      await archiveDocumentFolder(spaceId, node.path)
      await Promise.all([onRefresh(), onWidgetRefresh(openWidget)])
      toast.success("Folder archived")
    } catch (error) {
      toast.error(folderLifecycleError(error, "Failed to archive folder"))
    }
  }

  const handleRestoreFolder = async () => {
    const openWidget = openWidgetUnderNode()
    try {
      await restoreDocumentFolder(spaceId, node.path)
      await Promise.all([onRefresh(), onWidgetRefresh(openWidget)])
      toast.success("Folder restored")
    } catch (error) {
      toast.error(folderLifecycleError(error, "Failed to restore folder"))
    }
  }

  const handleCopyMarkdown = async () => {
    try {
      const markdown = await exportDocMarkdown(spaceId, node.path)
      await copyText(markdown)
      toast.success("Copied as Markdown")
    } catch (err) {
      toast.error("Couldn’t copy this doc. Try again.")
      console.error("Failed to copy doc:", err)
    }
  }

  const handleDownload = async () => {
    try {
      await downloadDocMarkdown(spaceId, node.path)
    } catch (err) {
      toast.error("Couldn’t download this doc. Try again.")
      console.error("Failed to download doc:", err)
    }
  }

  if (node.isFolder) {
    return (
      <>
        {view === "html" ? (
          <WidgetTreeActions
            key={`${node.path}:${exactDocumentArchived ? "archived" : "active"}`}
            spaceId={spaceId}
            widgetId={node.path}
            documentName={node.label}
            archived={exactDocumentArchived}
            onRefresh={onWidgetRefresh}
            onRenameFolder={
              folderMoveUnavailable ? undefined : () => setRenameOpen(true)
            }
            onMoveFolder={
              folderMoveUnavailable || archived ? undefined : moveThis
            }
            folderArchived={folderArchived}
            onArchiveFolder={
              folderArchiveUnavailable ? undefined : handleArchiveFolder
            }
            onRestoreFolder={
              folderArchiveUnavailable ? undefined : handleRestoreFolder
            }
            onDeleteFolder={
              folderDeleteUnavailable ? undefined : () => setDeleteOpen(true)
            }
            newItems={newItems}
          />
        ) : (
          <DocContextMenuButton
            documentName={node.label}
            newItems={newItems}
            archived={archived}
            onRename={
              folderMoveUnavailable ? undefined : () => setRenameOpen(true)
            }
            onMove={folderMoveUnavailable || archived ? undefined : moveThis}
            onDelete={
              folderDeleteUnavailable ? undefined : () => setDeleteOpen(true)
            }
            onArchive={
              folderArchiveUnavailable ? undefined : handleArchiveFolder
            }
            onRestore={
              folderArchiveUnavailable ? undefined : handleRestoreFolder
            }
            onCopyMarkdown={docEntry ? handleCopyMarkdown : undefined}
            onDownload={docEntry ? handleDownload : undefined}
          />
        )}
        <DeferredMount active={renameOpen}>
          <RenameDialog
            open={renameOpen}
            onClose={() => setRenameOpen(false)}
            onRename={handleRename}
            currentPath={node.path}
            isFolder
          />
        </DeferredMount>
        <DeferredMount active={deleteOpen}>
          {/* A Doc with things under it is deleted as a Doc with its folder. */}
          <DeleteDialog
            open={deleteOpen}
            onClose={() => setDeleteOpen(false)}
            onConfirm={handleDelete}
            itemName={node.name}
            {...(filesOn && hasDocumentAtFolder
              ? { noun, uses: { spaceId, path: node.path } }
              : { isFolder: true })}
          />
        </DeferredMount>
      </>
    )
  }

  // An HTML Doc's own menu; the sidebar shows it on its row directly.
  if (view === "html") {
    return (
      <WidgetTreeActions
        key={`${node.path}:${exactDocumentArchived ? "archived" : "active"}`}
        spaceId={spaceId}
        widgetId={node.path}
        documentName={node.label}
        archived={exactDocumentArchived}
        onRefresh={onWidgetRefresh}
      />
    )
  }

  return (
    <>
      <DocContextMenuButton
        documentName={node.label}
        archived={archived}
        onRename={() => setRenameOpen(true)}
        onMove={archived ? undefined : moveThis}
        onDelete={() => setDeleteOpen(true)}
        onArchive={handleArchive}
        onRestore={handleRestore}
        onCopyMarkdown={
          node.format?.id === "worktable.quickdraw" || isFile
            ? undefined
            : handleCopyMarkdown
        }
        onDownload={
          node.format?.id === "worktable.quickdraw" || isFile
            ? undefined
            : handleDownload
        }
      />
      <DeferredMount active={renameOpen}>
        <RenameDialog
          open={renameOpen}
          onClose={() => setRenameOpen(false)}
          onRename={handleRename}
          currentPath={node.path}
          title={namedByTitle ? node.label : undefined}
          itemType={isFile ? "File" : "Doc"}
        />
      </DeferredMount>
      <DeferredMount active={deleteOpen}>
        <DeleteDialog
          open={deleteOpen}
          onClose={() => setDeleteOpen(false)}
          onConfirm={handleDelete}
          itemName={node.name}
          noun={noun}
          {...(filesOn ? { uses: { spaceId, path: node.path } } : {})}
        />
      </DeferredMount>
    </>
  )
}

// ── Main Sidebar Component ───────────────────────────────────

type ShellSection = "inbox" | "home" | "threads" | "activity" | "library" | null

function InboxLink({ active, onNavigate }: { active: boolean; onNavigate: () => void }) {
  const count = useInboxCount()
  return (
    <Link
      to="/inbox"
      onClick={onNavigate}
      className={`mx-1 mb-0.5 flex items-center gap-2.5 rounded-md px-3 py-2.5 text-sm transition-colors duration-180 ${
        active
          ? "bg-sidebar-accent font-medium text-sidebar-primary"
          : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
      }`}
    >
      <Inbox className="size-4 shrink-0" />
      <span className="flex-1">Inbox</span>
      {count ? (
        <span className="text-xs font-semibold text-primary-text tabular-nums">
          {count}
        </span>
      ) : null}
    </Link>
  )
}

function shellSection(pathname: string): ShellSection {
  if (pathname === "/inbox") return "inbox"
  if (pathname === "/") return "home"
  if (pathname.startsWith("/threads")) return "threads"
  if (pathname === "/library" || pathname.startsWith("/library/"))
    return "library"
  return pathname === "/activity" ? "activity" : null
}

type GroupDialogState =
  | { mode: "new"; spaceId?: string }
  | { mode: "rename"; group: PersonalGroup }
  | null

// ── Mobile Sidebar Overlay ───────────────────────────────────

export function MobileSidebarOverlay() {
  const { open, setOpen } = useSidebar()
  const router = useRouter()
  const navigating = useRef(false)
  useEffect(() => {
    if (!open) return
    navigating.current = false
    return router.subscribe("onBeforeNavigate", () => {
      navigating.current = true
    })
  }, [open, router])
  return (
    <Dialog.Root
      open={open}
      onOpenChangeComplete={(shown) => {
        // Keep focus in the modal until the page is interactive again.
        if (!shown && navigating.current) {
          document
            .querySelector<HTMLElement>('[data-scroll-restoration-id="main"]')
            ?.focus({ preventScroll: true })
        }
      }}
      onOpenChange={(next) => {
        if (!next) setOpen(false)
      }}
    >
      <Dialog.Portal keepMounted>
        <Dialog.Backdrop
          data-slot="mobile-navigation-backdrop"
          className="navigation-backdrop fixed inset-0 z-40 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none"
        />
        <Dialog.Popup
          aria-label="Navigation"
          data-slot="mobile-navigation-drawer"
          inert={!open}
          className="navigation-drawer fixed inset-y-0 right-0 z-50 w-[min(21rem,calc(100vw-2.5rem))] overflow-hidden transition-transform duration-200 ease-out outline-none data-ending-style:translate-x-full data-starting-style:translate-x-full motion-reduce:transition-none"
        >
          <AppSidebar />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export const AppSidebar = memo(function AppSidebar() {
  const { data: spaces, isLoading: spacesLoading } = useSpaces()
  const { navigation, update } = usePersonalNavigation()
  // Select only what the shell shows, so navigating between documents does
  // not re-render the sidebar: rows follow the route themselves.
  const section = useRouterState({
    select: (s) => shellSection(s.location.pathname),
  })
  const skillLibraries = useSkillLibrariesEnabled()
  const currentSpaceId = useRouterState({
    select: (s) => s.location.pathname.match(/^\/spaces\/([^/]+)/)?.[1] ?? null,
  })
  const { overlay: isMobile, setOpen } = useSidebar()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [newSpace, setNewSpace] = useState<{ groupId: string | null } | null>(
    null
  )
  const [groupDialog, setGroupDialog] = useState<GroupDialogState>(null)
  // Which sections are folded, remembered on this device.
  const [sectionOpen, setSectionOpen] = useState<Record<string, boolean>>({})

  // Every Space socket hears spaces_changed; keeping the first Space's socket
  // open lets the shared socket refresh the Spaces list when any Space changes.
  const firstSpaceId = spaces?.[0]?.id
  useSpaceEvents(firstSpaceId)

  const groupOf = (spaceId: string) =>
    navigation?.spaceGroups[spaceId] ?? null
  // Getting Started sits above the list while the person keeps it pinned.
  const gettingStarted = useGettingStartedShortcut(spaces)
  const activeSpaces =
    spaces?.filter(
      (space) =>
        !isSpaceArchived(space as SpaceFile) &&
        space.id !== gettingStarted?.space.id
    ) ?? []
  const archivedSpaces =
    spaces?.filter((space) => isSpaceArchived(space as SpaceFile)) ?? []
  const pinnedSpaces = navigation
    ? navigation.pins.flatMap(
        (id) => activeSpaces.find((space) => space.id === id) ?? []
      )
    : []
  const isPinned = (space: SpaceView) => pinnedSpaces.includes(space)
  const groups = navigation ? sortedGroups(navigation.groups) : []
  const [archivedSpacesOpen, setArchivedSpacesOpen] = useState(
    !!currentSpaceId &&
      archivedSpaces.some((space) => space.id === currentSpaceId)
  )

  useEffect(() => {
    if (
      currentSpaceId &&
      archivedSpaces.some((space) => space.id === currentSpaceId)
    ) {
      setArchivedSpacesOpen(true)
    }
  }, [archivedSpaces, currentSpaceId])

  // Opening a page from the sidebar's own links closes a list beside the page.
  const handleNavigateHome = () => {
    listRecent(false)
    if (isMobile) setOpen(false)
  }

  const handleCreateSpace = async (data: { name: string; icon?: string }) => {
    try {
      const { spaceId } = await createSpace(data)
      await queryClient.invalidateQueries({
        queryKey: queryKeys.spaces,
        exact: true,
      })
      navigate({ to: "/spaces/$spaceId", params: { spaceId } })
      if (isMobile) setOpen(false)
      return spaceId
    } catch (err) {
      toast.error("Failed to create space")
      console.error("Failed to create space:", err)
      return undefined
    }
  }

  const openNewGroup = useStableCallback((spaceId?: string) =>
    setGroupDialog({ mode: "new", spaceId })
  )

  const isSectionOpen = (key: string) =>
    sectionOpen[key] ?? rememberedOpen("section", key) ?? true
  const toggleSection = (key: string) => {
    const next = !isSectionOpen(key)
    rememberOpen("section", key, next)
    setSectionOpen((state) => ({ ...state, [key]: next }))
  }

  // ── Showing what opened from elsewhere ──
  // The route is watched here rather than selected, so navigating does not
  // re-render the sidebar; a reveal re-renders it once.
  const router = useRouter()
  useEffect(() => {
    noteRouteChange(router.state.location.pathname)
    return router.subscribe("onResolved", (event) =>
      noteRouteChange(event.toLocation.pathname)
    )
  }, [router])
  const reveal = useRevealed()
  const revealSeq = reveal?.seq
  // Its Space's section opens for it as it renders, without being kept
  // open. A reveal waits until its Space is in the list, as a Space made a
  // moment ago arrives after the document opens.
  const [handledReveal, setHandledReveal] = useState<number | undefined>(undefined)
  const revealSpace = reveal
    ? spaces?.find((entry) => entry.id === reveal.spaceId)
    : undefined
  if (revealSeq !== handledReveal && (reveal === null || revealSpace)) {
    setHandledReveal(revealSeq)
    const space = revealSpace
    if (space) {
      const groupId = groupOf(space.id)
      // Archived Spaces end the Spaces section, whatever their group was.
      const key = isSpaceArchived(space as SpaceFile)
        ? "spaces"
        : isPinned(space)
          ? "pinned"
          : groupId && groups.some((group) => group.id === groupId)
            ? `group:${groupId}`
            : "spaces"
      if (!isSectionOpen(key)) {
        setSectionOpen((state) => ({ ...state, [key]: true }))
      }
    }
  }
  const rootRef = useRef<HTMLDivElement>(null)
  // Scrolling the sidebar by hand wins over bringing a row into view.
  const handScrolledAt = useRef(-Infinity)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const mark = () => {
      handScrolledAt.current = performance.now()
    }
    root.addEventListener("wheel", mark, { passive: true, capture: true })
    root.addEventListener("touchmove", mark, { passive: true, capture: true })
    return () => {
      root.removeEventListener("wheel", mark, { capture: true })
      root.removeEventListener("touchmove", mark, { capture: true })
    }
  }, [])
  // Once its Space and folders have opened, the row comes into view, if it
  // is not already: centred, with a short glide. It waits for the reveal to
  // be handled, so a Space that arrives later still brings its row in.
  useEffect(() => {
    if (handledReveal === undefined) return
    let frames = 0
    let raf = 0
    const attempt = () => {
      const root = rootRef.current
      const viewport = root?.querySelector<HTMLElement>(
        '[data-slot="scroll-area-viewport"]'
      )
      const row = viewport?.querySelector<HTMLElement>("[data-current-row]")
      if (!viewport || !row) {
        // A Space shows its tree once its contents are in.
        if (++frames < 120) raf = requestAnimationFrame(attempt)
        return
      }
      if (performance.now() - handScrolledAt.current < 1200) return
      const view = viewport.getBoundingClientRect()
      const box = row.getBoundingClientRect()
      if (box.top >= view.top + 8 && box.bottom <= view.bottom - 8) return
      viewport.scrollTo({
        top: Math.max(
          0,
          viewport.scrollTop + box.top - view.top - (view.height - box.height) / 2
        ),
        behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "auto"
          : "smooth",
      })
    }
    // After the frame that opens its Space and folders.
    raf = requestAnimationFrame(attempt)
    return () => cancelAnimationFrame(raf)
  }, [handledReveal])

  const handleRemoveGroup = (group: PersonalGroup) => {
    if (!navigation) return
    const index = navigation.groups.findIndex(({ id }) => id === group.id)
    const spaceIds = Object.entries(navigation.spaceGroups).flatMap(
      ([spaceId, groupId]) => (groupId === group.id ? [spaceId] : [])
    )
    void update(removeGroup(group.id))
    toast(`${group.name} removed`, {
      action: {
        label: "Undo",
        onClick: () => void update(restoreGroup(group, index, spaceIds)),
      },
    })
  }

  const spaceRow = (space: SpaceView, key = space.id) => (
    <SpaceSection
      key={key}
      space={space}
      followRoute={!isPinned(space)}
      onNewGroup={navigation ? openNewGroup : undefined}
    />
  )

  const ungrouped = activeSpaces.filter((space) => {
    const groupId = groupOf(space.id)
    return !groupId || !groups.some((group) => group.id === groupId)
  })

  // Pinned, the person's groups and Spaces for the rest are one run of
  // sections that look alike; with no groups it is Pinned and Spaces.
  const renderSection = (
    key: string,
    label: string,
    members: SpaceView[],
    actions?: ReactNode,
    options: {
      revealActions?: boolean
      pinned?: boolean
      emptyHint?: boolean
      /** Ends the open section, after its Spaces. */
      footer?: ReactNode
    } = {}
  ) => {
    const open = isSectionOpen(key)
    return (
      <div key={key}>
        <SectionHeading
          label={label}
          count={members.length}
          open={open}
          onToggle={() => toggleSection(key)}
          actions={actions}
          revealActions={options.revealActions}
        />
        {open &&
          (members.length > 0 ? (
            <div className="space-y-0.5">
              {members.map((space) =>
                options.pinned ? (
                  <SpaceSection
                    key={`pinned:${space.id}`}
                    space={space}
                    copy="pinned"
                    onNewGroup={navigation ? openNewGroup : undefined}
                  />
                ) : (
                  spaceRow(space)
                )
              )}
            </div>
          ) : options.emptyHint === false ? null : (
            <p className="px-3 py-1 text-[11px] text-sidebar-foreground/30">
              No Spaces
            </p>
          ))}
        {open && options.footer}
      </div>
    )
  }

  return (
    // select-none: the sidebar is navigation chrome — a page-wide Cmd+A must
    // select the doc content, never the sidebar tree.
    <div
      ref={rootRef}
      data-worktable-sidebar-root
      data-perf="sidebar"
      className="flex h-full flex-col overflow-hidden bg-sidebar text-sidebar-foreground select-none"
      style={{
        paddingTop: "env(safe-area-inset-top, 0px)",
        paddingBottom: "env(safe-area-inset-bottom, 0px)",
      }}
    >
      <WorktableHeader />

      {/* Opens search, which covers every Space whatever the list shows. */}
      <div className="shrink-0 px-3 pt-1 pb-1">
        <SidebarSearchButton
          onOpen={() => {
            if (isMobile) setOpen(false)
          }}
        />
      </div>

      {/* Content */}
      <ScrollFadeArea
        fadeSize={24}
        className="min-h-0 flex-1 [&_[data-slot=scroll-area-scrollbar]]:opacity-0 [&_[data-slot=scroll-area-scrollbar]]:transition-opacity [&_[data-slot=scroll-area-scrollbar]]:duration-300 [&:hover_[data-slot=scroll-area-scrollbar]]:opacity-100"
      >
        <div className="px-2 py-3">
          {/* Home link */}
          <Link
            to="/"
            onClick={handleNavigateHome}
            data-perf="home-link"
            className={`mx-1 mb-0.5 flex items-center gap-2.5 rounded-md px-3 py-2.5 text-sm transition-colors duration-180 ${
              section === "home"
                ? "bg-sidebar-accent font-medium text-sidebar-primary"
                : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
            }`}
          >
            <LayoutDashboard className="size-4 shrink-0" />
            <span>Home</span>
          </Link>

          <InboxLink
            active={section === "inbox"}
            onNavigate={handleNavigateHome}
          />
          <Link
            to="/threads/$"
            params={{ _splat: "" }}
            search={{ location: "all" }}
            onClick={handleNavigateHome}
            data-perf="threads-link"
            className={`mx-1 flex items-center gap-2.5 rounded-md px-3 py-2.5 text-sm transition-colors duration-180 ${
              section === "threads"
                ? "bg-sidebar-accent font-medium text-sidebar-primary"
                : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
            }`}
          >
            <MessageCircle className="size-4 shrink-0" />
            <span>Threads</span>
          </Link>

          <Link
            to="/activity"
            onClick={handleNavigateHome}
            className={`mx-1 ${skillLibraries ? "" : "mb-3"} flex items-center gap-2.5 rounded-md px-3 py-2.5 text-sm transition-colors duration-180 ${
              section === "activity"
                ? "bg-sidebar-accent font-medium text-sidebar-primary"
                : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
            }`}
          >
            <History className="size-4 shrink-0" />
            <span>Activity</span>
          </Link>

          {skillLibraries && (
            <Link
              to="/library/$"
              params={{ _splat: "" }}
              onClick={handleNavigateHome}
              className={`mx-1 mb-3 flex items-center gap-2.5 rounded-md px-3 py-2.5 text-sm transition-colors duration-180 ${
                section === "library"
                  ? "bg-sidebar-accent font-medium text-sidebar-primary"
                  : "text-sidebar-item-foreground hover:bg-sidebar-hover hover:text-sidebar-foreground"
              }`}
            >
              <LibraryIcon className="size-4 shrink-0" />
              <span>Library</span>
            </Link>
          )}

          {gettingStarted && (
            <GettingStartedRow
              space={gettingStarted.space}
              progress={gettingStarted.progress}
              active={currentSpaceId === gettingStarted.space.id}
              onNavigate={() => {
                if (isMobile) setOpen(false)
              }}
            />
          )}

          <RecentSidebarSection
            open={isSectionOpen("recent")}
            onToggle={() => toggleSection("recent")}
            onNavigate={() => {
              if (isMobile) setOpen(false)
            }}
          />

          {pinnedSpaces.length > 0 &&
            renderSection("pinned", "Pinned", pinnedSpaces, undefined, {
              pinned: true,
            })}
          {groups.map((group) =>
            renderSection(
              `group:${group.id}`,
              group.name,
              activeSpaces.filter((space) => groupOf(space.id) === group.id),
              <GroupActions
                name={group.name}
                onNewSpace={() => setNewSpace({ groupId: group.id })}
                onRename={() => setGroupDialog({ mode: "rename", group })}
                onRemove={() => handleRemoveGroup(group)}
              />
            )
          )}
          {renderSection(
            "spaces",
            "Spaces",
            ungrouped,
            <>
              <NewSpaceOrGroupButton
                onNewSpace={() => setNewSpace({ groupId: null })}
                onNewGroup={navigation ? () => openNewGroup() : null}
              />
              {/* Keeps the + in the rows' + column, beside their menus. */}
              {!isMobile && <span aria-hidden className="w-6" />}
            </>,
            // The list's own empty state covers a Worktable with no Spaces.
            {
              revealActions: false,
              emptyHint: false,
              footer: archivedSpaces.length > 0 && (
                <div className="mt-0.5">
                  <TreeSection
                    label="Archived"
                    icon={Archive}
                    count={archivedSpaces.length}
                    open={archivedSpacesOpen}
                    onOpenChange={transitionOpenChange(setArchivedSpacesOpen)}
                    listLabel="Archived Spaces"
                    spaceRows
                    dimmed
                  >
                    {archivedSpaces.map((space) => spaceRow(space))}
                  </TreeSection>
                </div>
              ),
            }
          )}

          {spacesLoading && (
            <div className="flex flex-col gap-2 px-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <div
                  key={i}
                  className="h-7 animate-pulse rounded-md bg-sidebar-accent/50"
                />
              ))}
            </div>
          )}

          {spaces && spaces.length === 0 && (
            <div className="px-2 py-6 text-center">
              <p className="text-xs text-sidebar-foreground/40">
                No spaces yet
              </p>
              <p className="mt-1 text-[11px] text-sidebar-foreground/30">
                Ask your AI agent to create one
              </p>
            </div>
          )}
        </div>
      </ScrollFadeArea>

      <div
        className="flex shrink-0 flex-col gap-1 px-3 py-2.5"
        style={{
          paddingBottom: "calc(0.625rem + env(safe-area-inset-bottom, 0px))",
        }}
      >
        {mayHaveDesktopUpdates() ? (
          <Suspense fallback={null}>
            <DesktopUpdateControl />
          </Suspense>
        ) : null}
        <div className="flex items-center gap-1.5">
          <ProfileMenu />
          <SettingsButton />
        </div>
      </div>

      {/* New space dialog */}
      <DeferredMount active={newSpace !== null}>
        <NewSpaceDialog
          open={newSpace !== null}
          onClose={() => setNewSpace(null)}
          onCreate={handleCreateSpace}
          defaultGroup={newSpace?.groupId ?? null}
        />
      </DeferredMount>

      {navigation && (
        <DeferredMount active={groupDialog !== null}>
        <GroupNameDialog
          open={groupDialog !== null}
          group={groupDialog?.mode === "rename" ? groupDialog.group : undefined}
          groups={navigation.groups}
          onClose={() => setGroupDialog(null)}
          onSubmit={(name) => {
            if (!groupDialog) return
            void update(
              groupDialog.mode === "rename"
                ? renameGroup(groupDialog.group.id, name)
                : addGroup(newGroupId(), name, groupDialog.spaceId)
            )
          }}
        />
        </DeferredMount>
      )}
    </div>
  )
})
