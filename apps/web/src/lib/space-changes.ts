import { useQueryClient } from "@tanstack/react-query"
import { useNavigate, useRouter } from "@tanstack/react-router"
import { toast } from "@worktable/ui/components/sonner"
import {
  archiveSpace,
  deleteSpace,
  restoreSpace,
  updateSpace,
  type SpaceView,
} from "./api"
import { HttpError } from "./http"
import { queryKeys } from "./queries"
import { browserTeamMemberId } from "./team-context"

// What someone can change about a Space itself, from its row in the sidebar
// and from its own page.

/**
 * Who may do what. On a team, renaming, archiving and deleting a Space affect
 * everyone, so they follow access management. Solo keeps the edit rule.
 */
export function spaceRights({ permissions }: SpaceView) {
  const team = Boolean(browserTeamMemberId())
  return {
    edit: permissions?.edit !== false,
    manageAccess: Boolean(team && permissions?.manage),
    administer: team
      ? Boolean(permissions?.manage)
      : permissions?.edit !== false,
  }
}

/** Saves a change to a Space, and shows it wherever Spaces are listed. */
export function useSpaceChanges(spaceId: string) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const router = useRouter()
  const change = async (
    save: () => Promise<unknown>,
    failed: string,
    done?: () => void
  ) => {
    try {
      await save()
      await queryClient.invalidateQueries({
        queryKey: queryKeys.spaces,
        exact: true,
      })
      done?.()
    } catch (error) {
      // A refusal to delete names what in the Space can't be deleted.
      toast.error(
        error instanceof HttpError && error.status === 409
          ? error.message
          : failed
      )
      console.error(`${failed}:`, error)
    }
  }
  return {
    change,
    rename: (name: string) =>
      change(
        () => updateSpace(spaceId, { name }),
        "Failed to rename space",
        () => toast.success("Space renamed")
      ),
    look: (look: Pick<Parameters<typeof updateSpace>[1], "icon" | "color">) =>
      change(
        () => updateSpace(spaceId, look),
        look.icon ? "Failed to change icon" : "Failed to change color"
      ),
    archive: () =>
      change(
        () => archiveSpace(spaceId),
        "Failed to archive space",
        () => toast.success("Space archived")
      ),
    restore: () =>
      change(
        () => restoreSpace(spaceId),
        "Failed to restore space",
        () => toast.success("Space restored")
      ),
    remove: () =>
      change(
        () => deleteSpace(spaceId),
        "Failed to delete space",
        () => {
          const { pathname } = router.state.location
          if (`${pathname}/`.startsWith(`/spaces/${spaceId}/`))
            void navigate({ to: "/" })
          toast.success("Space moved to trash")
        }
      ),
  }
}
