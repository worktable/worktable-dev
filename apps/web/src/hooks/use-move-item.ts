import { useNavigate, useRouter } from "@tanstack/react-router"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { toast } from "@worktable/ui/components/sonner"
import { useStableCallback } from "@/hooks/use-stable-callback"
import { activityQueryKeys } from "@/lib/activity"
import { docQueryKeys } from "@/lib/docs-queries"
import { documentQueryKeys } from "@/lib/documents-queries"
import {
  followMove,
  moveItem,
  pathInFolder,
  type MoveKind,
} from "@/lib/move-item"
import { spaceQueryOptions, workspaceQueryOptions } from "@/lib/queries"
import { recentQueryKeys } from "@/lib/lifetime"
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

/** The lists a move changes in one Space, by exact key. */
function refreshSpaceLists(queryClient: QueryClient, spaceId: string) {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: documentQueryKeys.list(spaceId),
      exact: true,
    }),
    queryClient.invalidateQueries({
      queryKey: docQueryKeys.docs(spaceId),
      exact: true,
    }),
    // Pins report their document's status.
    queryClient.invalidateQueries({
      queryKey: spaceQueryOptions(spaceId).queryKey,
      exact: true,
    }),
  ])
}

/** "Links from 2 Docs no longer reach it." for what a move left behind. */
function linksLeftLine(count: number): string | undefined {
  if (!count) return undefined
  return count === 1
    ? "A link to it no longer reaches it."
    : `${count} links to it no longer reach it.`
}

/**
 * Moving an item into a folder, of its Space or, one Doc or file at a time,
 * of another, as the Move dialog and a drop on a folder both do: the lists
 * update, an open page follows it, Recent keeps up, and a toast says where
 * it went with Undo. Throws when the server refuses, so the caller can say
 * why.
 */
export function useMoveItem(spaceId: string) {
  const navigate = useNavigate()
  const router = useRouter()
  const queryClient = useQueryClient()

  const moveTo = useStableCallback(
    async (
      kind: MoveKind,
      from: { spaceId: string; path: string },
      to: { spaceId: string; path: string }
    ) => {
      const result = await moveItem(from.spaceId, kind, from.path, to.path, to.spaceId)
      const worktableId = queryClient.getQueryData(
        workspaceQueryOptions().queryKey
      )?.id
      if (worktableId) {
        moveRecentOpens(worktableId, from.spaceId, from.path, result.to, result.spaceId)
      }
      await Promise.all([
        refreshSpaceLists(queryClient, from.spaceId),
        ...(result.spaceId !== from.spaceId
          ? [refreshSpaceLists(queryClient, result.spaceId)]
          : []),
        queryClient.invalidateQueries({ queryKey: recentQueryKeys.all }),
        queryClient.invalidateQueries({ queryKey: ["search"] }),
        queryClient.invalidateQueries({ queryKey: activityQueryKeys.all }),
      ])
      const open = routePlaceIn(router.state.location.pathname, from.spaceId)
      const followed = open && followMove(open.path, from.path, result.to)
      if (open && followed) {
        void navigate({
          to:
            open.place === "documents"
              ? "/spaces/$spaceId/documents/$"
              : "/spaces/$spaceId/folders/$",
          params: { spaceId: result.spaceId, _splat: followed },
          replace: true,
        })
      }
      return result
    }
  )

  return useStableCallback(
    async (item: {
      kind: MoveKind
      path: string
      /** The Space it goes to; its own when left out. */
      toSpaceId?: string
      /** The folder it goes into; "" for the top of the Space. */
      folder: string
      /** Where it goes, for the toast: a folder's or a Space's name. */
      label: string
    }): Promise<void> => {
      const from = { spaceId, path: item.path }
      const moved = await moveTo(item.kind, from, {
        spaceId: item.toSpaceId ?? spaceId,
        path: pathInFolder(item.path, item.folder),
      })
      const description = linksLeftLine(moved.linksLeft ?? 0)
      toast.success(`Moved to ${item.label}`, {
        ...(description ? { description } : {}),
        action: {
          label: "Undo",
          onClick: () =>
            void moveTo(item.kind, { spaceId: moved.spaceId, path: moved.to }, from).then(
              () => toast.success("Moved back"),
              () => toast.error("Couldn’t move it back. Try again.")
            ),
        },
      })
    }
  )
}
