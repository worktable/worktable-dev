import { useCallback } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
// Types only: the types package's schemas stay out of the app's entry bundle.
import type { PersonalNavigation } from "@worktable/types"
import type { SpaceView, WorkspaceInfo } from "./api"
import { startingNavigation, type NavigationChange } from "./navigation-changes"
import { fetchJSON, HttpError } from "./http"
import { queryKeys, useSpaces, useWorkspace } from "./queries"
import { createClientId } from "./client-id"
import { toast } from "@worktable/ui/components/sonner"

export * from "./navigation-changes"

const EMPTY_PERSONAL_NAVIGATION: PersonalNavigation = {
  revision: 0,
  groups: [],
  spaceGroups: {},
  pins: [],
}

export function newGroupId(): string {
  return createClientId("g")
}

function savedNavigation(
  workspace: WorkspaceInfo | undefined,
  spaces: readonly SpaceView[] | undefined
): PersonalNavigation | null {
  if (!workspace || workspace.navigation === undefined) return null
  if (workspace.navigation) return workspace.navigation
  return spaces ? startingNavigation(spaces) : EMPTY_PERSONAL_NAVIGATION
}

function adopt(queryClient: QueryClient, navigation: PersonalNavigation) {
  queryClient.setQueryData<WorkspaceInfo>(queryKeys.workspace, (workspace) =>
    workspace ? { ...workspace, navigation } : workspace
  )
}

function conflictNavigation(error: unknown): PersonalNavigation | null {
  if (!(error instanceof HttpError) || error.status !== 409) return null
  const body = error.body as { navigation?: PersonalNavigation } | null
  return body?.navigation ?? null
}

function put(
  revision: number,
  next: Omit<PersonalNavigation, "revision">,
  knownSpaces: readonly string[]
): Promise<PersonalNavigation> {
  // The server keeps entries for Spaces this tab can't show.
  const body = JSON.stringify({
    expectedRevision: revision,
    knownSpaces,
    ...next,
  })
  return fetchJSON<{ navigation: PersonalNavigation }>(
    "/api/profile/navigation",
    {
      method: "PUT",
      body,
      // A change made just before leaving the page still saves. Browsers
      // allow this only for small bodies, which this nearly always is.
      keepalive: body.length < 60_000,
    }
  ).then((result) => result.navigation)
}

// One tab saves one change at a time, each applied to the latest value.
let queue: Promise<unknown> = Promise.resolve()

/**
 * The person's groups and pins. `navigation` is null for anyone who has none
 * to arrange, such as an agent session. A change shows at once and is saved
 * in the background; if another device saved first, it is applied again to
 * what that device saved.
 */
export function usePersonalNavigation() {
  const queryClient = useQueryClient()
  const { data: workspace } = useWorkspace()
  const { data: spaces } = useSpaces()
  const navigation = savedNavigation(workspace, spaces)

  const update = useCallback(
    (
      change: NavigationChange,
      failure = "Couldn't save your sidebar"
    ): Promise<void> => {
      const run = async () => {
        const read = () =>
          savedNavigation(
            queryClient.getQueryData<WorkspaceInfo>(queryKeys.workspace),
            queryClient.getQueryData<SpaceView[]>(queryKeys.spaces)
          )
        const before = read()
        if (!before) return
        const known = (
          queryClient.getQueryData<SpaceView[]>(queryKeys.spaces) ?? []
        ).map((space) => space.id)
        adopt(queryClient, { ...change(before), revision: before.revision })
        try {
          adopt(queryClient, await put(before.revision, change(before), known))
          return
        } catch (error) {
          const current = conflictNavigation(error)
          if (current) {
            try {
              adopt(
                queryClient,
                await put(current.revision, change(current), known)
              )
              return
            } catch {
              // Read it again below.
            }
          }
        }
        // Read the saved arrangement again rather than guess which copy is
        // newest; another device may have saved meanwhile.
        void queryClient.invalidateQueries({
          queryKey: queryKeys.workspace,
          exact: true,
        })
        toast.error(failure)
      }
      const next = queue.then(run, run)
      queue = next.catch(() => undefined)
      return next
    },
    [queryClient]
  )

  return { navigation, update }
}

/** Another tab or device saved; read the summary again unless we already have it. */
/** The newest revision each client has already asked for. */
const requestedRevision = new WeakMap<QueryClient, number>()

export function noteNavigationChanged(
  queryClient: QueryClient,
  revision: unknown
): void {
  const workspace = queryClient.getQueryData<WorkspaceInfo>(queryKeys.workspace)
  const known = workspace?.navigation?.revision ?? 0
  if (typeof revision === "number") {
    // Each of the person's open sockets delivers the same change; one
    // refetch covers them all.
    if (revision <= Math.max(known, requestedRevision.get(queryClient) ?? 0))
      return
    requestedRevision.set(queryClient, revision)
  }
  void queryClient.invalidateQueries({
    queryKey: queryKeys.workspace,
    exact: true,
  })
}
