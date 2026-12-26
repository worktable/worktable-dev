import { describe, expect, it } from "bun:test"
import {
  InfiniteQueryObserver,
  QueryClient,
  QueryObserver,
  type QueryKey,
} from "@tanstack/react-query"
import { threadQueryKeys } from "./threads-queries"
import { docQueryKeys } from "./docs-queries"
import { documentQueryKeys } from "./documents-queries"
import { queryKeys } from "./queries"
import { recentQueryKeys } from "./lifetime"
import {
  applySpaceEvent,
  reconcileSpaceThreadQueries,
  revalidateSpaceAfterReconnect,
} from "./ws"

/** Let query fetches and their follow-ups run to completion. */
async function settle(queryClient: QueryClient) {
  for (let tick = 0; tick < 50; tick++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (queryClient.isFetching() === 0 && tick > 3) return
  }
}

/** An on-screen query with cached data that counts the reads it makes. */
function watched(
  queryClient: QueryClient,
  queryKey: QueryKey,
  data: unknown,
  read: () => Promise<unknown> = () => Promise.resolve(data)
) {
  queryClient.setQueryData(queryKey, data)
  let reads = 0
  const observer = new QueryObserver(queryClient, {
    queryKey,
    queryFn: () => {
      reads++
      return read()
    },
    staleTime: Infinity,
  })
  const unsubscribe = observer.subscribe(() => undefined)
  return {
    get reads() {
      return reads
    },
    unsubscribe,
  }
}

describe("Space WebSocket reconnect", () => {
  const spaceA = { kind: "space", spaceId: "space-a" } as const
  const spaceB = { kind: "space", spaceId: "space-b" } as const

  it("converges reconnect state after the authorized thread list refreshes", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    })
    let visibleThreads = [{ id: "thr_visible" }, { id: "thr_removed" }]
    const listObserver = new QueryObserver(queryClient, {
      queryKey: threadQueryKeys.list(spaceA),
      queryFn: () => Promise.resolve({ threads: visibleThreads }),
    })
    const unsubscribeList = listObserver.subscribe(() => undefined)
    await listObserver.refetch()
    queryClient.setQueryData(threadQueryKeys.detail(spaceA, "thr_removed"), {
      thread: { id: "thr_removed", messages: [{ body: "private" }] },
    })
    const removedObserver = new QueryObserver(queryClient, {
      queryKey: threadQueryKeys.detail(spaceA, "thr_removed"),
      queryFn: () => Promise.reject(new Error("FORBIDDEN")),
    })
    const unsubscribeRemoved = removedObserver.subscribe(() => undefined)
    await removedObserver.refetch()
    expect(removedObserver.getCurrentResult().data).toBeDefined()

    queryClient.setQueryData(threadQueryKeys.detail(spaceA, "thr_visible"), { thread: { id: "thr_visible" } })
    queryClient.setQueryData(threadQueryKeys.detail(spaceB, "thr_other_space"), { thread: { id: "thr_other_space" } })
    queryClient.setQueryData(["threads", "participants"], [{ id: "person" }])
    // Quiet long enough to have left the list, yet still there to read.
    queryClient.setQueryData(threadQueryKeys.detail(spaceA, "thr_archived"), {
      thread: {
        id: "thr_archived",
        messages: [{ createdAt: "2026-01-01T00:00:00.000Z" }],
      },
    })
    visibleThreads = [{ id: "thr_visible" }]
    await reconcileSpaceThreadQueries(queryClient, "space-a")

    expect(
      queryClient.getQueryData(threadQueryKeys.detail(spaceA, "thr_archived"))
    ).toBeDefined()

    expect(
      queryClient.getQueryData(threadQueryKeys.detail(spaceA, "thr_removed"))
    ).toBeUndefined()
    expect(removedObserver.getCurrentResult().data).toBeUndefined()
    expect(queryClient.getQueryData(threadQueryKeys.detail(spaceA, "thr_visible"))).toBeDefined()
    expect(queryClient.getQueryData(threadQueryKeys.detail(spaceB, "thr_other_space"))).toBeDefined()
    expect(queryClient.getQueryState(threadQueryKeys.detail(spaceB, "thr_other_space"))?.isInvalidated).toBe(false)
    expect(queryClient.getQueryState(["threads", "participants"])?.isInvalidated).toBe(true)
    unsubscribeRemoved()
    unsubscribeList()
  })
})

describe("Space events in the query cache", () => {
  it("refreshes exact lists for other changes, leaving open content and other Spaces alone", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const docs = watched(queryClient, docQueryKeys.docs("space-a"), [])
    const documents = watched(queryClient, documentQueryKeys.list("space-a"), [])
    const page = watched(queryClient, documentQueryKeys.page("space-a", "notes/plan"), {})
    const content = watched(
      queryClient,
      documentQueryKeys.content("space-a", "notes/plan", "rev-1"),
      {}
    )
    // A document named "references" must not answer for reference lookups.
    const namedReferences = watched(
      queryClient,
      documentQueryKeys.content("space-a", "references", "rev-1"),
      {}
    )
    const references = watched(queryClient, docQueryKeys.references("space-a", ["notes/plan"]), [])
    const space = watched(queryClient, queryKeys.space("space-a"), {})
    const otherDocs = watched(queryClient, docQueryKeys.docs("space-b"), [])

    applySpaceEvent(queryClient, "space-a", {
      type: "doc_update",
      spaceId: "space-a",
      docPath: "notes/plan",
      data: { path: "notes/plan", content: [], provenance: { source: "mcp" } },
    })
    await settle(queryClient)

    expect({
      docs: docs.reads,
      documents: documents.reads,
      page: page.reads,
      references: references.reads,
      content: content.reads,
      namedReferences: namedReferences.reads,
      space: space.reads,
      otherDocs: otherDocs.reads,
    }).toEqual({
      docs: 1,
      documents: 1,
      page: 1,
      references: 1,
      content: 0,
      namedReferences: 0,
      space: 0,
      otherDocs: 0,
    })

    // An open HTML doc reloads its frame from its page check's revision, so
    // an outside edit to it reads that check again.
    const htmlPage = watched(queryClient, documentQueryKeys.page("space-a", "plans/board"), {})
    applySpaceEvent(queryClient, "space-a", {
      type: "widget_update",
      spaceId: "space-a",
      widgetId: "plans/board",
    })
    await settle(queryClient)
    expect([htmlPage.reads, page.reads]).toEqual([1, 1])
    for (const query of [docs, documents, page, htmlPage, content, namedReferences, references, space, otherDocs]) {
      query.unsubscribe()
    }
  })

  it("joins a read in flight and follows it with one more, however many changes arrive", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const releases: Array<() => void> = []
    const docs = watched(queryClient, docQueryKeys.docs("space-burst"), [], () =>
      new Promise((resolve) => releases.push(() => resolve([])))
    )
    const change = { type: "doc_update", spaceId: "space-burst" }

    applySpaceEvent(queryClient, "space-burst", change)
    applySpaceEvent(queryClient, "space-burst", change)
    applySpaceEvent(queryClient, "space-burst", change)
    expect(docs.reads).toBe(1)

    // The first read may predate the later changes, so exactly one follows.
    releases.shift()!()
    for (let tick = 0; tick < 10 && releases.length === 0; tick++) {
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    expect(docs.reads).toBe(2)
    releases.shift()!()
    await settle(queryClient)
    expect(docs.reads).toBe(2)
    docs.unsubscribe()
  })

  it("revalidates only the reconnected Space's lists on screen", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const spaces = watched(queryClient, queryKeys.spaces, [])
    const docs = watched(queryClient, docQueryKeys.docs("space-a"), [])
    const recent = watched(queryClient, recentQueryKeys.all, { items: [] })
    const content = watched(
      queryClient,
      documentQueryKeys.content("space-a", "notes/plan", "rev-1"),
      {}
    )
    // An open HTML doc's frame follows its page check's revision.
    const page = watched(queryClient, documentQueryKeys.page("space-a", "plans/board"), {})
    const otherDocs = watched(queryClient, docQueryKeys.docs("space-b"), [])
    queryClient.setQueryData(documentQueryKeys.page("space-a", "notes/closed"), {})
    queryClient.setQueryData(
      documentQueryKeys.content("space-a", "notes/closed", "rev-1"),
      {}
    )

    revalidateSpaceAfterReconnect(queryClient, "space-a")
    await settle(queryClient)

    expect([spaces.reads, docs.reads, recent.reads, page.reads]).toEqual([1, 1, 1, 1])
    // A closed document's check reads again when it opens; content at a
    // revision never changes, open or closed.
    expect(content.reads).toBe(0)
    expect(
      queryClient.getQueryState(documentQueryKeys.page("space-a", "notes/closed"))
        ?.isInvalidated
    ).toBe(true)
    expect(
      queryClient.getQueryState(
        documentQueryKeys.content("space-a", "notes/closed", "rev-1")
      )?.isInvalidated
    ).toBe(false)
    expect(otherDocs.reads).toBe(0)
    expect(queryClient.getQueryState(docQueryKeys.docs("space-b"))?.isInvalidated).toBe(false)
    for (const query of [spaces, docs, recent, content, page, otherDocs]) query.unsubscribe()
  })

  it("patches record grids from payloads and reads only what a payload cannot settle", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const record = (id: string, data: Record<string, unknown>) => ({
      version: 1,
      kind: "record",
      id,
      collectionId: "tasks",
      createdAt: `2026-10-0${id.at(-1)}T00:00:00.000Z`,
      updatedAt: "2026-10-05T00:00:00.000Z",
      data,
    })
    const grid = (params: Record<string, unknown>, records: unknown[]) => {
      const queryKey = queryKeys.recordPages("space-r", "tasks", params)
      queryClient.setQueryData(queryKey, { pages: [{ records }], pageParams: [""] })
      let reads = 0
      const observer = new InfiniteQueryObserver(queryClient, {
        queryKey,
        queryFn: () => {
          reads++
          return Promise.resolve({ records })
        },
        initialPageParam: "",
        getNextPageParam: () => undefined,
        staleTime: Infinity,
      })
      const unsubscribe = observer.subscribe(() => undefined)
      return {
        get reads() {
          return reads
        },
        records: () =>
          (
            queryClient.getQueryData(queryKey) as {
              pages: Array<{ records: Array<{ id: string; data: Record<string, unknown> }> }>
            }
          ).pages[0]!.records,
        unsubscribe,
      }
    }
    const plain = grid({}, [record("rec_1", { title: "One" }), record("rec_2", { title: "Two" })])
    const filtered = grid({ where: { status: "open" } }, [record("rec_1", { title: "One" })])
    const counts = watched(queryClient, queryKeys.recordCollections("space-r"), [])
    // Another collection's grid showing rec_1 as a linked title.
    const linkingKey = queryKeys.recordPages("space-r", "hires", { expand: { task: true } })
    queryClient.setQueryData(linkingKey, {
      pages: [{ records: [], expanded: { tasks: { rec_1: record("rec_1", { title: "One" }) } } }],
      pageParams: [""],
    })

    applySpaceEvent(queryClient, "space-r", {
      type: "record_update",
      spaceId: "space-r",
      collectionId: "tasks",
      recordId: "rec_1",
      data: record("rec_1", { title: "One, edited" }),
    })
    await settle(queryClient)
    expect(plain.records()[0]?.data.title).toBe("One, edited")
    // The unfiltered grid needs nothing more; a filtered one may no longer match,
    // and a grid in another collection shows its old title.
    expect([plain.reads, filtered.reads, counts.reads]).toEqual([0, 1, 0])
    expect(queryClient.getQueryState(linkingKey)?.isInvalidated).toBe(true)

    applySpaceEvent(queryClient, "space-r", {
      type: "record_deleted",
      spaceId: "space-r",
      collectionId: "tasks",
      recordId: "rec_2",
    })
    await settle(queryClient)
    expect(plain.records().map((entry) => entry.id)).toEqual(["rec_1"])
    expect([plain.reads, counts.reads]).toEqual([0, 1])

    // A record no grid holds yet is read in.
    applySpaceEvent(queryClient, "space-r", {
      type: "record_update",
      spaceId: "space-r",
      collectionId: "tasks",
      recordId: "rec_3",
      data: record("rec_3", { title: "Three" }),
    })
    await settle(queryClient)
    expect([plain.reads, counts.reads]).toEqual([1, 2])
    for (const query of [plain, filtered, counts]) query.unsubscribe()
  })
})
