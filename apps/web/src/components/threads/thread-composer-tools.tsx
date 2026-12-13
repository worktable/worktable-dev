import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { FileText, Paperclip, Plus, RotateCw, X } from "lucide-react"
import {
  THREAD_FILE_LIMIT,
  ThreadFileSchema,
  type ThreadLocation,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { Spinner } from "@worktable/ui/components/spinner"
import { toast } from "@worktable/ui/components/sonner"
import { createClientId } from "@/lib/client-id"
import { authenticatedFetch, BASE_URL, fetchJSON } from "@/lib/http"
import { recentQueryOptions } from "@/lib/lifetime"
import { searchQueryOptions, useSpaces } from "@/lib/queries"
import { threadBase } from "@/lib/threads-api"
import type { ThreadDraftState } from "@/lib/thread-submission"
import { docToken, type DraftUpload } from "@/lib/thread-content"
import type { ThreadMentionQuery } from "@/lib/thread-mentions"
import {
  DocLocation,
  DocumentFormatIcon,
} from "@/components/document-format-icon"

export interface ThreadDocOption {
  id: string
  name: string
  doc: { spaceId: string; path: string; spaceName?: string; formatId?: string }
}

export function DocOption({ option }: { option: ThreadDocOption }) {
  const { path, spaceName, formatId } = option.doc
  return (
    <>
      <DocumentFormatIcon
        name={path}
        formatId={formatId}
        className="mx-1 size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{option.name}</span>
        <DocLocation
          path={path}
          spaceName={spaceName}
          className="flex truncate text-xs text-muted-foreground"
        />
      </span>
    </>
  )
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
    ...searchQueryOptions({
      query: settled ?? "",
      kind: "doc",
      maxResults: 30,
    }),
    enabled: Boolean(query) && settled === query,
    refetchInterval: false,
  })
  if (query === undefined) return { options: [], searching: false }
  if (query && query !== settled) return { options: [], searching: true }
  const docs = query
    ? (result.data ?? []).flatMap((item) =>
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
  return { options, searching: (query ? result : recent).isLoading }
}

type UpdateDraft = (
  update: (current: ThreadDraftState) => ThreadDraftState
) => void

export function useThreadComposerTools(
  draft: ThreadDraftState,
  location: ThreadLocation,
  update: UpdateDraft
) {
  const [search, setSearch] = useState<{ key: string; query: string }>()
  const { options, searching } = useDocOptions(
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
  async function link(option: ThreadDocOption, mention: ThreadMentionQuery) {
    const { spaceId, path } = option.doc
    const token = docToken(option.name, draft.value)
    const value =
      draft.value.slice(0, mention.start) +
      token +
      " " +
      draft.value.slice(mention.end)
    const doc = { token, title: option.name, spaceId, path, documentId: "" }
    update((d) => ({ ...d, value, docs: [...(d.docs ?? []), doc] }))
    try {
      const { documentId } = await fetchJSON<{ documentId: string }>(
        `/api/spaces/${encodeURIComponent(spaceId)}/documents/reference?path=${encodeURIComponent(path)}`,
        { method: "POST" }
      )
      update((d) => ({
        ...d,
        docs: d.docs?.map((item) =>
          item === doc ? { ...item, documentId } : item
        ),
      }))
    } catch {
      update((d) => ({
        ...d,
        docs: d.docs?.filter((item) => item !== doc),
        value: d.value.replace(token, option.name.replaceAll("@", "＠")),
      }))
      toast.error("Couldn’t link this Doc. Its name was kept as text.")
    }
  }
  return {
    options,
    searching,
    add,
    link,
    docTokens: draft.docs?.map((doc) => doc.token),
    query: (query?: string) =>
      setSearch(query === undefined ? undefined : { query, key: draft.key }),
    hasFiles: uploads.length > 0,
    busy:
      uploads.some((i) => !i.file) || draft.docs?.some((d) => !d.documentId),
    tray: uploads.length ? (
      <div className="flex max-h-40 flex-wrap gap-1.5 overflow-auto px-3 pt-3">
        {uploads.map((item) => (
          <div
            key={item.key}
            className="flex max-w-full items-center gap-2 rounded-lg bg-surface-inset px-2 py-1 text-xs"
          >
            <Thumbnail item={item} />
            <div className="min-w-0">
              <p className="max-w-44 truncate">{item.name}</p>
              {item.error && (
                <p role="alert" className="text-destructive">
                  {item.error}
                </p>
              )}
            </div>
            {!item.file && !item.error && <Spinner aria-label="Uploading" />}
            {item.error && item.source && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Retry upload"
                onClick={() => {
                  change((items) =>
                    items.map((i) =>
                      i === item ? { ...i, error: undefined } : i
                    )
                  )
                  void upload(item)
                }}
              >
                <RotateCw />
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove ${item.name}`}
              onClick={() => remove(item)}
            >
              <X />
            </Button>
          </div>
        ))}
      </div>
    ) : null,
  }
}

function Thumbnail({ item }: { item: DraftUpload }) {
  const [url, setUrl] = useState<string>()
  useEffect(() => {
    if (!item.source?.type.startsWith("image/")) return
    const src = URL.createObjectURL(item.source)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [item.source])
  return url ? (
    <img src={url} alt="" className="size-9 rounded object-cover" />
  ) : (
    <DocumentFormatIcon formatId="worktable.file" name={item.name} />
  )
}

export function ThreadAddMenu({
  add,
  docs,
  disabled,
}: {
  add: (files: File[]) => void
  docs: () => void
  disabled: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          add(Array.from(event.target.files ?? []))
          event.target.value = ""
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              disabled={disabled}
              variant="ghost"
              size="icon-sm"
              aria-label="Add to message"
              className="rounded-full max-sm:size-11"
            >
              <Plus />
            </Button>
          }
        />
        <DropdownMenuContent align="start">
          <DropdownMenuItem onClick={() => input.current?.click()}>
            <Paperclip />
            Attach files or photos
          </DropdownMenuItem>
          <DropdownMenuItem onClick={docs}>
            <FileText />
            Link a Doc or file
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
