import { Link, Navigate, useParams, useRouterState } from "@tanstack/react-router"
import { ChevronLeft, ChevronRight, Folder, FolderOpen, Plus, SearchX, X } from "lucide-react"
import { EmptyPlace } from "@/components/empty-place"
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@worktable/ui/components/button"
import { TruncatedText } from "@worktable/ui/components/truncated-text"
import { cn } from "@worktable/ui/lib/utils"
import { Tracker } from "@/components/home/home-cards"
import { FileRow, FindField } from "@/components/spaces/file-rows"
import { SpaceNewMenu } from "@/components/spaces/space-new-menu"
import { DocumentNodeIcon } from "@/components/document-node-icon"
import { TemporaryMark } from "@/components/sidebar/temporary-mark"
import { useFolderColumnFits } from "@/lib/list-beside"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@worktable/ui/components/collapsible"
import { ScrollFadeArea } from "@/components/scroll-fade-area"
import { rememberedOpen, rememberOpen } from "@/lib/sidebar-open-state"
import { collapsiblePanel, transitionSidebar } from "@/lib/sidebar-transition"
import { DocRowMenu } from "@/components/app-sidebar"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { docQueryKeys, useSpaceDocs } from "@/lib/docs-queries"
import { documentQueryKeys, useDocuments } from "@/lib/documents-queries"
import { useRefreshDocumentLists } from "@/lib/lifetime"
import { queryKeys, useSpaces } from "@/lib/queries"
import {
  browseFolder,
  markTreeNavigation,
  openingDocument,
  pathIsAtOrBelow,
  routePlace,
  useSidebarLayout,
} from "@/lib/sidebar-live"
import {
  findTreeNode,
  getDocOrder,
  getDocSort,
  spaceDocumentIndex,
  spaceDocumentTrees,
  type SpaceDocumentIndex,
} from "@/lib/space-document-tree"
import { useHomeFeed } from "@/lib/home"
import {
  currentDocuments,
  editorOf,
  folderFacts,
  folderLabel,
  type FolderFacts,
} from "@/lib/space-files"
import type { TreeNode } from "@/lib/tree"
import type { DocListEntry, DocumentListItem, HomeEditors } from "@worktable/types"

const NO_DOCUMENTS: DocumentListItem[] = []
const NO_DOCS: DocListEntry[] = []

function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash === -1 ? "" : path.slice(0, slash)
}

/**
 * One folder's contents in the sidebar's order (newest first unless someone
 * ordered it), and its parent's, from the Space's cached catalog.
 */
function useFolder(spaceId: string, folder: string) {
  const { data: spaces } = useSpaces()
  const space = spaces?.find((entry) => entry.id === spaceId)
  const { data: documents, isLoading } = useDocuments(spaceId)
  const { data: docs } = useSpaceDocs(spaceId)
  const trees = spaceDocumentTrees({
    documents: documents ?? NO_DOCUMENTS,
    docs: docs ?? NO_DOCS,
    sort: space ? getDocSort(space) : "custom",
    order: space ? getDocOrder(space) : undefined,
    live: true,
    // See All lists the whole folder, the files its Docs show included.
    withEmbedded: true,
  })
  const index = spaceDocumentIndex({
    documents: documents ?? NO_DOCUMENTS,
    docs: docs ?? NO_DOCS,
  })
  return useMemo(() => {
    const childrenOf = (path: string) =>
      path ? (findTreeNode(trees.active, path)?.children ?? []) : trees.active
    const node = folder ? findTreeNode(trees.active, folder) : undefined
    return {
      label: folder
        ? (node?.label ?? folder.split("/").at(-1) ?? folder)
        : (space?.name ?? ""),
      items: childrenOf(folder),
      parentItems: folder ? childrenOf(parentFolder(folder)) : [],
      loading: isLoading,
      index,
      canEdit: space?.permissions?.edit !== false,
    }
  }, [trees.active, folder, space, isLoading, index])
}

/** What a list row's menu needs: the Space's lookups and how to refresh. */
interface RowMenuFrame {
  index: SpaceDocumentIndex
  onRefresh: () => Promise<void>
  onWidgetRefresh: (widgetId?: string) => Promise<void>
}

const RowMenus = createContext<RowMenuFrame | null>(null)

/** The lists a row's change shows in, refreshed by exact key. */
function useRowMenuFrame(spaceId: string, index: SpaceDocumentIndex): RowMenuFrame {
  const queryClient = useQueryClient()
  const refreshLists = useRefreshDocumentLists(spaceId)
  const onRefresh = useStableCallback(async () => {
    await Promise.all([
      refreshLists(),
      queryClient.invalidateQueries({
        queryKey: docQueryKeys.docs(spaceId),
        exact: true,
      }),
    ])
  })
  // An open HTML Doc shows its name and archive state from its page check.
  const onWidgetRefresh = useStableCallback(async (widgetId?: string) => {
    await Promise.all([
      onRefresh(),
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
  return useMemo(
    () => ({ index, onRefresh, onWidgetRefresh }),
    [index, onRefresh, onWidgetRefresh]
  )
}

/** A row's menu, shown on hover as in the sidebar, and always on touch. */
function RowMenu({ spaceId, node }: { spaceId: string; node: TreeNode }) {
  const frame = useContext(RowMenus)
  if (!frame) return null
  return (
    <div className="flex shrink-0 items-center pr-1 opacity-100 transition-opacity focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 sm:opacity-0 sm:group-hover/row:opacity-100">
      <DocRowMenu
        node={node}
        spaceId={spaceId}
        index={frame.index}
        onRefresh={frame.onRefresh}
        onWidgetRefresh={frame.onWidgetRefresh}
      />
    </div>
  )
}

/**
 * Opens a folder at its first document with its list beside it, in one
 * navigation. A folder of folders, or a narrow screen, opens its page.
 */
function FolderLink({
  spaceId,
  path,
  items,
  className,
  label,
  children,
}: {
  spaceId: string
  path: string
  items: readonly TreeNode[]
  className: string
  label?: string
  children: ReactNode
}) {
  const fits = useFolderColumnFits()
  const opens = fits ? openingDocument(items) : null
  // The list opened this, so the sidebar's tree holds still for it.
  const onClick = () => {
    markTreeNavigation()
    browseFolder(spaceId, path)
  }
  return opens ? (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{ spaceId, _splat: opens }}
      onClick={onClick}
      aria-label={label}
      className={className}
    >
      {children}
    </Link>
  ) : (
    <Link
      to="/spaces/$spaceId/folders/$"
      params={{ spaceId, _splat: path }}
      onClick={onClick}
      aria-label={label}
      className={className}
    >
      {children}
    </Link>
  )
}

/** One line per row, as in the sidebar. */
const rowClass =
  "flex min-h-10 w-full min-w-0 items-center gap-2 rounded-md px-3 py-2 text-left text-sm transition-colors duration-180 sm:min-h-0"

/** A row with its menu: the row's highlight takes the menu in, as in the sidebar. */
function rowFrame(active = false): string {
  return cn(
    "group/row flex min-w-0 flex-1 items-center rounded-md transition-colors duration-180",
    active ? "bg-sidebar-accent" : "hover:bg-accent"
  )
}

function DocumentRow({
  spaceId,
  node,
  active,
}: {
  spaceId: string
  node: TreeNode
  active: boolean
}) {
  return (
    <div className={rowFrame(active)}>
      <DocumentLink spaceId={spaceId} node={node} active={active} />
      <RowMenu spaceId={spaceId} node={node} />
    </div>
  )
}

function DocumentLink({
  spaceId,
  node,
  active,
}: {
  spaceId: string
  node: TreeNode
  active: boolean
}) {
  return (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{ spaceId, _splat: node.path }}
      onClick={markTreeNavigation}
      className={cn(
        rowClass,
        active
          ? "font-medium text-sidebar-primary"
          : "text-foreground/80 group-hover/row:text-foreground"
      )}
      aria-current={active ? "page" : undefined}
      data-active={active ? "" : undefined}
    >
      <DocumentNodeIcon
        node={node}
        className={cn(
          "size-4 shrink-0",
          active ? "text-sidebar-primary" : "text-muted-foreground/60"
        )}
      />
      <TruncatedText text={node.label} className="min-w-0 flex-1" />
      {node.temporary && (
        // Its hover target overhangs the row's padding, so every row is one height.
        <TemporaryMark archiveOn={node.temporary.archiveOn} className="-my-1 -mr-1.5" />
      )}
    </Link>
  )
}

/**
 * Whether a branch of the list is unfolded: as the person left it on this
 * device, and open by itself while the open document is inside it.
 */
function useBranchOpen(spaceId: string, node: TreeNode, openPath: string | null) {
  const key = `list:${spaceId}:${node.path}`
  const holdsOpen = openPath !== node.path && pathIsAtOrBelow(openPath, node.path)
  const [open, setOpenState] = useState(
    () => holdsOpen || (rememberedOpen("folder", key) ?? false)
  )
  // Following the open document is not the person's choice, so it isn't kept.
  const [followed, setFollowed] = useState(holdsOpen)
  if (holdsOpen !== followed) {
    setFollowed(holdsOpen)
    if (holdsOpen && !open) setOpenState(true)
  }
  const onOpenChange = (next: boolean, details?: { event?: Event }) => {
    const set = () => {
      rememberOpen("folder", key, next)
      setOpenState(next)
    }
    const target = details?.event?.target
    const root =
      target instanceof Element ? target.closest('[data-slot="collapsible"]') : null
    if (!root) return set()
    transitionSidebar(root, set, () => collapsiblePanel(root))
  }
  return [open, onOpenChange] as const
}

/**
 * A folder inside the list. It unfolds in place, as folders do in the
 * sidebar, and stays open on this device; it opens by itself when the
 * open document is inside it.
 */
function FolderBranch({
  spaceId,
  node,
  openPath,
}: {
  spaceId: string
  node: TreeNode
  openPath: string | null
}) {
  const [open, onOpenChange] = useBranchOpen(spaceId, node, openPath)
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className={rowFrame()}>
        <CollapsibleTrigger
          className={cn(rowClass, "text-foreground/80 group-hover/row:text-foreground")}
          render={<button type="button" aria-expanded={open} data-tree-path={node.path} />}
        >
          {open ? (
            <FolderOpen className="size-4 shrink-0 text-primary/60" />
          ) : (
            <Folder className="size-4 shrink-0 text-primary/60" />
          )}
          <TruncatedText text={node.label} className="min-w-0 flex-1" />
        </CollapsibleTrigger>
        <RowMenu spaceId={spaceId} node={node} />
      </div>
      <CollapsibleContent className="collapsible-instant">
        <div className="ml-4 pl-2">
          <FolderItems spaceId={spaceId} items={node.children} openPath={openPath} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

/**
 * A document that holds others, such as a Doc with its files: its name
 * opens it, and its chevron unfolds what it holds, as in the sidebar.
 */
function DocumentBranch({
  spaceId,
  node,
  openPath,
}: {
  spaceId: string
  node: TreeNode
  openPath: string | null
}) {
  const [open, onOpenChange] = useBranchOpen(spaceId, node, openPath)
  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className="flex min-w-0 items-center">
        <DocumentRow spaceId={spaceId} node={node} active={openPath === node.path} />
        <CollapsibleTrigger
          className="ml-0.5 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          render={
            <button
              type="button"
              aria-expanded={open}
              aria-label={open ? `Collapse ${node.label}` : `Expand ${node.label}`}
              data-tree-path={node.path}
            />
          }
        >
          <ChevronRight className={cn("size-3.5 transition-transform", open && "rotate-90")} />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent className="collapsible-instant">
        <div className="ml-4 pl-2">
          <FolderItems spaceId={spaceId} items={node.children} openPath={openPath} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

function FolderItems({
  spaceId,
  items,
  openPath,
}: {
  spaceId: string
  items: readonly TreeNode[]
  openPath: string | null
}) {
  return (
    <div className="flex flex-col gap-0.5">
      {items.map((node) =>
        node.isFolder && node.kind === "folder" ? (
          <FolderBranch
            key={`f:${node.path}`}
            spaceId={spaceId}
            node={node}
            openPath={openPath}
          />
        ) : node.isFolder && node.children.length > 0 ? (
          <DocumentBranch
            key={`d:${node.path}`}
            spaceId={spaceId}
            node={node}
            openPath={openPath}
          />
        ) : (
          <DocumentRow
            key={`l:${node.path}`}
            spaceId={spaceId}
            node={node}
            active={openPath === node.path}
          />
        )
      )}
    </div>
  )
}

/** A folder's whole list beside a page, its folders unfolding in place. */
export function FolderList({
  spaceId,
  folder,
}: {
  spaceId: string
  folder: string
}) {
  const { label, items, parentItems, loading, index, canEdit } = useFolder(
    spaceId,
    folder
  )
  const rowMenus = useRowMenuFrame(spaceId, index)
  // Outside Folders Only the list opened from See All, so it can close.
  const layout = useSidebarLayout()
  const closable = layout !== "folders"
  const openPath = useRouterState({
    select: (state) => {
      const place = routePlace(state.location.pathname, spaceId)
      return place?.kind === "document" ? place.path : null
    },
  })
  const asideRef = useRef<HTMLElement>(null)
  // Another folder starts at its top, with its open document in view; moving
  // between documents in one folder leaves the list where it was.
  useLayoutEffect(() => {
    const list = asideRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]'
    )
    if (!list) return
    list.scrollTop = 0
    list.querySelector("[data-active]")?.scrollIntoView({ block: "nearest" })
  }, [folder, loading])
  // The breadcrumb names the folder, marked as the list's; the bar keeps
  // only Up and Close.
  const header = (
    <div className="flex h-10 min-w-0 shrink-0 items-center gap-1 px-3">
      {folder && (
        <FolderLink
          spaceId={spaceId}
          path={parentFolder(folder)}
          items={parentItems}
          label="Up"
          className="-ml-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <ChevronLeft className="size-4" />
        </FolderLink>
      )}
      {closable && (
        <button
          type="button"
          aria-label="Close list"
          onClick={() => browseFolder(spaceId, null)}
          className="ml-auto flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <X className="size-4" />
        </button>
      )}
    </div>
  )
  const list = loading ? null : items.length === 0 ? (
    <p className="px-3 py-2 text-sm text-muted-foreground">Nothing here yet.</p>
  ) : (
    <nav aria-label={label} data-perf="folder-list">
      <RowMenus.Provider value={canEdit ? rowMenus : null}>
        <FolderItems spaceId={spaceId} items={items} openPath={openPath} />
      </RowMenus.Provider>
    </nav>
  )
  return (
    <aside
      ref={asideRef}
      aria-label="Folder"
      className="sticky top-0 flex h-[calc(100dvh-3rem-env(safe-area-inset-top,0px))] w-72 flex-col border-r border-border/60 bg-background"
    >
      {folder || closable ? header : <div className="h-2 shrink-0" />}
      {/* Scrolls, fades and unfolds as the sidebar does. */}
      <ScrollFadeArea
        fadeSize={24}
        className="min-h-0 flex-1 [&_[data-slot=scroll-area-scrollbar]]:opacity-0 [&_[data-slot=scroll-area-scrollbar]]:transition-opacity [&_[data-slot=scroll-area-scrollbar]]:duration-300 [&:hover_[data-slot=scroll-area-scrollbar]]:opacity-100"
      >
        <div className="px-2 pb-4">{list}</div>
      </ScrollFadeArea>
    </aside>
  )
}

/** One entry of a folder on a narrow screen; its folders have their own page. */
function NarrowRow({
  spaceId,
  node,
  facts,
  editors,
}: {
  spaceId: string
  node: TreeNode
  facts: ReadonlyMap<string, FolderFacts>
  editors: HomeEditors | undefined
}) {
  const [open, setOpen] = useState(false)
  const menus = useContext(RowMenus)
  const inside = facts.get(node.path)
  const isFolder = node.kind === "folder"
  // A document that holds others, such as a Doc with its files.
  const holds = !isFolder && node.children.length > 0
  const newest = isFolder ? inside?.newest : undefined
  return (
    <li>
      <FileRow
        spaceId={spaceId}
        path={node.path}
        name={node.label}
        icon={
          isFolder ? (
            <Folder className="size-[1.125rem] shrink-0 text-primary/60" />
          ) : (
            <DocumentNodeIcon
              node={node}
              className="size-[1.125rem] shrink-0 text-muted-foreground"
            />
          )
        }
        count={isFolder ? (inside?.count ?? 0) : undefined}
        actor={editorOf(editors, newest?.path ?? node.path)}
        at={
          newest?.updatedAt ? Date.parse(newest.updatedAt) : (node.updatedAt ?? 0)
        }
        trailing={
          (holds || menus) && (
            <>
              {holds && (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={open ? `Collapse ${node.label}` : `Expand ${node.label}`}
                  onClick={() => setOpen((value) => !value)}
                  className="flex size-9 items-center justify-center rounded-md text-muted-foreground"
                >
                  <ChevronRight
                    className={cn("size-4 transition-transform", open && "rotate-90")}
                  />
                </button>
              )}
              <RowMenu spaceId={spaceId} node={node} />
            </>
          )
        }
      />
      {open && holds && (
        <ul className="divide-y divide-border/60 border-t border-border/60 pl-7">
          {node.children.map((child) => (
            <NarrowRow
              key={`${child.kind}:${child.path}`}
              spaceId={spaceId}
              node={child}
              facts={facts}
              editors={editors}
            />
          ))}
        </ul>
      )}
    </li>
  )
}

/** Everything in a folder, at any depth, whose name has the words. */
function findNodes(nodes: readonly TreeNode[], wanted: string): TreeNode[] {
  return nodes.flatMap((node) => [
    ...(node.label.toLowerCase().includes(wanted) ? [node] : []),
    ...findNodes(node.children, wanted),
  ])
}

/** A list this short is quicker to read than to search. */
const FIND_FROM = 8

/** A folder as a page of its own, where its list has no room beside a doc. */
function NarrowFolderPage({
  spaceId,
  folder,
}: {
  spaceId: string
  folder: string
}) {
  const { label, items, loading, index, canEdit } = useFolder(spaceId, folder)
  const rowMenus = useRowMenuFrame(spaceId, index)
  const { data: documentItems } = useDocuments(spaceId)
  const { data: feed } = useHomeFeed({ spaceId })
  const facts = useMemo(
    () => folderFacts(currentDocuments(documentItems)),
    [documentItems]
  )
  const [query, setQuery] = useState("")
  const wanted = query.trim().toLowerCase()
  const shown = wanted ? findNodes(items, wanted) : items
  const place = feed?.places.find((entry) => entry.id === folder)
  const parent = parentFolder(folder)
  const upClass =
    "-ml-2 inline-flex min-h-9 max-w-full items-center gap-1 rounded-md pr-2 text-sm text-muted-foreground hover:text-foreground"
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-8 sm:py-8">
      {parent ? (
        <Link
          to="/spaces/$spaceId/folders/$"
          params={{ spaceId, _splat: parent }}
          className={upClass}
        >
          <ChevronLeft className="size-4 shrink-0" />
          <span className="min-w-0 truncate">{folderLabel(parent)}</span>
        </Link>
      ) : (
        <Link
          to="/spaces/$spaceId"
          params={{ spaceId }}
          search={{ tab: "files" }}
          className={upClass}
        >
          <ChevronLeft className="size-4 shrink-0" />
          Files
        </Link>
      )}
      <header className="mt-1 flex items-start justify-between gap-4">
        <h1 className="flex min-w-0 items-center gap-3 font-display text-[1.65rem] leading-tight font-semibold tracking-tight text-foreground">
          <FolderOpen className="size-6 shrink-0 text-primary/60" />
          <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
        </h1>
        {canEdit && (
          <SpaceNewMenu
            spaceId={spaceId}
            folder={folder}
            trigger={
              <Button size="sm" className="shrink-0">
                <Plus className="size-4" />
                New
              </Button>
            }
          />
        )}
      </header>
      {place && (
        <div className="mt-5 flex items-center justify-between gap-4 text-xs text-muted-foreground">
          <Tracker days={place.days} who={place.who} className="w-[15.5rem]" />
          Last 14 Days
        </div>
      )}
      {items.length >= FIND_FROM && (
        <div className="mt-5">
          <FindField
            label={`Find in ${label}`}
            value={query}
            onChange={setQuery}
          />
        </div>
      )}
      {!loading && (
        <nav aria-label={label} data-perf="folder-list" className="mt-3">
          {shown.length === 0 ? (
            wanted ? (
              <EmptyPlace icon={SearchX} title="Nothing found" />
            ) : (
              <EmptyPlace icon={FolderOpen} title="Nothing here yet" />
            )
          ) : (
            <RowMenus.Provider value={canEdit ? rowMenus : null}>
              <ul className="divide-y divide-border/60">
                {shown.map((node) => (
                  <NarrowRow
                    key={`${node.kind}:${node.path}`}
                    spaceId={spaceId}
                    node={node}
                    facts={facts}
                    editors={feed?.editors}
                  />
                ))}
              </ul>
            </RowMenus.Provider>
          )}
        </nav>
      )}
    </div>
  )
}

/**
 * A folder's page. On a wide screen the folder's list sits beside the page,
 * which opens its first document; a folder of folders shows only the list.
 * A narrow screen shows the list as the page.
 */
export function FolderPage({ spaceId, folder }: { spaceId: string; folder: string }) {
  const fits = useFolderColumnFits()
  const { label, items, loading } = useFolder(spaceId, folder)
  const opens = fits && !loading ? openingDocument(items) : null
  // Before the document opens, so its page keeps this list beside it, and
  // the tree holds still for this hop as it did for the press.
  useLayoutEffect(() => {
    browseFolder(spaceId, folder)
    if (opens) markTreeNavigation()
  }, [spaceId, folder, opens])
  if (fits) {
    if (loading) return null
    return opens ? (
      <Navigate
        to="/spaces/$spaceId/documents/$"
        params={{ spaceId, _splat: opens }}
        replace
      />
    ) : (
      // Only folders inside: the list beside says what is here.
      <div className="flex h-full min-h-[60vh] flex-col items-center justify-center gap-3 text-muted-foreground/70">
        <FolderOpen className="size-8 stroke-[1.5] text-primary/40" />
        <p className="text-sm">{label}</p>
      </div>
    )
  }
  return <NarrowFolderPage spaceId={spaceId} folder={folder} />
}

/** The folder route's page, for the folder its address names. */
export function FolderRoutePage() {
  const { spaceId, _splat } = useParams({ from: "/spaces/$spaceId/folders/$" })
  return <FolderPage spaceId={spaceId} folder={(_splat ?? "").replace(/\/$/, "")} />
}
