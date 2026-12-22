import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { useLocation, useNavigate } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link2, MessageSquareText, X } from "lucide-react"
import {
  MEDIA_MOMENT_KEY,
  MediaMomentSchema,
  MediaVersionSchema,
  type Annotation,
  type DocumentPage,
  type MediaMoment,
  type MediaMomentInput,
} from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  aboveKeyboard,
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@worktable/ui/components/drawer"
import { toast } from "@worktable/ui/components/sonner"
import { Spinner } from "@worktable/ui/components/spinner"
import { AnnotationComposer } from "@/components/annotations/annotation-composer"
import { AnnotationPanel } from "@/components/annotations/annotation-panel"
import { DesktopContextPanel } from "@/components/desktop-context-panel"
import { DocumentByline } from "@/components/document/document-byline"
import type { PageAnnotationsAction } from "@/hooks/use-page-meta"
import { useScrollFade } from "@/hooks/use-scroll-fade"
import { useVisitorCommentsPanel } from "@/hooks/use-visitor-comments-panel"
import {
  annotationQueryOptions,
  useAnnotationMutations,
} from "@/lib/annotations-queries"
import { humanBytes } from "@/lib/bytes"
import { HttpError } from "@/lib/http"
import { copyLink } from "@/lib/clipboard"
import { documentQueryKeys } from "@/lib/documents-queries"
import { documentHref, documentRoute } from "@/lib/document-views"
import {
  mediaTime,
  momentFromSearch,
  pinnedUrl,
  resolvePlayback,
} from "@/lib/media-source"
import { runtimePath } from "@/lib/runtime-path"
import MediaPlayer, { type PlayerHandle } from "./media-player"

export interface MediaActions {
  annotations?: PageAnnotationsAction
  download?: string
  copy?: () => void
}

type Draft = { anchor: HTMLElement; moment?: MediaMomentInput }
const noHistoryPanel = () => {}
function momentOf(annotation: Annotation) {
  return MediaMomentSchema.safeParse(annotation.metadata?.[MEDIA_MOMENT_KEY])
    .data
}

export default function MediaFileView({
  spaceId,
  page,
  ready,
  moments,
  onActions,
  fallback,
}: {
  spaceId: string
  page: DocumentPage
  ready: boolean
  moments: boolean
  onActions: (actions: MediaActions) => void
  fallback: ReactNode
}) {
  const { title: name, path, archived, updatedAt } = page.document
  const { capabilities } = page
  const canEdit = capabilities.edit !== false && !archived
  const canComment =
    capabilities.annotations && (capabilities.comment ?? canEdit) && !archived
  const fade = useScrollFade<HTMLDivElement>(8, { top: false })
  const client = useQueryClient()
  const navigate = useNavigate()
  const search = useLocation({ select: (loc) => loc.searchStr })
  const file = useMemo(
    () => ({ spaceId, path, version: page.version! }),
    [spaceId, path, page.version]
  )
  const currentUrl = pinnedUrl({ file })
  const enabled = !!currentUrl
  const [open, setOpen] = useState(false)
  const [narrow, setNarrow] = useState(
    () => matchMedia("(max-width: 1279px)").matches
  )
  useEffect(() => {
    const query = matchMedia("(max-width: 1279px)")
    const change = () => setNarrow(query.matches)
    query.addEventListener("change", change)
    return () => query.removeEventListener("change", change)
  }, [])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [selected, setSelected] = useState<MediaMoment | string | null>(null)
  const [lastSearch, setLastSearch] = useState(search)
  if (search !== lastSearch) {
    setLastSearch(search)
    setSelected(null)
  }
  const player = useRef<PlayerHandle>(null)
  const frame = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<{
    key: string
    pin: string
    seconds: number | null
  } | null>(null)
  const comments = useQuery({
    ...annotationQueryOptions(spaceId, path, true),
    enabled: capabilities.annotations && open,
  })
  const mutations = useAnnotationMutations(spaceId, path)
  const annotations = comments.data?.annotations ?? []
  const count = annotations.filter((a) => a.status !== "resolved").length
  const toggle = useCallback(() => setOpen((value) => !value), [])
  const openNotice = useCallback((id: string) => {
    setActiveId(id)
    setSelected(id)
  }, [])
  useVisitorCommentsPanel(undefined, setOpen, noHistoryPanel, open, openNotice)

  const linked = useMemo(() => momentFromSearch(search), [search])
  const notice =
    typeof selected === "string"
      ? annotations.find((a) => a.id === selected)
      : null
  const metadata = notice?.metadata?.[MEDIA_MOMENT_KEY]
  const noticePoint = useMemo(
    () => MediaMomentSchema.safeParse(metadata).data,
    [metadata]
  )
  const target =
    typeof selected === "string" ? noticePoint : (selected ?? linked)
  const moment = target === "invalid" ? null : target
  // Only a specific time needs a comparison with the current cut. Normal
  // visits and Play use the page's stamp directly, without reading history.
  const current = useQuery({
    queryKey: ["media-version", spaceId, path, page.version],
    queryFn: ({ signal }) => resolvePlayback(file, signal),
    enabled: !!moment && enabled && ready,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  })
  const checking = enabled && !!moment && current.isPending
  const version = current.data?.kept
  const invalid =
    target === "invalid" ||
    (moment && version && version.fileId !== moment.fileId)
  const earlier =
    moment && !checking && !invalid && moment.hash !== version?.hash
      ? MediaVersionSchema.parse(moment)
      : undefined
  const source = { file, kept: earlier }
  const key = earlier ? pinnedUrl(source) : currentUrl
  const playerKey = key + (moment ? "#moment" : "")
  const time = position?.key === playerKey ? position.seconds : null
  const replaced =
    !target &&
    !!position &&
    position.pin !== page.version &&
    position.seconds !== null
  const report = useCallback(
    (value: number | null) => {
      const seconds = value === null ? null : Math.floor(value)
      setPosition((prev) =>
        prev?.key === playerKey && prev.seconds === seconds
          ? prev
          : { key: playerKey, pin: file.version, seconds }
      )
    },
    [playerKey, file.version]
  )

  function latest() {
    setPosition(null)
    setSelected(null)
    if (linked)
      void navigate({
        ...documentRoute(spaceId, path),
        search: {},
        replace: true,
      })
    void client.invalidateQueries({
      queryKey: documentQueryKeys.page(spaceId, path),
      exact: true,
    })
  }

  function select(annotation: Annotation, returnToPlayer = false) {
    setActiveId(annotation.id)
    const point = momentOf(annotation)
    if (!point || !enabled) return
    player.current?.pause()
    setSelected(point)
    if (returnToPlayer && narrow) {
      setOpen(false)
      frame.current?.focus()
    }
  }

  const { error, variables } = mutations.create
  const missingVersion =
    draft?.moment &&
    variables?.moment === draft.moment &&
    error instanceof HttpError &&
    (error.body as { code?: unknown } | null)?.code === "VERSION_UNAVAILABLE"
  const timed =
    enabled &&
    ready &&
    moments &&
    capabilities.versions &&
    time !== null &&
    !earlier &&
    !invalid &&
    !checking
  const copy = useCallback(async () => {
    const seconds = player.current?.pause()
    if (seconds === undefined) return
    try {
      const { kept } = await resolvePlayback(file)
      if (!kept) throw new Error("Version unavailable")
      const link = new URL(
        runtimePath(documentHref(spaceId, path)),
        location.origin
      )
      link.search = new URLSearchParams({
        media: "1",
        ...kept,
        tMs: String(Math.round(seconds * 1000)),
      }).toString()
      await copyLink(link.href, name + " · " + mediaTime(seconds))
      toast.success("Link copied")
    } catch {
      toast.error("Couldn’t copy a link to this version.")
    }
  }, [file, spaceId, path, name])

  const historical = !!earlier
  useEffect(() => {
    onActions({
      ...(capabilities.annotations
        ? { annotations: { count, open, onToggle: toggle } }
        : {}),
      ...(historical && key ? { download: key } : {}),
      ...(timed && narrow ? { copy } : {}),
    })
  }, [
    onActions,
    capabilities.annotations,
    count,
    open,
    toggle,
    historical,
    key,
    timed,
    narrow,
    copy,
  ])

  const panel = capabilities.annotations && (
    <AnnotationPanel
      readOnly={!canEdit}
      canReply={canComment}
      annotations={annotations}
      activeAnnotationId={activeId}
      onSelectAnnotation={(annotation) => select(annotation)}
      onDeselectAnnotation={() => setActiveId(null)}
      momentLabel={(annotation) => {
        const point = momentOf(annotation)
        if (!point) return undefined
        return (
          mediaTime(point.atMs / 1000) +
          (version && version.hash !== point.hash ? " · earlier version" : "")
        )
      }}
      onMoment={enabled ? (annotation) => select(annotation, true) : undefined}
      onCompose={canComment ? (anchor) => setDraft({ anchor }) : undefined}
      onResolve={(annotationId) => mutations.resolve.mutate({ annotationId })}
      onReopen={(id) => mutations.reopen.mutate(id)}
      onReply={(annotationId, body) =>
        mutations.reply.mutateAsync({ annotationId, body })
      }
      onClose={() => setOpen(false)}
      emptyHint="Add a comment about this file."
      className="bg-transparent"
    />
  )
  return (
    <div className="flex min-h-0 flex-1">
      <div
        ref={fade}
        data-document-scroll-root
        className="scroll-fade min-w-0 flex-1 overflow-auto"
      >
        <article className="worktable-markdown worktable-document-content">
          <h1>{name}</h1>
          <DocumentByline
            spaceId={spaceId}
            docPath={path}
            updatedAt={updatedAt}
            backlinks={page.backlinks}
            referrers={page.referrers}
          />
          {page.noHistory && (
            <p className="text-sm text-muted-foreground">
              No history while this file is larger than 64 MiB.
            </p>
          )}
          {!enabled ? (
            fallback
          ) : (
            <div
              className="not-prose my-6 space-y-3 text-sm"
              tabIndex={-1}
              ref={frame}
            >
              {replaced && ready && (
                <div
                  role="status"
                  className="flex items-center justify-between gap-3"
                >
                  There’s a newer version of this file.
                  <Button size="sm" variant="outline" onClick={latest}>
                    Open latest
                  </Button>
                </div>
              )}
              {(earlier || invalid) && (
                <div
                  className="flex items-center justify-between gap-3"
                  role="status"
                >
                  {invalid
                    ? "This link doesn’t match this recording."
                    : "Earlier version"}
                  <Button size="sm" variant="outline" onClick={latest}>
                    Open latest
                  </Button>
                </div>
              )}
              {!ready || checking ? (
                <Spinner />
              ) : (
                !invalid &&
                !replaced && (
                  <div className="rounded-xl card-surface p-3 sm:p-4">
                    <MediaPlayer
                      key={playerKey}
                      source={source}
                      cue={moment}
                      ref={player}
                      onTime={report}
                      onChanged={latest}
                    />
                  </div>
                )
              )}
              <div className="flex flex-wrap items-center gap-2">
                <span className="mr-auto text-xs text-muted-foreground">
                  {name.split(".").at(-1)?.toUpperCase()}
                  {!earlier &&
                    page.byteLength !== undefined &&
                    " · " + humanBytes(page.byteLength)}
                </span>
                {timed && canComment && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={(event) => {
                      const seconds = player.current!.pause()
                      setDraft({
                        anchor: event.currentTarget,
                        moment: {
                          pin: file.version,
                          atMs: Math.round(seconds * 1000),
                        },
                      })
                    }}
                  >
                    <MessageSquareText /> Comment at {mediaTime(time)}
                  </Button>
                )}
                {timed && !narrow && (
                  <Button size="sm" variant="ghost" onClick={copy}>
                    <Link2 /> Copy link at this time
                  </Button>
                )}
              </div>
            </div>
          )}
        </article>
      </div>
      {narrow ? (
        <Drawer open={open} onOpenChange={setOpen} repositionInputs={false}>
          <DrawerContent style={aboveKeyboard("86dvh")}>
            <DrawerTitle className="sr-only">Comments</DrawerTitle>
            <DrawerDescription className="sr-only">
              Discussion about this file
            </DrawerDescription>
            {panel}
          </DrawerContent>
        </Drawer>
      ) : (
        <DesktopContextPanel open={open} width={384}>
          {panel}
        </DesktopContextPanel>
      )}
      {canComment && draft && (
        <AnnotationComposer
          blocked={
            !!draft.moment && (!ready || draft.moment.pin !== page.version)
          }
          open
          draft={draft}
          context={{ spaceId, docPath: path }}
          onOpenChange={(next) => {
            if (!next) setDraft(null)
          }}
          contextAction={
            draft.moment && (
              <div className="mb-2 text-sm">
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Remove time"
                  onClick={() => setDraft({ anchor: draft.anchor })}
                >
                  {mediaTime(draft.moment.atMs / 1000)} <X />
                </Button>
                {draft.moment.pin !== page.version ? (
                  <p role="status">
                    The recording changed. Remove the time to comment on the
                    file.
                  </p>
                ) : (
                  missingVersion && (
                    <p role="status">
                      This version hasn’t been saved yet. Try again or remove
                      the time.
                    </p>
                  )
                )}
              </div>
            )
          }
          onSubmit={async (body, to, idempotencyKey) => {
            const result = await mutations.create.mutateAsync({
              target: { type: "doc", docPath: path },
              category: "comment",
              body,
              to,
              idempotencyKey,
              moment: draft.moment,
            })
            setActiveId(result.annotationId)
            setOpen(true)
          }}
        />
      )}
    </div>
  )
}
