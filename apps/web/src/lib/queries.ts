import { infiniteQueryOptions, queryOptions, useInfiniteQuery, useQuery } from "@tanstack/react-query"
import {
  getSpaces,
  getSpace,
  getWorkspace,
  searchWorkspace,
} from "./api"
import { getWidget } from "./widgets-api"
import { SPACE_CONTENTS_GC_MS } from "./space-contents-cache"
import { abandonableRead } from "./http"
import { getRecordCollectionHealth, listRecordCollections, listRecords, queryRecords } from "./records-api"
import type { ActivityActor, FoundResult, RecordQuery } from "@worktable/types"

/** What a search asks for. */
export type SearchOptions = Parameters<typeof searchWorkspace>[0]

/** Grid-facing query params; a stable subset of RecordQuery used as a cache key. */
export interface RecordPageParams {
  search?: string
  where?: Record<string, unknown>
  orderBy?: Array<{ field: string; dir?: "asc" | "desc" }>
  includeArchived?: boolean
  expand?: RecordQuery["expand"]
}

export const queryKeys = {
  spaces: ["spaces"] as const,
  workspace: ["workspace"] as const,
  spaceSharing: (id: string) => ["space-sharing", id] as const,
  storageUpgrade: ["workspace-storage-upgrade"] as const,
  // The Worktable menu's sources; Settings refreshes both when the Cloud
  // account or Link changes.
  worktableMenu: ["worktable-menu"] as const,
  worktableMenuDesktop: ["worktable-menu", "desktop"] as const,
  space: (id: string) => ["spaces", id] as const,
  widget: (spaceId: string, widgetId: string) =>
    ["spaces", spaceId, "widgets", widgetId] as const,
  recordCollections: (spaceId: string) => ["spaces", spaceId, "records"] as const,
  records: (spaceId: string, collectionId: string) =>
    ["spaces", spaceId, "records", collectionId] as const,
  // Nested under records(...) so the WS record_update invalidation covers it.
  recordPages: (spaceId: string, collectionId: string, params: RecordPageParams) =>
    ["spaces", spaceId, "records", collectionId, "pages", params] as const,
  search: (opts: SearchOptions) => ["search", opts] as const,
}

// Every Space socket hears spaces_changed, and the sidebar keeps one open, so
// the list refreshes on change and on reconnect instead of on a timer. With no
// Space to subscribe to yet, a slow check notices the first one.
export const spacesQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.spaces,
    queryFn: getSpaces,
    staleTime: 5 * 60_000,
    refetchInterval: (query) =>
      query.state.data && query.state.data.length > 0 ? false : 60_000,
  })

export const workspaceQueryOptions = () =>
  queryOptions({
    queryKey: queryKeys.workspace,
    queryFn: getWorkspace,
    staleTime: 5 * 60_000,
  })

export const spaceQueryOptions = (spaceId: string) =>
  queryOptions({
    queryKey: queryKeys.space(spaceId),
    queryFn: () => getSpace(spaceId),
    staleTime: 2 * 60_000,
    gcTime: SPACE_CONTENTS_GC_MS,
  })

export const widgetQueryOptions = (spaceId: string, widgetId: string) =>
  queryOptions({
    queryKey: queryKeys.widget(spaceId, widgetId),
    queryFn: (context) =>
      abandonableRead(context, (read) => getWidget(spaceId, widgetId, read)),
    staleTime: 2 * 60_000,
  })

export const recordCollectionsQueryOptions = (spaceId: string) =>
  queryOptions({
    queryKey: queryKeys.recordCollections(spaceId),
    queryFn: () => listRecordCollections(spaceId),
    staleTime: 30_000,
    gcTime: SPACE_CONTENTS_GC_MS,
  })

export const recordsQueryOptions = (spaceId: string, collectionId: string) =>
  queryOptions({
    queryKey: queryKeys.records(spaceId, collectionId),
    queryFn: () => listRecords(spaceId, collectionId),
    staleTime: 30_000,
  })

// Nested under records(...) so WS record events invalidate it with the rest.
export const recordHealthQueryOptions = (spaceId: string, collectionId: string) =>
  queryOptions({
    queryKey: [...queryKeys.records(spaceId, collectionId), "health"] as const,
    queryFn: (context) =>
      abandonableRead(context, (read) =>
        getRecordCollectionHealth(spaceId, collectionId, read)
      ),
    staleTime: 30_000,
  })

const RECORD_PAGE_SIZE = 100

/** Keyset-paginated record pages for the grid. Always routes through the v2
 *  query path (orderBy array + cursor) so sort semantics match the paged records table. */
export const recordPagesQueryOptions = (
  spaceId: string,
  collectionId: string,
  params: RecordPageParams
) =>
  infiniteQueryOptions({
    queryKey: queryKeys.recordPages(spaceId, collectionId, params),
    queryFn: (context) =>
      abandonableRead(context, (read) => queryRecords(spaceId, collectionId, {
        ...(params.search?.trim() ? { search: params.search.trim() } : {}),
        ...(params.where ? { where: params.where } : {}),
        // Cursor pagination needs a total order; record id breaks ties server-side.
        orderBy: params.orderBy?.length ? params.orderBy : [{ field: "createdAt", dir: "desc" }],
        ...(params.includeArchived ? { includeArchived: true } : {}),
        ...(params.expand && Object.keys(params.expand).length > 0 ? { expand: params.expand } : {}),
        limit: RECORD_PAGE_SIZE,
        ...(context.pageParam ? { cursor: context.pageParam } : {}),
      }, read)),
    initialPageParam: "",
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    staleTime: 30_000,
  })

export const searchQueryOptions = (
  opts: SearchOptions,
  { refreshWhileIndexing = true } = {}
) =>
  queryOptions({
    queryKey: queryKeys.search(opts),
    queryFn: (context) =>
      abandonableRead(context, (read) => searchWorkspace(opts, read)),
    select: (data) => data.results,
    staleTime: 30_000,
    // The server answers from a partial index while it is still building
    // it, after a start; ask again until the answer is complete.
    refetchInterval: (query) =>
      refreshWhileIndexing && query.state.data?.indexing ? 2_000 : false,
    enabled: opts.query.trim().length > 0,
  })

export function useSpaces() {
  return useQuery(spacesQueryOptions())
}

export function useWorkspace() {
  return useQuery(workspaceQueryOptions())
}

export function useSpaceSharing(spaceId: string) {
  const summary = useWorkspace().data?.sharedSpaces
  const shared = summary?.spaces[spaceId]
  return { shared, available: summary?.available || !!shared }
}

// Who the reader is and what to call someone are read from the workspace on
// every kind of screen, so they stay here, in the part every screen loads.
/**
 * Activity uses principal ids, while a thread in the Inbox names its
 * author by participant id. Older solo activity also has unnamed owners.
 */
export function useIsSelf(): (actor: Pick<ActivityActor, "id">) => boolean {
  const { data } = useWorkspace()
  const me = data?.person
  return ({ id }) => {
    if (id === me?.activityId || id === me?.id) return true
    if (data?.teamContext || data?.sharedSpace || id.startsWith("guest:"))
      return false
    const person = data?.presentations?.[id]?.id
    return !person || person === me?.id
  }
}

/**
 * What to call an actor, by the name they have now, from the same directory
 * the avatars use: "You" for the reader; on a team, other people go by
 * their names.
 */
export function useActorName() {
  const { data } = useWorkspace()
  const isSelf = useIsSelf()
  return (actor: Pick<ActivityActor, "kind" | "id" | "name">): string => {
    const name = data?.presentations?.[actor.id]?.name ?? actor.name
    if (actor.kind === "person") return isSelf(actor) ? "You" : (name ?? "Someone")
    return name ?? (actor.kind === "agent" ? "An agent" : "Worktable")
  }
}

export function useSpace(spaceId: string) {
  return useQuery(spaceQueryOptions(spaceId))
}

export function useWidget(spaceId: string, widgetId: string) {
  return useQuery(widgetQueryOptions(spaceId, widgetId))
}

export function useRecordCollections(spaceId: string) {
  return useQuery(recordCollectionsQueryOptions(spaceId))
}

/** A collection's schema from the cached collections list, for labels such as
 *  relation chips that name records by the target's title field. */
export function useRecordCollectionSchema(spaceId: string, collectionId: string | undefined) {
  const { data } = useQuery({ ...recordCollectionsQueryOptions(spaceId), enabled: Boolean(collectionId) })
  return data?.find((collection) => collection.id === collectionId)?.schema
}

export function useRecords(spaceId: string, collectionId: string, enabled = true) {
  return useQuery({ ...recordsQueryOptions(spaceId, collectionId), enabled })
}

export function useRecordCollectionHealth(spaceId: string, collectionId: string) {
  return useQuery(recordHealthQueryOptions(spaceId, collectionId))
}

/** Group totals for the grouped grid: one aggregate query over the SAME
 *  filter scope as the pages, so header counts cover all matching records,
 *  not just loaded ones. */
export function useRecordGroups(
  spaceId: string,
  collectionId: string,
  params: RecordPageParams & { groupBy?: string }
) {
  const { groupBy, ...scope } = params
  return useQuery({
    queryKey: [...queryKeys.records(spaceId, collectionId), "groups", { ...scope, groupBy }] as const,
    queryFn: (context) =>
      abandonableRead(context, (read) => queryRecords(spaceId, collectionId, {
        ...(scope.search?.trim() ? { search: scope.search.trim() } : {}),
        ...(scope.where ? { where: scope.where } : {}),
        ...(scope.includeArchived ? { includeArchived: true } : {}),
        aggregate: {
          groupBy: groupBy ?? "",
          select: { count: { fn: "count" } },
        },
      }, read)),
    enabled: Boolean(groupBy),
    staleTime: 30_000,
  })
}

export function useRecordPages(
  spaceId: string,
  collectionId: string,
  params: RecordPageParams,
  enabled = true
) {
  return useInfiniteQuery({
    ...recordPagesQueryOptions(spaceId, collectionId, params),
    enabled,
    // Keep the current grid while a new view resolves, but never show rows
    // from a different collection (or a same-named collection in another space).
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[1] === spaceId && previousQuery.queryKey[3] === collectionId
        ? previousData
        : undefined,
  })
}

export function useSearchResults(
  opts: SearchOptions
): ReturnType<typeof useQuery<FoundResult[]>> {
  return useQuery(searchQueryOptions(opts))
}
