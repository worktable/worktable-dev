import {
  queryOptions,
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import type {
  ThreadLocation,
  ThreadReadResult,
} from "@worktable/types"
import { threadLocationKey } from "@worktable/types"
import { abandonableRead } from "./http"
import {
  listCommentRecipients,
  listThreadParticipants,
  listThreads,
  readThread,
  type ThreadListScope,
} from "./threads-api"

function scopeKey(scope: ThreadListScope): string {
  return scope.kind === "all" ? "all" : threadLocationKey(scope)
}

export const threadQueryKeys = {
  root: ["threads"] as const,
  list: (scope: ThreadListScope) =>
    ["threads", "list", scopeKey(scope)] as const,
  archivedList: (scope: ThreadListScope) =>
    ["threads", "list", scopeKey(scope), "archived"] as const,
  detail: (location: ThreadLocation, threadId: string) =>
    ["threads", "detail", threadLocationKey(location), threadId] as const,
  participants: ["threads", "participants"] as const,
  /** Who a Space's comments and threads can be sent to. */
  spaceParticipants: (spaceId: string) =>
    ["threads", "participants", "space", spaceId] as const,
  allSpaceParticipants: ["threads", "participants", "space"] as const,
  /** Who a thread at this location can address, with the location's access. */
  locationParticipants: (location: ThreadLocation) =>
    location.kind === "space"
      ? ([
          "threads",
          "participants",
          "space",
          location.spaceId,
          "threads",
        ] as const)
      : (["threads", "participants"] as const),
}

/**
 * Every list a thread at this location can be in: here and workspace-wide,
 * in the lists or in the archive. A message or a Keep or Archive choice can
 * move it from one to another.
 */
export function threadListKeys(
  location: ThreadLocation
): Array<readonly string[]> {
  const scopes: ThreadListScope[] = [{ kind: "all" }, location]
  return scopes.flatMap((scope) => [
    threadQueryKeys.list(scope),
    threadQueryKeys.archivedList(scope),
  ])
}

/**
 * The threads in lists now, or the archived ones, which are read only when
 * someone opens the Archived view.
 */
export const threadsQueryOptions = (
  scope: ThreadListScope,
  archived = false
) => {
  const queryKey: readonly string[] = archived
    ? threadQueryKeys.archivedList(scope)
    : threadQueryKeys.list(scope)
  return queryOptions({
    queryKey,
    queryFn: () => listThreads(scope, archived ? "only" : "exclude"),
    staleTime: 15_000,
  })
}

export const threadQueryOptions = (
  location: ThreadLocation,
  threadId: string
) =>
  queryOptions({
    queryKey: threadQueryKeys.detail(location, threadId),
    queryFn: (context) =>
      abandonableRead(context, (read) => readThread(location, threadId, read)),
    enabled: Boolean(threadId),
  })

/**
 * Read a thread whose link is hovered or focused, so opening it shows it at
 * once; the opened view still checks it again. Hover and focus on the same
 * link read it once.
 */
export function preloadThread(
  queryClient: QueryClient,
  location: ThreadLocation,
  threadId: string
): void {
  void queryClient.prefetchQuery({
    ...threadQueryOptions(location, threadId),
    staleTime: 10_000,
  })
}

export function useThreads(scope: ThreadListScope, archived = false) {
  return useQuery(threadsQueryOptions(scope, archived))
}

export function useThread(location: ThreadLocation, threadId: string) {
  const queryClient = useQueryClient()
  const options = threadQueryOptions(location, threadId)
  return useQuery({
    ...options,
    queryFn: (context) =>
      abandonableRead(context, (read) =>
        refreshThreadWindow(
          queryClient.getQueryData(options.queryKey),
          (before) =>
            readThread(
              location,
              threadId,
              before === undefined ? read : { before, ...read }
            )
        )
      ),
  })
}

/** Who comments in a Space can be sent to, read when a comment is written. */
export function useSpaceParticipants(spaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: threadQueryKeys.spaceParticipants(spaceId),
    queryFn: () => listCommentRecipients(spaceId),
    staleTime: 30_000,
    enabled,
  })
}

function threadParticipantsQueryOptions(location: ThreadLocation) {
  return {
    queryKey: threadQueryKeys.locationParticipants(location),
    queryFn: () => listThreadParticipants(location),
    staleTime: 30_000,
  }
}

export function useThreadParticipants(
  location: ThreadLocation = { kind: "worktable" }
) {
  return useQuery(threadParticipantsQueryOptions(location))
}

/**
 * Start reading who takes part at a location with the screen's own reads.
 * A thread shows once its people are in, so asking only when the view
 * renders put a round trip after the thread's.
 */
export function preloadThreadParticipants(
  queryClient: QueryClient,
  location: ThreadLocation
): void {
  void queryClient.prefetchQuery(threadParticipantsQueryOptions(location))
}

export function mergeThreadPage(
  current: ThreadReadResult | undefined,
  page: ThreadReadResult
): ThreadReadResult {
  if (!current) return page
  const currentFirst = current.messages[0]?.sequence
  const currentLast = current.messages.at(-1)?.sequence
  const pageFirst = page.messages[0]?.sequence
  const pageLast = page.messages.at(-1)?.sequence
  if (
    currentFirst !== undefined &&
    currentLast !== undefined &&
    pageFirst !== undefined &&
    pageLast !== undefined &&
    (pageLast < currentFirst - 1 || pageFirst > currentLast + 1)
  ) {
    return current
  }
  const messages = [...page.messages, ...current.messages]
    .filter(
      (message, index, all) =>
        all.findIndex((candidate) => candidate.id === message.id) === index
    )
    .sort((left, right) => left.sequence - right.sequence)
  const activities = [...page.activities, ...current.activities].filter(
    (activity, index, all) =>
      all.findIndex(
        (candidate) =>
          candidate.messageId === activity.messageId &&
          candidate.identityId === activity.identityId
      ) === index
  )
  const oldestCursor = messages[0]?.sequence ?? current.oldestCursor
  return {
    ...current,
    thread: { ...current.thread, messages },
    messages,
    activities,
    oldestCursor,
    hasOlder:
      oldestCursor === page.oldestCursor ? page.hasOlder : current.hasOlder,
  }
}

export async function refreshThreadWindow(
  current: ThreadReadResult | undefined,
  readPage: (before?: number) => Promise<ThreadReadResult>
): Promise<ThreadReadResult> {
  let refreshed = await readPage()
  if (!current) return refreshed
  while (refreshed.oldestCursor > current.oldestCursor && refreshed.hasOlder) {
    const previousOldest = refreshed.oldestCursor
    const page = await readPage(previousOldest)
    refreshed = mergeThreadPage(refreshed, page)
    if (refreshed.oldestCursor >= previousOldest) break
  }
  return refreshed
}
