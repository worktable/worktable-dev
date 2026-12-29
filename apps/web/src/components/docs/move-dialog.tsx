import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Check, ChevronRight, Folder, FolderInput, FolderPlus } from "lucide-react"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
import { Button } from "@worktable/ui/components/button"
import { Input } from "@worktable/ui/components/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@worktable/ui/components/select"
import { TruncatedText } from "@worktable/ui/components/truncated-text"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentNodeIcon } from "@/components/document-node-icon"
import { SpaceIcon } from "@/components/spaces/space-icon"
import { useIsMobile } from "@/hooks/use-mobile"
import { useMoveItem } from "@/hooks/use-move-item"
import { useSpaceDocs } from "@/lib/docs-queries"
import { useDocuments } from "@/lib/documents-queries"
import {
  destinationFolders,
  folderSegment,
  moveRefusal,
  parentFolder,
  pathInFolder,
  type MoveKind,
  type MoveTarget,
} from "@/lib/move-item"
import { HttpError } from "@/lib/http"
import { useSpaces } from "@/lib/queries"
import { getSpaceArchiveInfo } from "@/lib/spaces"
import {
  findTreeNode,
  getDocOrder,
  getDocSort,
  spaceDocumentIndex,
  spaceDocumentTrees,
} from "@/lib/space-document-tree"
import type { DocListEntry, DocumentListItem } from "@worktable/types"

const NO_DOCUMENTS: DocumentListItem[] = []
const NO_DOCS: DocListEntry[] = []

/**
 * Move one item to another folder, in its Space or, for one Doc or file, in
 * another: the folders as the sidebar lists them, the Space's top level,
 * and a new folder made by moving into it.
 */
export function MoveDialog({
  target,
  open,
  onClose,
}: {
  target: MoveTarget
  open: boolean
  onClose: () => void
}) {
  const { spaceId, path } = target
  const isMobile = useIsMobile()
  const move = useMoveItem(spaceId)
  const { data: spaces } = useSpaces()
  const space = spaces?.find((entry) => entry.id === spaceId)
  const { data: documents } = useDocuments(spaceId)
  const { data: docs } = useSpaceDocs(spaceId)
  // Where it goes: its own Space unless the person picks another.
  const [toSpaceId, setToSpaceId] = useState(spaceId)
  const crossing = toSpaceId !== spaceId
  const toSpace = spaces?.find((entry) => entry.id === toSpaceId)
  // Another Space's folders come from its list, which the sidebar reads too.
  const { data: toDocuments, isLoading: toLoading } = useDocuments(toSpaceId)

  const { tree, node, kind } = useMemo(() => {
    const input = {
      documents: documents ?? NO_DOCUMENTS,
      docs: docs ?? NO_DOCS,
    }
    const sort = space ? getDocSort(space) : "custom"
    const order = space ? getDocOrder(space) : undefined
    const trees = spaceDocumentTrees({ ...input, sort, order, live: true })
    const index = spaceDocumentIndex(input)
    // A file a Doc shows isn't listed in the sidebar, but it can move too.
    const found = findTreeNode(
      spaceDocumentTrees({ ...input, sort, order, live: true, withEmbedded: true })
        .active,
      path
    )
    const kind: MoveKind = found?.isFolder
      ? "folder"
      : index.isHtmlDocument(path)
        ? "html"
        : "document"
    return { tree: trees.active, node: found, kind }
  }, [documents, docs, space, path])

  // The other Space's tree, by paths: its Docs' titles aren't loaded.
  const toTree = useMemo(
    () =>
      crossing
        ? spaceDocumentTrees({
            documents: toDocuments ?? NO_DOCUMENTS,
            docs: NO_DOCS,
            sort: toSpace ? getDocSort(toSpace) : "custom",
            order: toSpace ? getDocOrder(toSpace) : undefined,
            live: true,
          }).active
        : tree,
    [crossing, toDocuments, toSpace, tree]
  )
  // One Doc or file moves to another Space; a folder stays in its own.
  const spaceChoices = useMemo(
    () =>
      node && !node.isFolder
        ? (spaces ?? []).filter(
            (entry) =>
              entry.id === spaceId ||
              (entry.permissions?.edit !== false && !getSpaceArchiveInfo(entry))
          )
        : [],
    [node, spaces, spaceId]
  )

  const current = parentFolder(node?.path ?? path)
  const folders = useMemo(
    () => destinationFolders(toTree, crossing ? "\0" : path),
    [toTree, crossing, path]
  )
  const [selected, setSelected] = useState(current)
  // Folders show folded, except the way down to where the item is now.
  const [expanded, setExpanded] = useState(() => {
    const segments = current ? current.split("/") : []
    return new Set(segments.map((_, i) => segments.slice(0, i + 1).join("/")))
  })
  // A long list opens with the item's folder in view.
  const listRef = useRef<HTMLDivElement>(null)
  const found = Boolean(node)
  useEffect(() => {
    if (!found) return
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" })
  }, [found])
  const toggle = (folder: string) =>
    setExpanded((open) => {
      const next = new Set(open)
      if (!next.delete(folder)) next.add(folder)
      return next
    })
  // A new folder goes inside the one selected, named as typed.
  const [newFolder, setNewFolder] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const noun =
    node?.isFolder && node.kind === "folder"
      ? "Folder"
      : kind === "html"
        ? "HTML Doc"
        : node?.format?.id === "worktable.file"
          ? "File"
          : "Doc"
  const segment = newFolder === null ? null : folderSegment(newFolder)
  const destination =
    segment === null ? selected : segment ? (selected ? `${selected}/${segment}` : segment) : null
  const unchanged = !crossing && destination === current
  const spaceName = (crossing ? toSpace?.name : space?.name) ?? "Top Level"
  const folderLabel = (folder: string) =>
    folder === ""
      ? spaceName
      : (findTreeNode(toTree, folder)?.label ??
        newFolder?.trim() ??
        folder.split("/").at(-1) ??
        folder)

  const chooseSpace = (next: string) => {
    setToSpaceId(next)
    setNewFolder(null)
    setError(null)
    // Its own Space opens where it is; another at its top.
    const folder = next === spaceId ? current : ""
    setSelected(folder)
    const segments = folder ? folder.split("/") : []
    setExpanded(new Set(segments.map((_, i) => segments.slice(0, i + 1).join("/"))))
  }

  const choose = (folder: string) => {
    setSelected(folder)
    setError(null)
  }

  const submit = async () => {
    if (pending || destination === null || unchanged || !node) return
    setPending(true)
    try {
      await move({
        kind,
        path: node.path,
        folder: destination,
        ...(crossing ? { toSpaceId } : {}),
        label:
          crossing && destination
            ? `${folderLabel(destination)} in ${spaceName}`
            : folderLabel(destination),
      })
      onClose()
    } catch (failure) {
      setError(
        moveRefusal(
          failure,
          pathInFolder(node.path, destination),
          noun === "Folder" ? "folder" : "doc"
        ) ??
          // Another Space refuses in words a person can act on.
          (crossing &&
          failure instanceof HttpError &&
          [403, 404, 409].includes(failure.status)
            ? failure.message
            : "Couldn’t move it. Try again.")
      )
    } finally {
      setPending(false)
    }
  }

  // Each level steps in by the width of a fold button.
  const indent = (depth: number) => ({ paddingLeft: `${4 + depth * 20}px` })

  const row = (options: {
    folder: string
    depth: number
    icon: ReactNode
    label: string
    /** Whether it holds folders, and so can fold. */
    folds: boolean
  }) => {
    const isSelected = newFolder === null && selected === options.folder
    const isOpen = expanded.has(options.folder)
    return (
      <div
        key={options.folder || "\0top"}
        className={cn(
          "flex min-w-0 items-center rounded-md transition-colors duration-180",
          isSelected ? "bg-surface-selected" : "hover:bg-surface-hover"
        )}
        style={indent(options.depth)}
      >
        {options.folds ? (
          <button
            type="button"
            aria-label={isOpen ? `Collapse ${options.label}` : `Expand ${options.label}`}
            aria-expanded={isOpen}
            onClick={() => toggle(options.folder)}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
          >
            <ChevronRight
              className={cn("size-3.5 transition-transform", isOpen && "rotate-90")}
            />
          </button>
        ) : (
          <span className="size-6 shrink-0" />
        )}
        <button
          type="button"
          role="option"
          aria-selected={isSelected}
          onClick={() => choose(options.folder)}
          className={cn(
            "flex min-h-10 min-w-0 flex-1 items-center gap-2 py-2 pr-3 pl-1 text-left text-sm sm:min-h-9",
            isSelected ? "font-medium text-foreground" : "text-foreground/80"
          )}
        >
          {options.icon}
          <TruncatedText text={options.label} className="min-w-0 flex-1" />
          {isSelected && <Check className="size-4 shrink-0 text-primary" />}
        </button>
      </div>
    )
  }

  // The new folder's field sits where the folder will appear: under the one
  // selected, one step in.
  const newFolderDepth =
    selected === ""
      ? 1
      : (folders.find((folder) => folder.node.path === selected)?.depth ?? -1) + 2
  const newFolderField = (
    <div
      key="\0new"
      className="flex items-center gap-2 py-1 pr-1"
      style={{ paddingLeft: `${4 + newFolderDepth * 20 + 28}px` }}
    >
      <FolderPlus className="size-4 shrink-0 text-primary/60" />
      <Input
        aria-label="New folder name"
        placeholder="Folder name"
        value={newFolder ?? ""}
        autoFocus
        maxLength={64}
        onChange={(event) => {
          setNewFolder(event.target.value)
          setError(null)
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") void submit()
          if (event.key === "Escape") {
            // Leave the field, not the dialog.
            event.stopPropagation()
            setNewFolder(null)
          }
        }}
        className="h-9"
      />
    </div>
  )

  // A folder shows while every folder above it is unfolded.
  const holdsFolders = new Set(folders.map(({ node }) => parentFolder(node.path)))
  const shows = (path: string) => {
    const segments = path.split("/")
    return segments
      .slice(0, -1)
      .every((_, i) => expanded.has(segments.slice(0, i + 1).join("/")))
  }
  const rows: ReactNode[] = [
    row({
      folder: "",
      depth: 0,
      icon: (crossing ? toSpace : space) ? (
        <SpaceIcon space={(crossing ? toSpace : space)!} className="shrink-0" />
      ) : (
        <Folder className="size-4 shrink-0 text-primary/60" />
      ),
      label: spaceName,
      folds: false,
    }),
  ]
  if (newFolder !== null && selected === "") rows.push(newFolderField)
  for (const { node: folder, depth } of folders) {
    if (!shows(folder.path)) continue
    rows.push(
      row({
        folder: folder.path,
        depth: depth + 1,
        icon:
          folder.kind === "folder" ? (
            <Folder className="size-4 shrink-0 text-primary/60" />
          ) : (
            <DocumentNodeIcon
              node={folder}
              className="size-4 shrink-0 text-muted-foreground/60"
            />
          ),
        label: folder.label,
        folds: holdsFolders.has(folder.path),
      })
    )
    if (newFolder !== null && selected === folder.path) rows.push(newFolderField)
  }

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose()
      }}
      keyboardFriendly
    >
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-lg bg-surface-tint">
            <FolderInput className="h-5 w-5 text-primary" />
          </div>
          <ResponsiveDialogTitle>Move {noun}</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            <span className="block truncate">{node?.label ?? path}</span>
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          {spaceChoices.length > 1 && (
            <div className="mb-4 space-y-2">
              <label htmlFor="move-space" className="block text-sm font-medium">
                Space
              </label>
              <Select
                value={toSpaceId}
                onValueChange={(value) => {
                  if (typeof value === "string") chooseSpace(value)
                }}
              >
                <SelectTrigger id="move-space" className="w-full">
                  <SelectValue>
                    {(value: string) => {
                      const chosen = spaceChoices.find((entry) => entry.id === value)
                      return chosen ? (
                        <span className="flex min-w-0 items-center gap-2">
                          <SpaceIcon space={chosen} className="shrink-0" />
                          <span className="truncate">{chosen.name}</span>
                        </span>
                      ) : null
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {spaceChoices.map((entry) => (
                    <SelectItem key={entry.id} value={entry.id}>
                      <span className="flex min-w-0 items-center gap-2">
                        <SpaceIcon space={entry} className="shrink-0" />
                        <span className="truncate">{entry.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-2">
            <span id="move-folder-label" className="block text-sm font-medium">
              Folder
            </span>
            <div
              ref={listRef}
              role="listbox"
              aria-labelledby="move-folder-label"
              className="well scroll-fade max-h-72 overflow-y-auto rounded-lg p-1"
            >
              {crossing && toLoading ? (
                <p className="px-3 py-2 text-sm text-muted-foreground">Loading…</p>
              ) : (
                rows
              )}
              {newFolder === null && !(crossing && toLoading) && (
                <button
                  type="button"
                  onClick={() => {
                    setNewFolder("")
                    setError(null)
                  }}
                  className="flex min-h-10 w-full items-center gap-2 rounded-md py-2 pr-3 pl-8 text-left text-sm text-muted-foreground transition-colors duration-180 hover:bg-surface-hover hover:text-foreground sm:min-h-9"
                >
                  <FolderPlus className="size-4 shrink-0" />
                  New Folder
                </button>
              )}
            </div>
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={!node || destination === null || unchanged || pending}
            autoFocus={!isMobile && newFolder === null}
          >
            {pending ? "Moving…" : "Move"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
