import { useNavigate, useRouter } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "@worktable/ui/components/sonner"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { docQueryKeys } from "@/lib/docs-queries"
import { useRefreshDocumentLists } from "@/lib/lifetime"
import {
  followMove,
  moveItem,
  pathInFolder,
  type MoveKind,
} from "@/lib/move-item"
import { workspaceQueryOptions } from "@/lib/queries"
import { moveRecentOpens } from "@/lib/recent-opens"

/** The open route's document or folder path in this Space, and its kind. */
function routePlaceIn(
  pathname: string,
  spaceId: string
): { place: "documents" | "folders"; path: string } | null {
  for (const place of ["documents", "folders"] as const) {
    const prefix = `/spaces/${spaceId}/${place}/`
    if (pathname.startsWith(prefix)) {
      try {
        return { place, path: decodeURIComponent(pathname.slice(prefix.length)) }
      } catch {
        return null
      }
    }
  }
  return null
}

/**
 * Moving an item into a folder of its Space, as the Move dialog and a drop
 * on a folder both do: the lists update, an open page follows it, Recent
 * keeps up, and a toast says where it went with Undo. Throws when the
 * server refuses, so the caller can say why.
 */
export function useMoveItem(spaceId: string) {
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()
  const refreshLists = useRefreshDocumentLists(spaceId)

  const moveTo = useStableCallback(
    async (kind: MoveKind, from: string, to: string): Promise<string> => {
      const result = await moveItem(spaceId, kind, from, to)
      const worktableId = queryClient.getQueryData(
        workspaceQueryOptions().queryKey
      )?.id
      if (worktableId) moveRecentOpens(worktableId, spaceId, from, result.to)
      await Promise.all([
        refreshLists(),
        queryClient.invalidateQueries({
          queryKey: docQueryKeys.docs(spaceId),
          exact: true,
        }),
      ])
      const open = routePlaceIn(router.state.location.pathname, spaceId)
      const followed = open && followMove(open.path, from, result.to)
      if (open && followed) {
        void navigate({
          to:
            open.place === "documents"
              ? "/spaces/$spaceId/documents/$"
              : "/spaces/$spaceId/folders/$",
          params: { spaceId, _splat: followed },
          replace: true,
        })
      }
      return result.to
    }
  )

  return useStableCallback(
    async (item: {
      kind: MoveKind
      path: string
      /** The folder it goes into; "" for the top of the Space. */
      folder: string
      /** The folder's name, for the toast. */
      folderLabel: string
    }): Promise<void> => {
      const moved = await moveTo(
        item.kind,
        item.path,
        pathInFolder(item.path, item.folder)
      )
      toast.success(`Moved to ${item.folderLabel}`, {
        action: {
          label: "Undo",
          onClick: () =>
            void moveTo(item.kind, moved, item.path).then(
              () => toast.success("Moved back"),
              () => toast.error("Couldn’t move it back. Try again.")
            ),
        },
      })
    }
  )
}
