import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  THREAD_FILE_LIMIT,
  ThreadFileSchema,
  type ThreadLocation,
} from "@worktable/types"
import { toast } from "@worktable/ui/components/sonner"
import { createClientId } from "@/lib/client-id"
import { authenticatedFetch, BASE_URL, fetchJSON, HttpError } from "@/lib/http"
import { recentQueryOptions } from "@/lib/lifetime"
import { searchQueryOptions, useSpaces } from "@/lib/queries"
import { threadBase } from "@/lib/threads-api"
import type { ThreadDraftState } from "@/lib/thread-submission"
import { docToken, type DraftDoc, type DraftUpload } from "@/lib/thread-content"
import type { ThreadMentionQuery } from "@/lib/thread-mentions"

export interface ThreadDocOption {
  id: string
  name: string
  doc: { spaceId: string; path: string; spaceName?: string; formatId?: string }
}

function useDocOptions(query: string | undefined, location: ThreadLocation) {
  const { data: spaces } = useSpaces()
  const recent = useQuery({
    ...recentQueryOptions({
      sort: "updated",
      includeTemporary: false,
      limit: 30,
    }),
    enabled: query === "",
  })
  // Filter people locally on every keystroke, and search the workspace
  // only once the person pauses. Never offer results for a previous query.
  const [settled, setSettled] = useState<string>()
  useEffect(() => {
    if (!query) return
    const timer = setTimeout(() => setSettled(query), 160)
    return () => clearTimeout(timer)
  }, [query])
  const result = useQuery({
    ...searchQueryOptions(
      {
        query: settled ?? "",
        // Anything with a page of its own can be linked.
        kind: ["doc", "html", "drawing", "file"],
        maxResults: 30,
      },
      { refreshWhileIndexing: false }
    ),
    select: (page) => page,
    enabled: Boolean(query) && settled === query,
  })
  if (query === undefined) return { options: [], searching: false }
  if (query && query !== settled) return { options: [], searching: true }
  const docs = query
    ? (result.data?.results ?? []).flatMap((item) =>
        item.type === "doc" && item.path && item.documentKind !== "conflict"
          ? [
              {
                spaceId: item.spaceId,
                path: item.path,
                title: item.title,
                format: item.format,
              },
            ]
          : []
      )
    : (recent.data?.items ?? []).map(({ spaceId, document }) => ({
        spaceId,
        ...document,
      }))
  if (location.kind === "space")
    docs.sort(
      (a, b) =>
        Number(b.spaceId === location.spaceId) -
        Number(a.spaceId === location.spaceId)
    )
  const options: ThreadDocOption[] = docs
    .slice(0, 6)
    .map(({ spaceId, path, title, format }) => ({
      id: "doc-" + encodeURIComponent(spaceId + "/" + path),
      name: title,
      doc: {
        spaceId,
        path,
        formatId: format?.id,
        spaceName: spaces?.find((s) => s.id === spaceId)?.name,
      },
    }))
  return {
    options,
    searching: (query ? result : recent).isLoading,
    retrySearch:
      query && result.data?.indexing ? () => void result.refetch() : undefined,
  }
}

// Draft objects survive thread switches. A restored pending reference gets
// a new object, so it resumes once even if the original page closed mid-POST.
const resolving = new WeakSet<DraftDoc>()

type UpdateDraft = (
  update: (current: ThreadDraftState) => ThreadDraftState
) => void

export function useThreadComposerTools(
  draft: ThreadDraftState,
  location: ThreadLocation,
  update: UpdateDraft
) {
  const [search, setSearch] = useState<{ key: string; query: string }>()
  const { options, searching, retrySearch } = useDocOptions(
    search?.key === draft.key ? search.query : undefined,
    location
  )
  const uploads = draft.uploads ?? []
  const base = BASE_URL + threadBase(location) + "/uploads"
  const change = (fn: (items: DraftUpload[]) => DraftUpload[]) =>
    update((d) => ({ ...d, uploads: fn(d.uploads ?? []) }))
  const removed = useRef(new Set<string>())
  function discard(id: string) {
    void authenticatedFetch(base + "/" + id, { method: "DELETE" }).catch(
      () => {}
    )
  }
  const upload = async (item: DraftUpload) => {
    if (!item.source) return
    const patch = (fields: Partial<DraftUpload>) =>
      change((items) =>
        items.map((i) => (i.key === item.key ? { ...i, ...fields } : i))
      )
    try {
      const response = await authenticatedFetch(
        base + "?name=" + encodeURIComponent(item.name),
        { method: "PUT", body: item.source }
      )
      const data = await response.json()
      if (!response.ok) {
        patch({ error: data.error || "Upload failed." })
        return
      }
      const file = ThreadFileSchema.parse(data)
      if (removed.current.has(item.key)) discard(file.id)
      else patch({ file })
    } catch {
      patch({ error: "Upload failed." })
    } finally {
      removed.current.delete(item.key)
    }
  }
  function add(files: File[]) {
    if (files.length + uploads.length > THREAD_FILE_LIMIT) {
      toast.error(`Attach up to ${THREAD_FILE_LIMIT} files at a time.`)
      return
    }
    const selected = files.map((source) => ({
      key: createClientId("upload"),
      name: source.name || "file",
      source,
    }))
    change((items) => [...items, ...selected])
    for (const file of selected) void upload(file)
  }
  function remove(item: DraftUpload) {
    change((items) => items.filter((i) => i.key !== item.key))
    if (item.file) discard(item.file.id)
    else if (item.source && !item.error) removed.current.add(item.key)
  }
  function link(option: ThreadDocOption, mention: ThreadMentionQuery) {
    const { spaceId, path } = option.doc
    const token = docToken(option.name, draft.value)
    const value =
      draft.value.slice(0, mention.start) +
      token +
      " " +
      draft.value.slice(mention.end)
    const doc = { token, title: option.name, spaceId, path, documentId: "" }
    update((d) => ({ ...d, value, docs: [...(d.docs ?? []), doc] }))
  }
  useEffect(() => {
    async function resolve(doc: DraftDoc) {
      const { spaceId, path } = doc
      let documentId = ""
      try {
        const reference = await fetchJSON<{ documentId: string }>(
          `/api/spaces/${encodeURIComponent(spaceId)}/documents/reference?path=${encodeURIComponent(path)}`,
          { method: "POST" }
        )
        documentId = reference.documentId
      } catch {
        // A reload can cancel the request. Keep the token and its destination.
      }
      update((d) =>
        d.docs?.includes(doc)
          ? {
              ...d,
              docs: d.docs.map((item) =>
                item === doc
                  ? { ...item, documentId, failed: !documentId }
                  : item
              ),
            }
          : d
      )
    }
    for (const doc of draft.docs ?? []) {
      if (doc.documentId || doc.failed || resolving.has(doc)) continue
      resolving.add(doc)
      void resolve(doc)
    }
  }, [draft.docs, update])
  return {
    options,
    searching,
    retrySearch,
    add,
    link,
    docTokens: draft.docs?.map((doc) => doc.token),
    failedDoc: draft.docs?.find((doc) => doc.failed),
    retryDocs: () =>
      update((d) => ({
        ...d,
        docs: d.docs?.map((doc) =>
          doc.failed ? { ...doc, failed: false } : doc
        ),
      })),
    query: (query?: string) =>
      setSearch(query === undefined ? undefined : { query, key: draft.key }),
    // The failed post tells us which uploads are gone. Keep the other
    // files and any edits made while the request was in flight.
    recoverUploads(error: unknown) {
      if (!(error instanceof HttpError)) return false
      const body = error.body as { unavailableAttachmentIds?: unknown } | null
      const ids = body?.unavailableAttachmentIds
      if (
        !Array.isArray(ids) ||
        !uploads.some((item) => item.file && ids.includes(item.file.id))
      )
        return false
      change((items) =>
        items.map((item) =>
          item.file && ids.includes(item.file.id)
            ? {
                ...item,
                file: undefined,
                error: item.source
                  ? "Upload expired. Try again."
                  : "Remove this file and attach it again.",
              }
            : item
        )
      )
      return true
    },
    hasContent: uploads.length > 0 || Boolean(draft.comments?.length),
    busy:
      draft.comments?.some((comment) => !comment.text.trim()) ||
      uploads.some((i) => !i.file) ||
      draft.docs?.some((d) => !d.documentId),
    tray: uploads.length
      ? {
          uploads,
          base,
          remove,
          retry(item: DraftUpload) {
            change((items) =>
              items.map((i) => (i === item ? { ...i, error: undefined } : i))
            )
            void upload(item)
          },
        }
      : null,
  }
}
