import { createContext, useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { DocListEntry, DocumentListItem } from "@worktable/types"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { docQueryKeys, useSpaceDocs } from "@/lib/docs-queries"
import { documentQueryKeys, useDocuments } from "@/lib/documents-queries"
import { useRefreshDocumentLists } from "@/lib/lifetime"
import { queryKeys, useSpaces } from "@/lib/queries"
import {
  findTreeNode,
  getDocOrder,
  getDocSort,
  spaceDocumentIndex,
  spaceDocumentTrees,
  type SpaceDocumentIndex,
} from "@/lib/space-document-tree"

const NO_DOCUMENTS: DocumentListItem[] = []
const NO_DOCS: DocListEntry[] = []

export function parentFolder(path: string): string {
  const slash = path.lastIndexOf("/")
  return slash === -1 ? "" : path.slice(0, slash)
}

/**
 * One folder's contents in the sidebar's order (newest first unless someone
 * ordered it), and its parent's, from the Space's cached catalog.
 */
export function useFolder(spaceId: string, folder: string) {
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

export const RowMenus = createContext<RowMenuFrame | null>(null)

/** The lists a row's change shows in, refreshed by exact key. */
export function useRowMenuFrame(
  spaceId: string,
  index: SpaceDocumentIndex
): RowMenuFrame {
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
