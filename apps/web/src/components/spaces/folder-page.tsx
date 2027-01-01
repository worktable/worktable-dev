import { guestSpace } from "@/lib/guest-space"
import { Link } from "@tanstack/react-router"
import {
  ChevronLeft,
  ChevronRight,
  Folder,
  FolderOpen,
  Plus,
  SearchX,
} from "lucide-react"
import { useContext, useMemo, useState } from "react"
import type { HomeEditors } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentNodeIcon } from "@/components/document-node-icon"
import { EmptyPlace } from "@worktable/ui/components/empty-place"
import { Tracker } from "@/components/home/home-cards"
import { FileRow, FindField } from "@/components/spaces/file-rows"
import { RowMenu } from "@/components/spaces/folder-list"
import { SpaceNewMenu } from "@/components/spaces/space-new-menu"
import {
  parentFolder,
  RowMenus,
  useFolder,
  useRowMenuFrame,
} from "@/components/spaces/use-folder"
import { useDocuments } from "@/lib/documents-queries"
import { useHomeFeed } from "@/lib/home"
import {
  currentDocuments,
  editorOf,
  folderFacts,
  folderLabel,
  type FolderFacts,
} from "@/lib/space-files"
import type { TreeNode } from "@/lib/tree"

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
          newest?.updatedAt
            ? Date.parse(newest.updatedAt)
            : (node.updatedAt ?? 0)
        }
        trailing={
          (holds || menus) && (
            <>
              {holds && (
                <button
                  type="button"
                  aria-expanded={open}
                  aria-label={
                    open ? `Collapse ${node.label}` : `Expand ${node.label}`
                  }
                  onClick={() => setOpen((value) => !value)}
                  className="flex size-9 items-center justify-center rounded-md text-muted-foreground"
                >
                  <ChevronRight
                    className={cn(
                      "size-4 transition-transform",
                      open && "rotate-90"
                    )}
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
export default function NarrowFolderPage({
  spaceId,
  folder,
}: {
  spaceId: string
  folder: string
}) {
  const { label, items, loading, index, canEdit } = useFolder(spaceId, folder)
  const rowMenus = useRowMenuFrame(spaceId, index)
  const { data: documentItems } = useDocuments(spaceId)
  const { data: feed } = useHomeFeed({ spaceId }, !guestSpace)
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
      {!guestSpace && (
        <>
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
            <h1 className="flex min-w-0 items-center gap-3 font-sans text-[1.65rem] leading-tight font-semibold tracking-tight text-foreground">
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
        </>
      )}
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
            <RowMenus.Provider value={canEdit && !guestSpace ? rowMenus : null}>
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
