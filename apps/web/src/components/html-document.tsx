import { guestSpace } from "@/lib/guest-space"
import { useVisitorCommentsPanel } from "@/hooks/use-visitor-comments-panel"
import { useVersionSnapshot } from "@/lib/version-history"
import {
  VersionHistoryPanel,
  VersionPreview,
} from "@/components/document/version-history"
import { spaceAccessKey } from "@/lib/team-access"
import {
  AlertTriangle,
  Archive,
  Code,
  ExternalLink,
  History,
  Info,
  Loader2,
  Maximize,
  MessageSquarePlus,
  Minimize,
  Pencil,
  Printer,
  RotateCcw,
  Trash,
} from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { HTML_DOC_THEME } from "@worktable/ui/lib/html-doc-theme.generated"
import { isEmbedded } from "@/lib/embedded"
import { useOverlayShown } from "@worktable/ui/lib/overlays"
import { queryKeys } from "@/lib/queries"
import { documentQueryKeys } from "@/lib/documents-queries"
import { isSpaceLive } from "@/lib/space-observation"
import type { DocumentRendererProps } from "@/lib/document-renderers"
import type { DocumentOpenHint } from "@/lib/document-rows"
import {
  archiveWidget,
  deleteWidget,
  exportWidgetHtml,
  getWidget,
  patchWidget,
  widgetContentUrl,
  widgetVersionContentUrl,
} from "@/lib/widgets-api"
import { useSpaceEvents } from "@/hooks/use-space-events"
import { copyText } from "@/lib/clipboard"
import {
  pageShareTarget,
  useSetPageMeta,
  type PageAnnotationsAction,
  type PageOverflowAction,
} from "@/hooks/use-page-meta"
import {
  parseWidgetExternalLink,
  resolveWidgetApiTarget,
} from "@/lib/widget-broker"
import {
  mutateDocument,
  resolveDocumentNavigation,
} from "@/lib/documents-api"
import { documentHref, documentRoute } from "@/lib/document-views"
import { authenticatedFetch, BASE_URL, HttpError, redirectToLogin } from "@/lib/http"
import { EditorSkeleton } from "@/components/editor/editor-skeleton"
import { useTheme } from "@/components/theme-provider"
import { useNavigate } from "@tanstack/react-router"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import type { ViewerImage } from "@/components/viewer/image-viewer"
import { frameImages } from "@/lib/frame-images"
import { Toaster, toast } from "@worktable/ui/components/sonner"
import { PageAccessRequests, type PageAccessAnswer } from "@/components/html-page-access"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
import {
  aboveKeyboard,
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@worktable/ui/components/drawer"
import { Input } from "@worktable/ui/components/input"
import { AnnotationPanel } from "@/components/annotations/annotation-panel"
import { CommentBox } from "@/components/annotations/comment-box"
import { useElementComments } from "@/components/annotations/element-commenting"
import { TipHint } from "@/components/help/help"
import { docContributors } from "@/lib/comment-recipients"
import { DesktopContextPanel } from "@/components/desktop-context-panel"
import {
  useWidgetAnnotations,
  useWidgetAnnotationMutations,
} from "@/lib/annotations-queries"
import type {
  Annotation,
  DocumentPage,
  DocumentSharingSummary,
  PageUse,
  WidgetFile,
} from "@worktable/types"

// Edit Details' list of what a page can use loads when the dialog opens.
const PageAccessList = lazy(() =>
  import("@/components/html-page-access-list").then((module) => ({
    default: module.PageAccessList,
  }))
)

// The image viewer loads when the page first opens an image.
const ImageViewer = lazy(() =>
  import("@/components/viewer/image-viewer").then((module) => ({
    default: module.ImageViewer,
  }))
)

type WidgetDiagnostic = {
  id: string
  level: "hint" | "info" | "warning" | "error"
  code: string
  message: string
  hint?: string
  timestamp?: string
}

export function HtmlDocumentRenderer({
  spaceId,
  documentPath,
  page,
  preview,
}: DocumentRendererProps) {
  return (
    <WidgetDetailPage
      key={`${spaceId}/${documentPath}`}
      spaceId={spaceId}
      widgetId={documentPath}
      page={page}
      preview={preview ?? null}
    />
  )
}

/** Settles once the route has checked this path, for requests that need it. */
function useValidation(validated: boolean): Promise<void> {
  const [validation] = useState(() => {
    let resolve = () => {}
    const promise = new Promise<void>((settle) => {
      resolve = settle
    })
    return { promise, resolve }
  })
  useEffect(() => {
    if (validated) validation.resolve()
  }, [validated, validation])
  return validation.promise
}

/** An address fragment a reloaded page may open at. */
const FRAME_HASH = /^#[^\s#]{1,255}$/
/** How long after its load a frame's own announcement may still arrive. */
const ANNOUNCED_WITHIN_MS = 500

/** A key naming one frame to the page it loads, as the PDF viewer's does. */
function newFrameKey(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("")
}

function WidgetDetailPage({
  spaceId,
  widgetId,
  page,
  preview,
}: {
  spaceId: string
  widgetId: string
  /** The route's check; null while the frame opens from a known revision. */
  page: DocumentPage | null
  preview: DocumentOpenHint | null
}) {
  const navigate = useNavigate()
  const readOnly = !page || page.capabilities.edit === false
  // Read by the frame's message handler, which outlives the page check.
  const readOnlyRef = useRef(readOnly)
  useEffect(() => {
    readOnlyRef.current = readOnly
  }, [readOnly])
  const spaceEvents = useSpaceEvents(spaceId)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  // The frame may load from a row's revision before the route's check. Its
  // records, state and navigation requests wait for the check.
  const validated = page !== null
  const validation = useValidation(validated)
  // Collections the widget has subscribed to (via brokered worktable.records.subscribe).
  const subscribedCollections = useRef<Set<string>>(new Set())
  // The Space page already keeps the query cache current from this Space's
  // socket. Listen on the same socket only for what this page does itself:
  // relay record changes to the widget iframe, which can't hold its own socket
  // under exposed CORS, and follow a move or deletion of this document.
  useEffect(() => {
    return spaceEvents.subscribe((message) => {
      if (message.type === "widget_deleted" && message.widgetId === widgetId) {
        void navigate({
          to: "/spaces/$spaceId",
          params: { spaceId },
          replace: true,
        })
      }
      if (
        message.type === "widget_moved" &&
        message.previousWidgetId === widgetId &&
        message.widgetId
      ) {
        void navigate({
          to: "/spaces/$spaceId/documents/$",
          params: { spaceId, _splat: message.widgetId },
          replace: true,
        })
      }
      if (
        message.type === "record_update" ||
        message.type === "record_deleted" ||
        message.type === "record_collection_update"
      ) {
        const win = iframeRef.current?.contentWindow
        if (!win) return
        for (const collection of subscribedCollections.current) {
          if (
            message.collectionId === undefined ||
            message.collectionId === collection
          ) {
            win.postMessage(
              { type: "worktable.records.changed", collection },
              "*"
            )
          }
        }
      }
    })
  }, [navigate, spaceEvents, spaceId, widgetId])
  const { resolvedTheme } = useTheme()
  const queryClient = useQueryClient()
  // Context rails need enough room to preserve the artifact beside them.
  // Below xl, drawers take over for records, annotations, and history alike.
  const [belowXl, setBelowXl] = useState(false)
  useEffect(() => {
    const mql = window.matchMedia("(max-width: 1279px)")
    const update = () => setBelowXl(mql.matches)
    update()
    mql.addEventListener("change", update)
    return () => mql.removeEventListener("change", update)
  }, [])
  // The route's page check describes this document as it opens, and the
  // Space's socket refreshes it when the document changes (lib/ws.ts).
  const title = page ? page.document.title : (preview?.title ?? "")
  const archived = page
    ? Boolean(page.document.archived)
    : Boolean(preview?.archived)
  const versionsRevision =
    page?.provenance?.versionId ?? page?.document.updatedAt ?? ""
  // Check this path again after a change made here, or when the frame shows
  // the check no longer holds. The route follows a move or a deletion.
  const recheckPage = useCallback(
    () =>
      queryClient.invalidateQueries({
        queryKey: documentQueryKeys.page(spaceId, widgetId),
        exact: true,
      }),
    [queryClient, spaceId, widgetId]
  )
  const contentUrl = `${widgetContentUrl(spaceId, widgetId)}?theme=${resolvedTheme}`
  const newTabUrl = documentHref(spaceId, widgetId)
  // The frame is addressed by its content revision: a new revision (an edit
  // here or outside, a permission change, a new build) loads it again.
  // Snapshot compare frames are immutable and need no revision.
  // Before the check, the frame loads from the row's revision only while the
  // Space's socket is live and would report a move. Without the socket, the
  // frame's own announcement of the document it was served for, after the
  // check, is what catches a move during the open, so it waits for the check.
  const [frameBeforeCheck] = useState(() => isSpaceLive(spaceId))
  const frameRevision = page ? page.revision : preview?.revision
  const baseFrameSrc =
    !page && !frameBeforeCheck
      ? null
      : frameRevision
        ? `${contentUrl}&rev=${encodeURIComponent(frameRevision)}${
            spaceAccessKey(spaceId)
              ? `&a=${encodeURIComponent(spaceAccessKey(spaceId)!)}`
              : ""
          }`
        : `${contentUrl}&v=${encodeURIComponent(
            page?.provenance?.contentHash ?? page?.document.updatedAt ?? ""
          )}`
  // Where the reader is in the page, as the page reports it. A new revision
  // loads the page again: it opens at the same address fragment (a deck's
  // slide), and the scroll position is sent back once it starts.
  const [frameHash, setFrameHash] = useState("")
  // Null until the page reports a place: a page that has not been scrolled
  // yet opens wherever its address puts it.
  const frameScroll = useRef<{ x: number; y: number } | null>(null)
  // Sites the open page tried and was refused, and those already passed on.
  // The page reports each site once, maybe before the page check says
  // whether this person may ask, so reports wait for that.
  const blockedSites = useRef(new Set<string>())
  const reportedSites = useRef(new Set<string>())
  const reportBlockedSites = useCallback(() => {
    if (readOnlyRef.current) return
    for (const site of blockedSites.current) {
      if (reportedSites.current.has(site)) continue
      reportedSites.current.add(site)
      void patchWidget(spaceId, widgetId, { triedSite: site })
        .then(() => recheckPage())
        .catch(() => reportedSites.current.delete(site))
    }
  }, [recheckPage, spaceId, widgetId])
  useEffect(() => {
    if (!readOnly) reportBlockedSites()
  }, [readOnly, reportBlockedSites])
  const [frameOpening, setFrameOpening] = useState({
    base: baseFrameSrc,
    hash: "",
  })
  if (frameOpening.base !== baseFrameSrc)
    setFrameOpening({ base: baseFrameSrc, hash: frameHash })
  // The key only the page this frame loads learns; see the runtime.
  const [frameKey] = useState(newFrameKey)
  const frameSrc =
    baseFrameSrc === null
      ? null
      : `${baseFrameSrc}#wtk-${frameKey}${frameOpening.hash ? `~${frameOpening.hash.slice(1)}` : ""}`
  const [loadedFrameSrc, setLoadedFrameSrc] = useState<string | null>(null)
  const [commentButton, setCommentButton] = useState<HTMLButtonElement | null>(
    null
  )
  const [diagnostics, setDiagnostics] = useState<WidgetDiagnostic[]>([])

  // Version history rail state (mirrors the doc route).
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null)
  const versionQuery = useVersionSnapshot(
    "html",
    spaceId,
    widgetId,
    previewVersionId
  )
  const previewVersion = versionQuery.data

  // Comments on the HTML doc, or on an element of its page. The query
  // stays enabled so the floating button's open-count badge is always live;
  // live updates arrive via the space subscription above, which invalidates
  // the ["annotations", spaceId] prefix on annotation_update events.
  const [annotationsOpen, setAnnotationsOpen] = useState(false)
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(
    null
  )
  // The selected comment belongs to the open panel: closing it lets go.
  if (!annotationsOpen && activeAnnotationId !== null) setActiveAnnotationId(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [composerAnchor, setComposerAnchor] = useState<Element | undefined>()
  const annotationsQuery = useWidgetAnnotations(spaceId, widgetId)
  const annotationMutations = useWidgetAnnotationMutations(spaceId, widgetId)
  const annotations = annotationsQuery.data?.annotations ?? []
  const openAnnotationCount = annotations.filter(
    (annotation) => annotation.status !== "resolved"
  ).length

  // Annotations and the version rail compete for the same right-hand space, so
  // opening one closes the other (simplest coexistence — see the task brief).
  const openVersions = useCallback(() => {
    setVersionsOpen(true)
    setAnnotationsOpen(false)
  }, [])

  const toggleAnnotations = useCallback(() => {
    setAnnotationsOpen((open) => {
      if (!open) {
        setVersionsOpen(false)
        setPreviewVersionId(null)
      }
      return !open
    })
  }, [])
  const annotationsAction = useMemo<PageAnnotationsAction>(
    () => ({
      count: openAnnotationCount,
      open: annotationsOpen,
      onToggle: toggleAnnotations,
    }),
    [annotationsOpen, openAnnotationCount, toggleAnnotations]
  )

  // Native fullscreen (desktop) vs. a CSS overlay fallback where
  // requestFullscreen is unavailable (iOS Safari on iframes).
  const [nativeFullscreen, setNativeFullscreen] = useState(false)
  const [overlayFullscreen, setOverlayFullscreen] = useState(false)
  const fullscreenActive = nativeFullscreen || overlayFullscreen
  const leaveFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen()
    setOverlayFullscreen(false)
  }, [])

  // Comments on elements of the page: the mode, the draft and the marks.
  const elementComments = useElementComments({
    frameRef: iframeRef,
    frameKey: frameSrc !== null && loadedFrameSrc === frameSrc ? frameSrc : null,
    enabled: validated && !readOnly && !previewVersionId,
    annotations,
    activeAnnotationId,
    composing: composerOpen,
    // The comment box and the comments panel are beside the page, not in
    // it: a page filling the screen gives it back for them.
    onPick: () => {
      leaveFullscreen()
      setComposerOpen(true)
    },
    onOpenComment: (annotationId) => {
      const annotation = annotations.find((item) => item.id === annotationId)
      if (!annotation) return
      leaveFullscreen()
      selectAnnotation(annotation)
    },
  })
  // Back leaves it, on a phone.
  useOverlayShown(elementComments.mode, elementComments.stop)
  const onFrameComment = useEffectEvent(elementComments.onFrameMessage)

  // An image the page opens fills the window in the viewer, as a Doc's do.
  const [imageViewer, setImageViewer] = useState<{
    images: ViewerImage[]
    index: number
  } | null>(null)
  const [imageViewerOpen, setImageViewerOpen] = useState(false)
  const onFrameImages = useEffectEvent((data: unknown) => {
    const opened = frameImages(data)
    if (!opened) return
    leaveFullscreen()
    setImageViewer(opened)
    setImageViewerOpen(true)
  })
  const revealElement = elementComments.reveal

  const selectAnnotation = useCallback(
    (annotation: Annotation) => {
      setActiveAnnotationId(annotation.id)
      setAnnotationsOpen(true)
      setVersionsOpen(false)
      setPreviewVersionId(null)
      revealElement(annotation.id)
    },
    [revealElement]
  )

  const [pendingLink, setPendingLink] = useState<{
    href: string
    host: string
  } | null>(null)
  const linkCancelRef = useRef<HTMLButtonElement | null>(null)
  const closeLinkPrompt = useCallback((returnFocus = false) => {
    setPendingLink(null)
    if (returnFocus) iframeRef.current?.focus()
  }, [])
  if (elementComments.mode && pendingLink !== null) setPendingLink(null)
  useOverlayShown(fullscreenActive, leaveFullscreen)
  useOverlayShown(pendingLink !== null, () => closeLinkPrompt(true))
  useEffect(() => {
    if (pendingLink) linkCancelRef.current?.focus()
  }, [pendingLink])

  useEffect(() => {
    setDiagnostics([])
    setPendingLink(null)
  }, [spaceId, widgetId, frameSrc])

  // Reset the version rail and annotations when navigating to a different widget.
  useEffect(() => {
    setVersionsOpen(false)
    setPreviewVersionId(null)
    setAnnotationsOpen(false)
    setActiveAnnotationId(null)
    setComposerOpen(false)
  }, [spaceId, widgetId])

  // Apply the requested panel after the new document's panel reset.
  useVisitorCommentsPanel(page?.sharing?.visitorComments, setAnnotationsOpen, setVersionsOpen, annotationsOpen, setActiveAnnotationId)

  // Load the selected snapshot for the compare pane header label.

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== iframeRef.current?.contentWindow) return
      const data = event.data as {
        type?: string
        widgetId?: string
        diagnostic?: WidgetDiagnostic
      }
      if (
        data?.type !== "worktable.widget.diagnostic" ||
        data.widgetId !== widgetId ||
        !data.diagnostic
      )
        return
      setDiagnostics((current) => {
        const next = [
          ...current.filter((item) => item.id !== data.diagnostic!.id),
          data.diagnostic!,
        ]
        return next.slice(-20)
      })
    }

    window.addEventListener("message", handleMessage)
    return () => window.removeEventListener("message", handleMessage)
  }, [widgetId])

  // Broker the sandboxed widget's Worktable API calls. The widget posts
  // {type:"worktable.api.request", id, path, method, body}; we fetch same-origin
  // (so the httpOnly session cookie attaches and there's no CORS), restricted to
  // the widget's own /records and /state endpoints, and post the result back.
  useLayoutEffect(() => {
    const iframeElement = iframeRef.current
    // The injected runtime announces a closure-held token, with the document
    // it was served for, before authored code runs. Only that first
    // announcement counts: later pages cannot acquire this document's bridge
    // or navigation authority by announcing themselves again.
    let navigationToken: string | null = null
    let navigationGeneration = 0
    let frameScripted = true
    let acceptingNavigationHandshake = true
    let observedInitialLoad = false
    let unannounced: ReturnType<typeof setTimeout> | undefined
    let disposed = false
    const revokeFrameAuthority = () => {
      navigationToken = null
      frameScripted = true
      acceptingNavigationHandshake = false
      navigationGeneration += 1
      subscribedCollections.current.clear()
      setPendingLink(null)
    }
    const handleIframeLoad = () => {
      clearTimeout(unannounced)
      if (observedInitialLoad) {
        revokeFrameAuthority()
        return
      }
      observedInitialLoad = true
      if (navigationToken !== null) return
      // The runtime announces itself before its frame finishes loading, but
      // Safari can deliver that after the load. A first load still without
      // this document's announcement was served for another path, after a
      // move, or not at all: check this one again.
      unannounced = setTimeout(() => {
        if (navigationToken !== null) return
        acceptingNavigationHandshake = false
        void recheckPage()
      }, ANNOUNCED_WITHIN_MS)
    }
    const handleApiRequest = async (event: MessageEvent) => {
      const iframeWindow = iframeRef.current?.contentWindow
      if (event.source !== iframeWindow || event.origin !== "null") return
      const requestGeneration = navigationGeneration
      const data = event.data as {
        type?: string
        id?: string
        widgetId?: string
        spaceId?: string
        path?: string
        method?: string
        body?: string | null
        collection?: string
        navigationToken?: string
        message?: unknown
        tone?: unknown
      }
      // Every bridge message carries the token the runtime announced. A page
      // the frame navigated to can't know it, even if it kept the old page
      // from saying it was leaving.
      const isCurrentFrame = () =>
        !disposed &&
        navigationToken !== null &&
        data?.navigationToken === navigationToken &&
        requestGeneration === navigationGeneration &&
        event.source === iframeRef.current?.contentWindow
      if (data?.type === "worktable.navigation.handshake") {
        // A document something navigated the frame to doesn't know the key,
        // and can't take the bridge before the page this frame loaded speaks.
        if (!acceptingNavigationHandshake || (data as { frameKey?: unknown }).frameKey !== frameKey) return
        acceptingNavigationHandshake = false
        if (
          data.spaceId === spaceId &&
          data.widgetId === widgetId &&
          typeof data.navigationToken === "string" &&
          data.navigationToken.length >= 16
        ) {
          navigationToken = data.navigationToken
          frameScripted = (data as { scripted?: unknown }).scripted !== false
          // Sent even at the top: an address that names a section would
          // otherwise move a reader who had scrolled back up.
          if (frameScroll.current)
            iframeWindow?.postMessage(
              { type: "worktable.place.restore", place: frameScroll.current },
              "*"
            )
        }
        return
      }
      if (data?.type === "worktable.document.ready") {
        if (
          navigationToken !== null &&
          data.navigationToken === navigationToken &&
          data.spaceId === spaceId &&
          data.widgetId === widgetId
        ) {
          setLoadedFrameSrc(frameSrc)
        }
        return
      }
      if (data?.type === "worktable.navigation.frame-leaving") {
        if (
          navigationToken !== null &&
          data.navigationToken === navigationToken &&
          data.spaceId === spaceId &&
          data.widgetId === widgetId
        ) {
          revokeFrameAuthority()
        }
        return
      }
      // WindowProxy survives navigation. A replacement page must not inherit
      // the original document's broker, including requests waiting for validation.
      if (!isCurrentFrame()) return
      if (data?.type === "worktable.place") {
        const place = (data as { place?: unknown }).place as
          | { hash?: unknown; x?: unknown; y?: unknown }
          | undefined
        const hash = typeof place?.hash === "string" ? place.hash : ""
        setFrameHash(FRAME_HASH.test(hash) ? hash : "")
        frameScroll.current = {
          x: typeof place?.x === "number" ? place.x : 0,
          y: typeof place?.y === "number" ? place.y : 0,
        }
        return
      }
      if (data?.type?.startsWith("worktable.comment.")) {
        onFrameComment(data)
        return
      }
      if (data?.type === "worktable.image.open") {
        if (data.spaceId === spaceId && data.widgetId === widgetId)
          onFrameImages(data)
        return
      }
      if (data?.type === "worktable.link.open") {
        if (data.spaceId !== spaceId || data.widgetId !== widgetId) return
        const link = parseWidgetExternalLink((data as { url?: unknown }).url)
        if (!link) return
        if (!frameScripted && navigator.userActivation?.isActive !== false) {
          setPendingLink(null)
          window.open(link.href, "_blank", "noopener,noreferrer")
        } else {
          setPendingLink(link)
        }
        return
      }
      if (data?.type === "worktable.network.blocked") {
        // A site the page tried and its policy refused becomes a request a
        // person answers.
        const site = (data as { site?: unknown }).site
        if (
          typeof site === "string" &&
          data.spaceId === spaceId &&
          data.widgetId === widgetId
        ) {
          blockedSites.current.add(site)
          reportBlockedSites()
        }
        return
      }
      if (data?.type === "worktable.ui.notify") {
        if (data.spaceId === spaceId && data.widgetId === widgetId)
          showPageNotice(
            data.message,
            data.tone,
            // In full screen only what is inside the page's wrapper shows.
            document.fullscreenElement !== null &&
              document.fullscreenElement === wrapperRef.current
          )
        return
      }
      // Track the widget's record subscriptions so the parent's space socket can
      // relay change events back to it (see the space events above).
      if (
        data?.type === "worktable.subscribe" &&
        typeof data.collection === "string"
      ) {
        subscribedCollections.current.add(data.collection)
        return
      }
      if (
        data?.type === "worktable.unsubscribe" &&
        typeof data.collection === "string"
      ) {
        subscribedCollections.current.delete(data.collection)
        return
      }
      if (
        data?.type === "worktable.navigation.open-document" ||
        data?.type === "worktable.api.request"
      ) {
        // Brokered for this path only once the route has checked it.
        await validation
        if (!isCurrentFrame()) return
      }
      if (data?.type === "worktable.navigation.open-document") {
        if (typeof data.id !== "string") return
        const reply = (payload: {
          ok: boolean
          status: number
          body: unknown
        }) =>
          iframeWindow?.postMessage(
            { type: "worktable.navigation.response", id: data.id, ...payload },
            "*"
          )
        if (
          typeof data.path !== "string" ||
          data.spaceId !== spaceId ||
          data.widgetId !== widgetId ||
          navigationToken === null ||
          data.navigationToken !== navigationToken
        ) {
          reply({
            ok: false,
            status: 400,
            body: {
              error: "Could not open document.",
              code: "INVALID_NAVIGATION_REQUEST",
            },
          })
          return
        }
        try {
          const target = await resolveDocumentNavigation(spaceId, data.path)
          if (!isCurrentFrame()) return
          reply({ ok: true, status: 200, body: { target } })
          // A self-link is already satisfied. Keeping it in place also prevents
          // an authored on-load request from creating a reload loop.
          if (target.path === widgetId) return
          void navigate(documentRoute(spaceId, target.path))
        } catch (error) {
          if (!isCurrentFrame()) return
          const body =
            error instanceof HttpError &&
            error.body &&
            typeof error.body === "object"
              ? (error.body as { error?: unknown; code?: unknown })
              : null
          reply({
            ok: false,
            status: error instanceof HttpError ? error.status : 0,
            body: {
              error:
                typeof body?.error === "string"
                  ? body.error
                  : "Could not open document.",
              code:
                typeof body?.code === "string" ? body.code : "NAVIGATION_ERROR",
            },
          })
        }
        return
      }
      if (
        data?.type !== "worktable.api.request" ||
        typeof data.id !== "string" ||
        typeof data.path !== "string"
      )
        return
      const reply = (payload: { ok: boolean; status: number; body: unknown }) => {
        if (!isCurrentFrame()) return
        iframeWindow?.postMessage(
          { type: "worktable.api.response", id: data.id, ...payload },
          "*"
        )
      }
      const target = resolveWidgetApiTarget(
        data.path,
        spaceId,
        widgetId,
        window.location.origin
      )
      if (!target) {
        reply({
          ok: false,
          status: 403,
          body: {
            error: "Widget may only call its own records/state endpoints.",
            code: "FORBIDDEN",
          },
        })
        return
      }
      try {
        const res = await authenticatedFetch(`${BASE_URL}${target}`, {
          method: data.method || "GET",
          headers: { "Content-Type": "application/json" },
          body: data.body ?? undefined,
        })
        const body = await res.json().catch(() => ({}))
        if (!isCurrentFrame()) return
        reply({ ok: res.ok, status: res.status, body })
        // A 401 on a brokered call means the session expired — bounce the whole
        // app to /login like the shared REST client does, instead of leaving the
        // widget failing in place.
        if (res.status === 401) redirectToLogin()
      } catch (err) {
        reply({
          ok: false,
          status: 0,
          body: { error: String(err), code: "NETWORK_ERROR" },
        })
      }
    }
    window.addEventListener("message", handleApiRequest)
    iframeElement?.addEventListener("load", handleIframeLoad)
    return () => {
      disposed = true
      clearTimeout(unannounced)
      revokeFrameAuthority()
      window.removeEventListener("message", handleApiRequest)
      iframeElement?.removeEventListener("load", handleIframeLoad)
    }
  }, [frameKey, frameSrc, navigate, recheckPage, reportBlockedSites, spaceId, validation, widgetId])

  const importantDiagnostics = useMemo(
    () =>
      diagnostics.filter(
        (diagnostic) =>
          diagnostic.level === "warning" || diagnostic.level === "error"
      ),
    [diagnostics]
  )

  const [restoring, setRestoring] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const handleFullscreenChange = () => {
      setNativeFullscreen(!!document.fullscreenElement)
      // Keys go to the page once it fills the screen, so a deck's arrow
      // keys work without a click first.
      if (document.fullscreenElement) iframeRef.current?.focus()
    }
    document.addEventListener("fullscreenchange", handleFullscreenChange)
    return () =>
      document.removeEventListener("fullscreenchange", handleFullscreenChange)
  }, [])

  // Escape leaves the CSS-overlay fallback (native fullscreen handles its own).
  useEffect(() => {
    if (!overlayFullscreen) return
    const onKey = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && event.key === "Escape")
        setOverlayFullscreen(false)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [overlayFullscreen])


  const toggleFullscreen = useCallback(() => {
    const el = wrapperRef.current
    if (!el) return
    if (typeof el.requestFullscreen !== "function") {
      setOverlayFullscreen((value) => !value)
      return
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen()
      return
    }
    if (overlayFullscreen) {
      setOverlayFullscreen(false)
      return
    }
    // requestFullscreen can exist but still reject (permissions policy,
    // headless/webview environments) — fall back to the CSS overlay.
    el.requestFullscreen().catch(() => setOverlayFullscreen(true))
  }, [overlayFullscreen])

  // The page prints itself, with its own page rules, not the app around it.
  const printPage = useCallback(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: "worktable.print" },
      "*"
    )
  }, [])
  // Ctrl or Cmd+P while the page is open prints the page too. The page
  // handles it itself when it has the keyboard; a saved version beside it
  // prints the comparison as before.
  useEffect(() => {
    if (previewVersionId) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.shiftKey ||
        event.key.toLowerCase() !== "p"
      )
        return
      event.preventDefault()
      printPage()
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [previewVersionId, printPage])

  const handleCopyHtml = useCallback(() => {
    exportWidgetHtml(spaceId, widgetId)
      .then(copyText)
      .then(() => toast.success("Copied HTML"))
      .catch((err) => {
        console.error("Failed to copy HTML doc source:", err)
        toast.error("Failed to copy HTML")
      })
  }, [spaceId, widgetId])

  const handleRestore = useCallback(async () => {
    setRestoring(true)
    try {
      // The same call that archived it, so anything in its folder comes back
      // with it.
      await mutateDocument(spaceId, "restore", widgetId)
      await recheckPage()
      toast.success("HTML doc restored")
    } catch (err) {
      console.error("Failed to restore HTML doc:", err)
      toast.error("Failed to restore HTML doc")
    } finally {
      setRestoring(false)
    }
  }, [recheckPage, spaceId, widgetId])

  // The older "any website" answer, for the code the person saw.
  const handleNetwork = useCallback(async (allow: boolean) => {
    try {
      await patchWidget(spaceId, widgetId, allow
        ? { allowNetwork: true, revision: page?.revision }
        : { allowNetwork: false })
      await recheckPage()
    } catch (err) {
      if (err instanceof HttpError && err.status === 409) {
        await recheckPage()
        toast.error("This HTML doc changed. Check it before allowing.")
        return
      }
      console.error("Failed to answer HTML doc network access:", err)
      toast.error("Could not save that. Try again.")
    }
  }, [page?.revision, recheckPage, spaceId, widgetId])

  const handleAccess = useCallback(async (access: PageAccessAnswer) => {
    try {
      await patchWidget(spaceId, widgetId, { access })
      await recheckPage()
    } catch (err) {
      // The page may have asked for something else since; show what it asks now.
      await recheckPage()
      const reason = err instanceof HttpError && err.status === 409 ? (err.body as { error?: unknown } | null)?.error : null
      if (typeof reason === "string" && reason) {
        toast.error(reason)
        return
      }
      console.error("Failed to answer HTML doc access:", err)
      toast.error("Could not save that. Try again.")
    }
  }, [recheckPage, spaceId, widgetId])

  const handleRename = useCallback(
    async (name: string, description?: string | null) => {
      try {
        await patchWidget(spaceId, widgetId, { name, description })
        await recheckPage()
        toast.success("HTML doc details updated")
      } catch (err) {
        console.error("Failed to update HTML doc details:", err)
        toast.error("Failed to update HTML doc details")
      }
    },
    [recheckPage, spaceId, widgetId]
  )

  const handleArchive = useCallback(async () => {
    try {
      if (guestSpace) await mutateDocument(spaceId, "archive", widgetId)
      else await archiveWidget(spaceId, widgetId)
      await recheckPage()
      toast.success("HTML doc archived")
    } catch (err) {
      console.error("Failed to archive HTML doc:", err)
      toast.error("Failed to archive HTML doc")
    }
  }, [recheckPage, spaceId, widgetId])

  const handleDelete = useCallback(async () => {
    try {
      await deleteWidget(spaceId, widgetId)
      // Back must not lead to a page that is gone.
      await navigate({
        to: "/spaces/$spaceId",
        params: { spaceId },
        replace: true,
      })
      toast.success("HTML doc deleted")
    } catch (err) {
      console.error("Failed to delete HTML doc:", err)
      toast.error("Failed to delete HTML doc")
    }
  }, [navigate, spaceId, widgetId])

  const overflowActions = useMemo<PageOverflowAction[]>(() => {
    const actions: PageOverflowAction[] = [
      {
        id: "version-history",
        label: "Version History",
        icon: History,
        onSelect: openVersions,
      },
    ]
    actions.push(
      {
        id: "open-new-tab",
        label: "Open in New Tab",
        icon: ExternalLink,
        onSelect: () => window.open(newTabUrl, "_blank", "noopener,noreferrer"),
        separatorBefore: true,
      },
      {
        id: "copy-html",
        label: "Copy HTML",
        icon: Code,
        onSelect: handleCopyHtml,
      },
      {
        id: "print-html",
        label: "Print PDF",
        icon: Printer,
        onSelect: printPage,
      }
    )
    // Changes wait for the route's check of this path.
    if (!validated) return actions
    actions.push(
      {
        id: "edit-details",
        label: "Edit Details",
        icon: Pencil,
        onSelect: () => setRenameOpen(true),
        separatorBefore: true,
      },
      {
        id: archived ? "restore" : "archive",
        label: archived ? "Restore" : "Archive",
        icon: archived ? RotateCcw : Archive,
        onSelect: archived
          ? () => void handleRestore()
          : () => void handleArchive(),
      },
      {
        id: "delete",
        label: "Delete",
        icon: Trash,
        onSelect: () => setDeleteOpen(true),
        tone: "destructive",
        separatorBefore: true,
      }
    )

    return readOnly
      ? actions.filter(
          (action) =>
            !["edit-details", "restore", "archive", "delete"].includes(
              action.id
            )
        )
      : actions
  }, [
    readOnly,
    archived,
    handleArchive,
    handleCopyHtml,
    handleRestore,
    newTabUrl,
    printPage,
    openVersions,
    validated,
  ])

  const elementDraft = elementComments.draft

  return (
    <div
      data-document-ready={
        frameSrc !== null && loadedFrameSrc === frameSrc ? "true" : undefined
      }
      className="flex h-full min-h-0 flex-col bg-background"
      // Continue the HTML canvas behind floating panels without scoping their card roles.
      style={{
        backgroundColor:
          resolvedTheme === "dark"
            ? HTML_DOC_THEME.dark.background
            : HTML_DOC_THEME.light.background,
      }}
    >
      <WidgetPageMeta
        spaceId={spaceId}
        widgetId={widgetId}
        title={title}
        archived={archived}
        annotations={validated ? annotationsAction : undefined}
        onComment={
          isEmbedded && validated && !readOnly && !previewVersionId
            ? elementComments.toggle
            : undefined
        }
        overflowActions={overflowActions}
        sharing={page?.sharing}
      />
      {archived && !readOnly ? (
        <ArchivedWidgetBanner
          onRestore={handleRestore}
          restoring={restoring}
          disabled={!validated}
        />
      ) : null}
      {!readOnly && !guestSpace ? (
        <PageAccessRequests
          asks={page?.pageAccess?.asks}
          networkRequested={page?.networkRequested === true}
          networkRequestedBy={page?.networkRequestedBy}
          onAnswer={handleAccess}
          onNetwork={handleNetwork}
        />
      ) : null}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={wrapperRef}
          data-surface="html-doc"
          className={`relative min-h-0 min-w-0 flex-col bg-background ${
            overlayFullscreen ? "fixed inset-0 z-50" : ""
          } ${previewVersionId ? "hidden xl:flex xl:flex-[1_1_50%] xl:border-r xl:border-border print:block print:flex-1 print:border-r-0" : "flex flex-1"}`}
        >
          <WidgetDiagnostics diagnostics={importantDiagnostics} />
          {nativeFullscreen ? (
            <Toaster id={PAGE_FULLSCREEN_TOASTER} theme={resolvedTheme} />
          ) : null}
          {elementComments.mode && (
            <p
              role="status"
              className="pointer-events-none absolute bottom-4 left-1/2 z-10 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-primary px-3 py-1 text-xs font-medium whitespace-nowrap text-primary-foreground sm:top-3 sm:bottom-auto"
            >
              <span className="pointer-coarse:hidden">
                Click anything to comment
              </span>
              <span className="hidden pointer-coarse:inline">
                Tap anything to comment
              </span>
              <span aria-hidden>·</span>
              <kbd className="font-sans pointer-coarse:hidden">Esc</kbd>
              <button
                type="button"
                className="pointer-events-auto relative hidden after:absolute after:-inset-x-3 after:-inset-y-2.5 pointer-coarse:inline"
                onClick={elementComments.stop}
              >
                Cancel
              </button>
            </p>
          )}
          {pendingLink && !elementComments.mode && (
            <div
              role="dialog"
              aria-label="Open link"
              aria-describedby="worktable-html-link-prompt"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault()
                  closeLinkPrompt(true)
                }
              }}
              className="overlay-floating absolute bottom-4 left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-xl bg-popover py-2 pr-2 pl-4 text-sm text-popover-foreground print:hidden"
            >
              <span
                id="worktable-html-link-prompt"
                title={pendingLink.href}
                className="min-w-0 truncate pr-2"
              >
                Open {pendingLink.host}?
              </span>
              <Button
                ref={linkCancelRef}
                type="button"
                variant="outline"
                size="xs"
                onClick={() => closeLinkPrompt(true)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="xs"
                onClick={() => {
                  window.open(pendingLink.href, "_blank", "noopener,noreferrer")
                  closeLinkPrompt(true)
                }}
              >
                Open link
              </Button>
            </div>
          )}
          {!isEmbedded && (
            <div className="overlay-floating absolute top-3 right-3 z-10 flex items-center gap-0.5 rounded-lg bg-popover p-0.5">
              {validated && !readOnly && !previewVersionId && (
                <Button
                  ref={setCommentButton}
                  variant="ghost"
                  size="xs"
                  className={`h-8 gap-1.5 px-2.5 ${elementComments.mode ? "bg-surface-selected text-primary-text" : ""}`}
                  onClick={elementComments.toggle}
                  aria-pressed={elementComments.mode}
                >
                  <MessageSquarePlus className="size-4" />
                  Comment
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                onClick={toggleFullscreen}
                aria-label={fullscreenActive ? "Exit fullscreen" : "Fullscreen"}
                title={fullscreenActive ? "Exit fullscreen" : "Fullscreen"}
              >
                {fullscreenActive ? (
                  <Minimize className="size-4" />
                ) : (
                  <Maximize className="size-4" />
                )}
              </Button>
            </div>
          )}
          <TipHint
            tip="htmlComment"
            anchor={validated && !readOnly && !previewVersionId ? commentButton : null}
            active={frameSrc !== null && loadedFrameSrc === frameSrc}
            closeWhen={elementComments.mode}
          />
          {/* The placeholder covers the first load only: a new revision
              replaces the page in place, at the reader's place. */}
          {(frameSrc === null || loadedFrameSrc === null) && (
            <div
              data-perf="html-placeholder"
              className="pointer-events-none absolute inset-0 z-10 overflow-hidden bg-background"
            >
              <EditorSkeleton />
            </div>
          )}
          {frameSrc !== null && (
            <iframe
              ref={iframeRef}
              onLoad={() => setLoadedFrameSrc(frameSrc)}
              title={title}
              src={frameSrc}
              // Forms reach the page's own submit handlers; the frame's
              // form-action 'none' still stops them from sending anywhere.
              sandbox="allow-scripts allow-modals allow-forms"
              referrerPolicy="no-referrer"
              data-worktable-widget-frame="true"
              data-perf="html-frame"
              className="h-full w-full flex-1 border-0 bg-background"
            />
          )}
        </div>

        {previewVersionId && (
          <VersionPreview
            canEdit={validated && !readOnly}
            key={previewVersionId}
            kind="html"
            spaceId={spaceId}
            path={widgetId}
            revision={versionsRevision}
            sourceRevision={page?.sourceRevision}
            version={previewVersion}
            error={versionQuery.isError}
            onRetry={() => void versionQuery.refetch()}
            onBack={() => setPreviewVersionId(null)}
            onHistory={openVersions}
            onRestored={() => {
              void recheckPage()
              setPreviewVersionId(null)
            }}
          >
            {/* Fully static: the server serves snapshots with script-src 'none'
                and this sandbox omits allow-scripts as defense in depth —
                historical authored JS must not run (it could exfiltrate
                snapshot data by navigating the frame; connect-src can't stop
                navigation). */}
            <iframe
              key={previewVersionId}
              title={`${title} · Saved version`}
              src={`${widgetVersionContentUrl(spaceId, widgetId, previewVersionId)}?theme=${resolvedTheme}`}
              sandbox=""
              referrerPolicy="no-referrer"
              className="h-full w-full flex-1 border-0 bg-background"
            />
          </VersionPreview>
        )}

        <DesktopContextPanel
          open={!previewVersionId && annotationsOpen && !belowXl}
          width={384}
        >
          <AnnotationPanel
            visitorComments={page?.sharing?.visitorComments && page.sharing.visitorComments.available !== false ? {spaceId, path: page.document.path, ...page.sharing.visitorComments, contributors: docContributors(page)} : undefined}
            readOnly={readOnly}
            annotations={annotations}
            activeAnnotationId={activeAnnotationId}
            onSelectAnnotation={selectAnnotation}
            onDeselectAnnotation={() => setActiveAnnotationId(null)}
            onResolve={(annotationId) =>
              annotationMutations.resolve.mutate({ annotationId })
            }
            onReopen={(annotationId) =>
              annotationMutations.reopen.mutate(annotationId)
            }
            onReply={(annotationId, body) =>
              annotationMutations.reply.mutateAsync({ annotationId, body })
            }
            onClose={() => setAnnotationsOpen(false)}
            onCompose={(trigger) => {
              elementComments.clearDraft()
              setComposerAnchor(trigger)
              setComposerOpen(true)
            }}
            detachedIds={elementComments.detachedIds}
            detachedLabel="Page Changed"
            emptyHint="Leave a comment for this HTML doc."
            className="bg-transparent"
          />
        </DesktopContextPanel>

        <VersionHistoryPanel
          canEdit={validated && !readOnly}
          kind="html"
          spaceId={spaceId}
          path={widgetId}
          revision={versionsRevision}
          currentActor={page?.contributors?.lastEditor}
          provenance={page?.provenance}
          open={(versionsOpen || Boolean(previewVersionId)) && !belowXl}
          drawerMode={false}
          selectedVersionId={previewVersionId}
          onSelect={(id) => {
            setPreviewVersionId(id)
            setVersionsOpen(true)
            setAnnotationsOpen(false)
          }}
          onClose={() => {
            setVersionsOpen(false)
            setPreviewVersionId(null)
          }}
        />
      </div>

      {/* Both drawers cover the whole below-xl range: the desktop rail/panel
          are display:none until xl, so gating on the 768px mobile breakpoint
          would leave tablets with neither surface. */}
      {belowXl && (
        <>
          <VersionHistoryPanel
            canEdit={validated && !readOnly}
            kind="html"
            spaceId={spaceId}
            path={widgetId}
            revision={versionsRevision}
            currentActor={page?.contributors?.lastEditor}
            provenance={page?.provenance}
            open={versionsOpen}
            drawerMode
            selectedVersionId={previewVersionId}
            onSelect={(id) => {
              setPreviewVersionId(id)
              setVersionsOpen(false)
            }}
            onClose={() => setVersionsOpen(false)}
          />
          <Drawer
            open={annotationsOpen}
            onOpenChange={setAnnotationsOpen}
            repositionInputs={false}
          >
            <DrawerContent style={aboveKeyboard("86dvh")}>
              <DrawerTitle className="sr-only">Comments</DrawerTitle>
              <DrawerDescription className="sr-only">
                Annotations for this HTML doc.
              </DrawerDescription>
              <AnnotationPanel
            visitorComments={page?.sharing?.visitorComments && page.sharing.visitorComments.available !== false ? {spaceId, path: page.document.path, ...page.sharing.visitorComments, contributors: docContributors(page)} : undefined}
                readOnly={readOnly}
                annotations={annotations}
                activeAnnotationId={activeAnnotationId}
                onSelectAnnotation={selectAnnotation}
                onDeselectAnnotation={() => setActiveAnnotationId(null)}
                onResolve={(annotationId) =>
                  annotationMutations.resolve.mutate({ annotationId })
                }
                onReopen={(annotationId) =>
                  annotationMutations.reopen.mutate(annotationId)
                }
                onReply={(annotationId, body) =>
                  annotationMutations.reply.mutateAsync({ annotationId, body })
                }
                onClose={() => setAnnotationsOpen(false)}
                onCompose={(trigger) => {
              elementComments.clearDraft()
              setComposerAnchor(trigger)
              setComposerOpen(true)
            }}
                detachedIds={elementComments.detachedIds}
                detachedLabel="Page Changed"
                    emptyHint="Leave a comment for this HTML doc."
                className="max-h-[min(calc(86dvh-1.5rem),calc(var(--app-visual-viewport-height,100dvh)-2.5rem))]"
              />
            </DrawerContent>
          </Drawer>
        </>
      )}

      <CommentBox
        draft={elementDraft ?? { anchor: composerAnchor }}
        open={composerOpen && !readOnly}
        onOpenChange={(open) => {
          setComposerOpen(open)
          if (!open) elementComments.clearDraft()
        }}
        context={{ spaceId, contributors: docContributors(page) }}
        onSubmit={async (body, to, idempotencyKey) => {
          const finish = elementComments.finishWhenSaved()
          await annotationMutations.create.mutateAsync({
            target: {
              type: "widget",
              widgetId,
              ...(elementDraft
                ? {
                    ...(elementDraft.quote ? { quote: elementDraft.quote } : {}),
                    element: elementDraft.element,
                  }
                : {}),
            },
            category: "comment",
            body,
            to,
            idempotencyKey,
          })
          if (!finish()) return
          // Beside the HTML Doc only; narrower, the list would cover it.
          if (belowXl) return
          setAnnotationsOpen(true)
          setVersionsOpen(false)
          setPreviewVersionId(null)
        }}
      />
      <WidgetRenameDialog
        open={renameOpen}
        onClose={() => setRenameOpen(false)}
        spaceId={spaceId}
        widgetId={widgetId}
        onRename={handleRename}
        uses={page?.pageAccess?.uses ?? []}
        onAccess={handleAccess}
        onNetwork={handleNetwork}
      />
      <WidgetDeleteDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        widgetName={title}
        onConfirm={handleDelete}
      />
      {/* Mounted from the first open, so it closes with its animation. */}
      {imageViewer && (
        <Suspense fallback={null}>
          <ImageViewer
            open={imageViewerOpen}
            onOpenChange={setImageViewerOpen}
            images={imageViewer.images}
            index={imageViewer.index}
            onIndexChange={(index) =>
              setImageViewer((current) => current && { ...current, index })
            }
            linksToFile={false}
          />
        </Suspense>
      )}
    </div>
  )
}

function WidgetPageMeta({
  spaceId,
  widgetId,
  title,
  archived,
  annotations,
  onComment,
  overflowActions,
  sharing,
}: {
  spaceId: string
  widgetId: string
  title: string
  archived: boolean
  annotations?: PageAnnotationsAction
  /** Starts a comment, where the page has no button of its own for it. */
  onComment?: () => void
  overflowActions?: PageOverflowAction[]
  /** The page's links. */
  sharing?: DocumentSharingSummary
}) {
  const setPageMeta = useSetPageMeta()
  const activeLinks = sharing?.activeLinks
  const canCreateLinks = sharing?.canCreate

  useEffect(() => {
    setPageMeta({
      document: { spaceId, path: widgetId },
      titleOverride: title,
      secondaryAction: onComment && {
        label: "Comment",
        icon: MessageSquarePlus,
        onClick: onComment,
      },
      annotations,
      overflowActions,
      shareTarget: pageShareTarget(
        { kind: "html", spaceId, artifactKey: widgetId },
        activeLinks,
        canCreateLinks
      ),
    })
    return () => setPageMeta(null)
  }, [
    title,
    archived,
    annotations,
    onComment,
    overflowActions,
    activeLinks,
    canCreateLinks,
    spaceId,
    widgetId,
    setPageMeta,
  ])

  return null
}

function ArchivedWidgetBanner({
  onRestore,
  restoring,
  disabled = false,
}: {
  onRestore: () => void
  restoring: boolean
  /** Restoring waits for the route's check of this path. */
  disabled?: boolean
}) {
  return (
    <div className="shrink-0 border-b border-border bg-amber-50/80 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Archive className="h-4 w-4 shrink-0" />
          <span>
            This HTML doc is archived and hidden from the main HTML doc list by
            default.
          </span>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void onRestore()}
          disabled={restoring || disabled}
        >
          <RotateCcw className="mr-2 h-4 w-4" />
          {restoring ? "Restoring..." : "Restore"}
        </Button>
      </div>
    </div>
  )
}

/** The toaster inside a page in full screen, where the app's own can't show. */
const PAGE_FULLSCREEN_TOASTER = "html-doc-fullscreen"

/**
 * A page's own short message, as one of the app's toasts. The same words
 * shown again replace the one on screen instead of stacking.
 */
function showPageNotice(message: unknown, tone: unknown, fullscreen: boolean) {
  if (typeof message !== "string") return
  const text = message.trim().slice(0, 200)
  if (!text) return
  const options = {
    id: `page-notice:${text}`,
    ...(fullscreen ? { toasterId: PAGE_FULLSCREEN_TOASTER } : {}),
  }
  if (tone === "error") toast.error(text, options)
  else if (tone === "warning") toast.warning(text, options)
  else if (tone === "success") toast.success(text, options)
  else toast(text, options)
}

function WidgetDiagnostics({
  diagnostics,
}: {
  diagnostics: WidgetDiagnostic[]
}) {
  const [expanded, setExpanded] = useState(false)
  if (diagnostics.length === 0) return null

  const errorCount = diagnostics.filter(
    (diagnostic) => diagnostic.level === "error"
  ).length
  const warningCount = diagnostics.length - errorCount
  const latest = diagnostics[diagnostics.length - 1]
  const tone =
    errorCount > 0
      ? "text-destructive border-destructive/30 bg-destructive/10"
      : "text-amber-700 border-amber-500/30 bg-amber-500/10 dark:text-amber-200"
  const Icon = errorCount > 0 ? AlertTriangle : Info

  return (
    <div
      className={`m-2 shrink-0 rounded-xl border px-3 py-2 text-sm sm:m-3 ${tone}`}
    >
      <button
        type="button"
        className="flex w-full items-start gap-2 text-left"
        onClick={() => setExpanded((value) => !value)}
      >
        <Icon className="mt-0.5 size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">
            This HTML doc ran into{" "}
            {errorCount > 0
              ? `${errorCount} error${errorCount === 1 ? "" : "s"}`
              : `${warningCount} warning${warningCount === 1 ? "" : "s"}`}
          </span>
          <span className="block truncate opacity-90">{latest.message}</span>
        </span>
        <span className="shrink-0 text-xs font-medium opacity-80">
          {expanded ? "Hide" : "Details"}
        </span>
      </button>
      {expanded ? (
        <div className="mt-3 space-y-2 border-t border-current/20 pt-3">
          {diagnostics.map((diagnostic) => (
            <div
              key={diagnostic.id}
              className="rounded-lg bg-background/50 p-2"
            >
              <div className="flex items-center gap-2 text-xs font-semibold tracking-wide uppercase opacity-80">
                <span>{diagnostic.level}</span>
                <span>{diagnostic.code}</span>
              </div>
              <div className="mt-1 font-medium">{diagnostic.message}</div>
              {diagnostic.hint ? (
                <div className="mt-1 opacity-85">{diagnostic.hint}</div>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function WidgetRenameDialog({
  open,
  onClose,
  spaceId,
  widgetId,
  onRename,
  uses,
  onAccess,
  onNetwork,
}: {
  open: boolean
  onClose: () => void
  spaceId: string
  widgetId: string
  onRename: (name: string, description?: string | null) => Promise<void>
  uses: PageUse[]
  onAccess: (answer: PageAccessAnswer) => Promise<void>
  onNetwork: (allow: boolean) => Promise<void>
}) {
  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Edit HTML doc details</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            {uses.length > 0
              ? "Its name, description and what it can use."
              : "Change its name and description."}
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <WidgetDetailsEditor
          spaceId={spaceId}
          widgetId={widgetId}
          onRename={onRename}
          onClose={onClose}
          access={
            <Suspense fallback={null}>
              <PageAccessList uses={uses} onAnswer={onAccess} onNetwork={onNetwork} />
            </Suspense>
          }
        />
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

/** The page carries only the name, so the details are read when edited. */
function WidgetDetailsEditor({
  spaceId,
  widgetId,
  onRename,
  onClose,
  access,
}: {
  spaceId: string
  widgetId: string
  onRename: (name: string, description?: string | null) => Promise<void>
  onClose: () => void
  access: ReactNode
}) {
  // Read afresh each time the dialog opens and forget it when it closes, so a
  // form never starts from details someone has since changed.
  const details = useQuery({
    queryKey: [...queryKeys.widget(spaceId, widgetId), "details"],
    queryFn: () => getWidget(spaceId, widgetId),
    gcTime: 0,
    retry: false,
  })
  if (details.data) {
    return (
      <WidgetRenameDialogForm
        widget={details.data}
        onRename={onRename}
        onClose={onClose}
        access={access}
      />
    )
  }
  return (
    <>
      <ResponsiveDialogBody>
        <div className="flex min-h-28 flex-col items-center justify-center gap-3 text-center">
          {details.isError ? (
            <>
              <p className="text-sm text-muted-foreground" role="status">
                Couldn’t load the details.
              </p>
              <Button
                type="button"
                variant="outline"
                disabled={details.isFetching}
                onClick={() => void details.refetch()}
              >
                Retry
              </Button>
            </>
          ) : (
            <Loader2 className="size-5 animate-spin text-muted-foreground" />
          )}
        </div>
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button disabled>Save</Button>
      </ResponsiveDialogFooter>
    </>
  )
}

function WidgetRenameDialogForm({
  widget,
  onRename,
  onClose,
  access,
}: {
  widget: WidgetFile
  onRename: (name: string, description?: string | null) => Promise<void>
  onClose: () => void
  access: ReactNode
}) {
  const [name, setName] = useState(widget.name)
  const [description, setDescription] = useState(widget.description ?? "")
  const [pending, setPending] = useState(false)

  const changed =
    name.trim() !== widget.name ||
    description.trim() !== (widget.description ?? "")
  const canRename = name.trim().length > 0 && changed && !pending
  const handleRename = async () => {
    if (!canRename) return
    setPending(true)
    try {
      await onRename(name.trim(), description.trim() || null)
      onClose()
    } finally {
      setPending(false)
    }
  }

  return (
    <>
      <ResponsiveDialogBody>
        <div className="space-y-2">
          <label htmlFor="widget-detail-name" className="text-sm font-medium">
            HTML doc name
          </label>
          <Input
            id="widget-detail-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="space-y-2">
          <label
            htmlFor="widget-detail-description"
            className="text-sm font-medium"
          >
            Description{" "}
            <span className="font-normal text-muted-foreground">optional</span>
          </label>
          <Input
            id="widget-detail-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        {access}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={handleRename} disabled={!canRename}>
          {pending ? "Saving…" : "Save"}
        </Button>
      </ResponsiveDialogFooter>
    </>
  )
}

function WidgetDeleteDialog({
  open,
  onClose,
  widgetName,
  onConfirm,
}: {
  open: boolean
  onClose: () => void
  widgetName: string
  onConfirm: () => Promise<void>
}) {
  const [pending, setPending] = useState(false)
  const handleConfirm = async () => {
    setPending(true)
    try {
      await onConfirm()
      onClose()
    } finally {
      setPending(false)
    }
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Delete HTML doc</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Delete{" "}
            <span className="font-medium text-foreground">{widgetName}</span>{" "}
            from this space?
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          <p className="text-sm text-muted-foreground">
            This removes the HTML doc files and cannot be undone. Archive it
            instead if you may need it later.
          </p>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={handleConfirm}
            disabled={pending}
          >
            {pending ? "Deleting…" : "Delete"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
