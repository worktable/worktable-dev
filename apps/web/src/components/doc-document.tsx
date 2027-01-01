import { guestSpace } from "@/lib/guest-space"
import { useVisitorCommentsPanel } from "@/hooks/use-visitor-comments-panel"
import { useVersionSnapshot } from "@/lib/version-history"
import {
  VersionHistoryPanel,
  VersionPreview,
} from "@/components/document/version-history"
import { RUNTIME_BASE_PATH } from "@/lib/runtime-path"
import { browserTeamMemberId } from "@/lib/team-context"
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react"
import { useNavigate, useRouter } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import {
  Archive,
  Copy,
  Download,
  RotateCcw,
  History,
  Printer,
  ArrowRightLeft,
  Library as LibraryIcon,
  Pencil,
} from "lucide-react"
import { docQueryKeys } from "@/lib/docs-queries"
import { documentQueryKeys, useDocumentContent } from "@/lib/documents-queries"
import { DocumentStatus, useDocumentCheckFailed } from "@/lib/use-document-open"
import type { DocumentRendererProps } from "@/lib/document-renderers"
import type { DocumentOpenHint } from "@/lib/document-rows"
import {
  firstHeadingText,
  isCollaborativeSave,
  isLiveDocumentSynced,
  registerLiveDocument,
} from "@/lib/live-documents"
import {
  useAnnotationMutations,
  useDocAnnotations,
} from "@/lib/annotations-queries"
import type {
  Annotation,
  DocumentPage,
  DocumentPageResult,
  DocumentSharingSummary,
  PassageSelector,
} from "@worktable/types"
import {
  convertDoc,
  convertDocToMarkdown,
  exportDocMarkdown,
  downloadDocMarkdown,
  createDoc,
} from "@/lib/docs-api"
import { mutateDocument } from "@/lib/documents-api"
import { workspaceCollaborationCacheKey } from "@/lib/collaboration-cache"
import { HttpError } from "@/lib/http"
import { copyText } from "@/lib/clipboard"
import { useSpaceEvents } from "@/hooks/use-space-events"
import {
  pageShareTarget,
  useSetPageMeta,
  type PageAnnotationsAction,
  type PageOverflowAction,
  type PageSecondaryAction,
} from "@/hooks/use-page-meta"
import { MediaBlockHost } from "@/components/editor/media-block-host"
import { useTheme } from "@/components/theme-provider"
import { DocumentPreview } from "@/components/editor/document-preview"
import { useDocName, useNameFromTitleOnLeave } from "@/hooks/use-doc-name"
import { takeJustCreated } from "@/hooks/use-new-doc"
import { DocumentByline } from "@/components/document/document-byline"
import { TemporaryDocTip } from "@/components/help/temporary-doc-tip"
import { useBylineState, type BylineState } from "@/hooks/use-byline-state"
import { useTemporaryArchiveLabel } from "@/hooks/use-document-organize"
import { useEditorFiles } from "@/hooks/use-editor-files"
import { useEditorLinks } from "@/hooks/use-editor-links"
import {
  useDeploymentInfo,
  useSkillLibrariesEnabled,
} from "@/hooks/use-deployment-info"
import { EditorSkeleton } from "@/components/editor/editor-skeleton"
import { StandInControls } from "@/components/editor/stand-in-controls"
import { MarkdownViewer } from "@/components/editor/markdown-viewer"
import { ConfirmDialog } from "@worktable/ui/components/confirm-dialog"
import {
  readingPlace,
  restoreReadingPlace,
  type ReadingPlace,
} from "@/components/editor/reading-place"
import { AnnotationPanel } from "@/components/annotations/annotation-panel"
import { DesktopContextPanel } from "@/components/desktop-context-panel"
import type { AnnotationDraft } from "@/components/annotations/annotation-composer"
import { CommentBox } from "@/components/annotations/comment-box"
import { PassageCommenting } from "@/components/annotations/passage-commenting"
import { docContributors } from "@/lib/comment-recipients"
import { usePassageComments } from "@/components/annotations/use-passage-comments"
import {
  useMarkOriginal,
  originalPassage,
  versionCommentedOn,
} from "@/components/annotations/original-passage"
import { Button } from "@worktable/ui/components/button"
import type { DocumentStatusState } from "@worktable/ui/components/document-status"
import { preloadableComponent } from "@worktable/ui/lib/preloadable-component"
import {
  aboveKeyboard,
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@worktable/ui/components/drawer"
import { toast } from "@worktable/ui/components/sonner"
import { versionFilesAt } from "@/lib/file-embeds"
import * as Y from "yjs"
import { WebsocketProvider } from "y-websocket"
import { IndexeddbPersistence } from "y-indexeddb"

// Lazy-load the editor (pulls in BlockNote, Mermaid, Shiki)
type LoadedEditorProps = ComponentProps<
  typeof import("@/components/editor/editor").Editor
>
type EditorHandle = import("@/components/editor/editor").EditorHandle
type EditorPassages = import("@/components/editor/editor").EditorPassages
type EditorFiles = import("@/components/editor/editor").EditorFiles
type EditorLinks = import("@/components/editor/editor").EditorLinks

/** The skills a Doc is now; its page also lists removed ones, for the Library. */
const inLibrary = (
  page: { skills?: DocumentPage["skills"] } | null | undefined
) => page?.skills?.filter((skill) => !skill.removed)

const editor = preloadableComponent<LoadedEditorProps>(() =>
  import("@/components/editor/editor").then((module) => ({
    default: module.Editor,
  }))
)
const Editor = editor.Component

export function preloadDocEditor(formatId?: string): Promise<unknown> {
  return formatId === "worktable.rich-text"
    ? editor.preload()
    : Promise.resolve()
}

export function DocDocumentRenderer({
  spaceId,
  documentPath,
  formatId,
  page,
  preview,
  afterTitle,
}: DocumentRendererProps) {
  // This is a download hint only. The editor and its room wait for the
  // route's check of this path.
  useEffect(() => {
    void preloadDocEditor(formatId).catch(() => {})
  }, [formatId])
  return (
    <DocEditorPage
      key={`${spaceId}/${documentPath}`}
      spaceId={spaceId}
      docPath={documentPath}
      page={page}
      preview={preview ?? null}
      afterTitle={afterTitle}
    />
  )
}

// ── Sync Status Pill ─────────────────────────────────────────

type SyncState = "connecting" | "synced" | "disconnected"

/** How long the reader's own edits wait unsent before "Syncing" shows. */
const UNSENT_EDITS_MS = 1000

/**
 * Speaks up only when the reader needs to know: "Offline" when the
 * connection drops, "Syncing" when their own edits have waited a second to
 * reach the server, and "Synced" once either clears. Opening a Doc says
 * nothing: its content, or the skeleton that names itself, is already on
 * screen, and edits made before the room connects are kept and sent.
 */
function SyncStatusPill({ provider }: { provider: WebsocketProvider | null }) {
  const checkFailed = useDocumentCheckFailed()
  const [state, setState] = useState<SyncState>("connecting")
  // When the reader's first edit not yet on the server was made.
  const [unsentSince, setUnsentSince] = useState<number | null>(null)
  // The unsent edit that has waited long enough to mention.
  const [slowSince, setSlowSince] = useState<number | null>(null)
  // A problem was shown, so its end is worth saying.
  const [troubled, setTroubled] = useState(false)

  useEffect(() => {
    if (!provider) {
      setState("connecting")
      return
    }
    const onSync = (isSynced: boolean) => {
      setState(isSynced ? "synced" : "connecting")
      if (isSynced) setUnsentSince(null)
    }
    const onStatus = ({ status }: { status: string }) => {
      if (status === "connected") {
        // Will flip to synced once sync event fires
      } else if (status === "connecting") {
        setState("connecting")
      } else if (status === "disconnected") {
        setState("disconnected")
      }
    }
    // An update the provider did not bring is the reader's own edit (the
    // browser cache has loaded before the provider exists).
    const onUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === provider || provider.synced) return
      setUnsentSince((since) => since ?? Date.now())
    }

    provider.on("sync", onSync)
    provider.on("status", onStatus)
    provider.doc.on("update", onUpdate)

    // Set initial state
    if (provider.synced) {
      setState("synced")
    } else {
      setState("connecting")
    }

    return () => {
      provider.off("sync", onSync)
      provider.off("status", onStatus)
      provider.doc.off("update", onUpdate)
    }
  }, [provider])

  useEffect(() => {
    if (unsentSince === null || state === "synced") return
    const timer = setTimeout(
      () => setSlowSince(unsentSince),
      Math.max(0, unsentSince + UNSENT_EDITS_MS - Date.now())
    )
    return () => clearTimeout(timer)
  }, [unsentSince, state])
  const slow = unsentSince !== null && slowSince === unsentSince

  const displayState: DocumentStatusState | null =
    state === "disconnected"
      ? "offline"
      : state === "synced"
        ? troubled
          ? "synced"
          : null
        : slow
          ? "syncing"
          : null

  if ((displayState === "offline" || displayState === "syncing") && !troubled)
    setTroubled(true)
  useEffect(() => {
    if (displayState !== "synced") return
    const timer = setTimeout(() => setTroubled(false), 1800)
    return () => clearTimeout(timer)
  }, [displayState])

  if (displayState === null || checkFailed) return null
  return <DocumentStatus state={displayState} />
}

// ── Main Page ────────────────────────────────────────────────

/**
 * Publishes the document's header meta. Takes primitives so a re-read of the
 * same document, or a save that only moves its metadata, does not set it again.
 * Actions that change the document appear once the route's check has
 * validated the path; callers leave them out before.
 */
function DocPageMeta({
  spaceId,
  docPath,
  libraryTitle,
  skillId,
  onVersionHistory,
  onConvertToMarkdown,
  onCopyMarkdown,
  onDownload,
  onRecoverOfflineEdits,
  secondaryAction,
  annotations,
  sharing,
}: {
  spaceId: string
  docPath: string
  /** The Doc's title, when the reader can add it to a library. */
  libraryTitle?: string
  /** The skill the Doc is already, if any. */
  skillId?: string
  onVersionHistory?: () => void
  onConvertToMarkdown?: () => void
  onCopyMarkdown?: () => void
  onDownload?: () => void
  onRecoverOfflineEdits?: () => void
  secondaryAction?: PageSecondaryAction
  annotations?: PageAnnotationsAction
  /** The page's links. */
  sharing?: DocumentSharingSummary
}) {
  const setPageMeta = useSetPageMeta()
  const navigate = useNavigate()
  const activeLinks = sharing?.activeLinks
  const canCreateLinks = sharing?.canCreate
  const skillLibraries = useSkillLibrariesEnabled()
  const [addingToLibrary, setAddingToLibrary] = useState(false)
  const offerLibrary = skillLibraries && libraryTitle !== undefined
  const overflowActions = useMemo<PageOverflowAction[]>(() => {
    const actions: PageOverflowAction[] = []

    if (onRecoverOfflineEdits) {
      actions.push({
        id: "recover-offline-edits",
        label: "Recover Offline Edits",
        icon: RotateCcw,
        onSelect: onRecoverOfflineEdits,
      })
    }

    if (onVersionHistory) {
      actions.push({
        id: "version-history",
        label: "Version History",
        icon: History,
        onSelect: onVersionHistory,
      })
    }
    if (onConvertToMarkdown) {
      actions.push({
        id: "convert-to-markdown",
        label: "Save Markdown",
        icon: ArrowRightLeft,
        onSelect: onConvertToMarkdown,
        separatorBefore: actions.length > 0,
      })
    }
    if (onCopyMarkdown) {
      actions.push({
        id: "copy-markdown",
        label: "Copy Markdown",
        icon: Copy,
        onSelect: onCopyMarkdown,
        separatorBefore: actions.length > 0 && !onConvertToMarkdown,
      })
    }
    if (onDownload) {
      actions.push(
        {
          id: "download-markdown",
          label: "Download Markdown",
          icon: Download,
          onSelect: onDownload,
        },
        {
          id: "print-pdf",
          label: "Print PDF",
          icon: Printer,
          onSelect: () => window.print(),
        }
      )
    }
    if (offerLibrary) {
      actions.push({
        id: "library",
        label: skillId ? "In Library" : "Add to Library",
        icon: LibraryIcon,
        onSelect: skillId
          ? () =>
              void navigate({ to: "/library/$", params: { _splat: skillId } })
          : () => setAddingToLibrary(true),
        separatorBefore: actions.length > 0,
      })
    }

    return actions
  }, [
    navigate,
    offerLibrary,
    onConvertToMarkdown,
    onCopyMarkdown,
    onDownload,
    onRecoverOfflineEdits,
    onVersionHistory,
    skillId,
  ])

  useEffect(() => {
    setPageMeta({
      // The byline under the title carries the lifetime chip.
      document: { spaceId, path: docPath, lifetimeInPage: true },
      overflowActions,
      secondaryAction,
      annotations,
      shareTarget: pageShareTarget(
        { kind: "doc", spaceId, artifactKey: docPath },
        activeLinks,
        canCreateLinks
      ),
    })

    return () => setPageMeta(null)
  }, [
    docPath,
    overflowActions,
    secondaryAction,
    annotations,
    activeLinks,
    canCreateLinks,
    spaceId,
    setPageMeta,
  ])

  if (!addingToLibrary || libraryTitle === undefined) return null
  return (
    <Suspense fallback={null}>
      <AddToLibraryDialog
        spaceId={spaceId}
        docPath={docPath}
        title={libraryTitle}
        onClose={() => setAddingToLibrary(false)}
      />
    </Suspense>
  )
}

const AddToLibraryDialog = lazy(() =>
  import("@/components/library/add-to-library-dialog").then((module) => ({
    default: module.AddToLibraryDialog,
  }))
)

function DocEditorPage({
  spaceId,
  docPath,
  page,
  preview,
  afterTitle,
}: {
  spaceId: string
  docPath: string
  /** The route's check of this path; null while it opens as a preview. */
  page: DocumentPage | null
  preview: DocumentOpenHint | null
  /** Takes the byline's place under the title. */
  afterTitle?: ReactNode
}) {
  const router = useRouter()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const spaceEvents = useSpaceEvents(spaceId)
  const validated = page !== null
  const formatId = page ? page.document.format.id : preview?.formatId
  const revision = page ? page.revision : preview?.revision
  const archived = page
    ? Boolean(page.document.archived)
    : Boolean(preview?.archived)
  // Until the check lands, the page the tab last read gives the files'
  // versions, so the stand-in loads them from the browser's cache too.
  const fileVersions = page ? page.embeds : preview?.embeds

  const [converting, setConverting] = useState(false)
  const [convertingToMarkdown, setConvertingToMarkdown] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [offlineRecoveryCacheKey, setOfflineRecoveryCacheKey] = useState<
    string | null
  >(null)
  const [recoveringOfflineEdits, setRecoveringOfflineEdits] = useState(false)
  const [recoveryScanVersion, setRecoveryScanVersion] = useState(0)

  // Keyed on the epochs alone: a save that moves only metadata rescans nothing.
  const collaborationEpoch = page?.collaboration?.epoch
  const epochHistory = page?.collaboration?.cacheEpochHistory
  useEffect(() => {
    if (!collaborationEpoch) return
    let cancelled = false
    const epochs = epochHistory ?? []
    const findRecovery = async () => {
      for (const epoch of epochs) {
        const cacheKey = workspaceCollaborationCacheKey(
          spaceId,
          docPath,
          collaborationEpoch,
          epoch
        )
        if (
          localStorage.getItem(offlineRecoveryMarker(cacheKey)) === "handled"
        ) {
          continue
        }
        if (await indexedDbExists(cacheKey)) {
          if (!cancelled) setOfflineRecoveryCacheKey(cacheKey)
          return
        }
      }
      if (!cancelled) setOfflineRecoveryCacheKey(null)
    }
    void findRecovery()
    return () => {
      cancelled = true
    }
  }, [collaborationEpoch, epochHistory, docPath, recoveryScanVersion, spaceId])

  const recoverOfflineEdits = useCallback(async () => {
    if (!offlineRecoveryCacheKey || recoveringOfflineEdits) return
    setRecoveringOfflineEdits(true)
    const recoveryDoc = new Y.Doc()
    const recoveryStore = new IndexeddbPersistence(
      offlineRecoveryCacheKey,
      recoveryDoc
    )
    try {
      await recoveryStore.whenSynced
      const { blocksFromCollaborationDoc } =
        await import("@/components/editor/editor")
      const blocks = await blocksFromCollaborationDoc(recoveryDoc)
      if (blocks.length === 0) {
        localStorage.setItem(
          offlineRecoveryMarker(offlineRecoveryCacheKey),
          "handled"
        )
        toast.info("No offline edits found")
      } else {
        const title = `${docPath.split("/").filter(Boolean).at(-1) || "Doc"} offline edits`
        const recovered = await createDoc(spaceId, title, blocks)
        localStorage.setItem(
          offlineRecoveryMarker(offlineRecoveryCacheKey),
          "handled"
        )
        await queryClient.invalidateQueries({
          queryKey: docQueryKeys.docs(spaceId),
        })
        toast.success("Offline edits recovered")
        await navigate({
          to: "/spaces/$spaceId/documents/$",
          params: { spaceId, _splat: recovered.path },
        })
      }
      setOfflineRecoveryCacheKey(null)
      setRecoveryScanVersion((value) => value + 1)
    } catch (error) {
      console.error("Offline edit recovery failed:", error)
      toast.error("Couldn’t recover offline edits. Try again.")
    } finally {
      recoveryStore.destroy()
      recoveryDoc.destroy()
      setRecoveringOfflineEdits(false)
    }
  }, [
    docPath,
    navigate,
    offlineRecoveryCacheKey,
    queryClient,
    recoveringOfflineEdits,
    spaceId,
  ])

  const recoverOfflineEditsAction = useMemo(
    () =>
      offlineRecoveryCacheKey && !recoveringOfflineEdits
        ? () => void recoverOfflineEdits()
        : undefined,
    [offlineRecoveryCacheKey, recoveringOfflineEdits, recoverOfflineEdits]
  )

  useEffect(() => {
    if (!offlineRecoveryCacheKey) return
    toast.info("Offline edits are available", {
      id: `offline-recovery-${spaceId}-${docPath}`,
      duration: 15_000,
      action: {
        label: "Recover",
        onClick: () => void recoverOfflineEdits(),
      },
    })
  }, [docPath, offlineRecoveryCacheKey, recoverOfflineEdits, spaceId])

  // A synced editing session already holds every collaborative save,
  // including its own, so their echoes only move the check's save marker
  // (the base a reconnect sends) and revision forward. Any other change to
  // this document refreshes the check (lib/ws.ts); new content follows its
  // revision.
  useEffect(() => {
    return spaceEvents.subscribe((msg) => {
      if (
        msg.type !== "doc_update" ||
        msg.docPath !== docPath ||
        !isLiveDocumentSynced(spaceId, docPath) ||
        !isCollaborativeSave(msg)
      ) {
        return
      }
      const saved = (msg.data ?? {}) as {
        provenance?: DocumentPage["provenance"]
        revision?: string
      }
      queryClient.setQueryData<DocumentPageResult>(
        documentQueryKeys.page(spaceId, docPath),
        (current) =>
          current?.kind === "document"
            ? {
                ...current,
                ...(saved.provenance ? { provenance: saved.provenance } : {}),
                ...(saved.revision ? { revision: saved.revision } : {}),
              }
            : current
      )
    })
  }, [spaceEvents, queryClient, spaceId, docPath])

  // Converting changes the format and the revision: check the path again.
  const recheck = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: documentQueryKeys.page(spaceId, docPath),
        exact: true,
      }),
      queryClient.invalidateQueries({
        queryKey: docQueryKeys.docs(spaceId),
      }),
    ])
    await router.invalidate()
  }, [docPath, queryClient, router, spaceId])

  // What the Markdown page showed when Edit was pressed, for the rich page
  // to open on. Taken once, by the page that opens after converting.
  const opening = useRef<{ docPath: string; value: DocOpening } | null>(null)
  const takeOpening = useCallback(() => {
    const value =
      opening.current?.docPath === docPath ? opening.current.value : null
    opening.current = null
    return value
  }, [docPath])

  const handleConvert = useCallback(
    async (from: DocOpening) => {
      setConverting(true)
      // Set first: the change's event can bring the rich page before the
      // response does.
      opening.current = { docPath, value: from }
      try {
        await convertDoc(spaceId, docPath)
        await recheck()
      } catch (err) {
        opening.current = null
        console.error("Conversion failed:", err)
        toast.error("Couldn’t edit this doc. Try again.")
      } finally {
        setConverting(false)
      }
    },
    [spaceId, docPath, recheck]
  )

  const handleConvertToMarkdown = useCallback(async () => {
    setConvertingToMarkdown(true)
    try {
      await convertDocToMarkdown(spaceId, docPath)
      await recheck()
      toast.success("Markdown saved")
    } catch (err) {
      console.error("Saving as Markdown failed:", err)
      toast.error(
        err instanceof HttpError && (err.status === 409 || err.status === 422)
          ? err.message
          : "Couldn’t save Markdown. Try again."
      )
    } finally {
      setConvertingToMarkdown(false)
    }
  }, [spaceId, docPath, recheck])

  const handleRestore = useCallback(async () => {
    setRestoring(true)
    try {
      // The same call that archived it, so a Doc's folder comes back with it.
      await mutateDocument(spaceId, "restore", docPath)
      await router.invalidate()
      toast.success("Doc restored")
    } catch (err) {
      console.error("Restore failed:", err)
      toast.error("Couldn’t restore this doc. Try again.")
    } finally {
      setRestoring(false)
    }
  }, [spaceId, docPath, router])

  const handleCopyMarkdown = useCallback(() => {
    exportDocMarkdown(spaceId, docPath)
      .then(copyText)
      .then(() => toast.success("Copied as Markdown"))
      .catch((err) => {
        console.error("Copy failed:", err)
        toast.error("Couldn’t copy this doc. Try again.")
      })
  }, [spaceId, docPath])

  // No success toast: the browser's own download UI is the confirmation.
  const handleDownload = useCallback(() => {
    downloadDocMarkdown(spaceId, docPath).catch((err) => {
      console.error("Download failed:", err)
      toast.error("Couldn’t download this doc. Try again.")
    })
  }, [spaceId, docPath])

  if (!formatId) return <EditorSkeleton />

  if (formatId === "worktable.markdown") {
    return (
      <MarkdownDocPage
        readOnly={!page || page.capabilities.edit === false}
        spaceId={spaceId}
        docPath={docPath}
        page={page}
        fileVersions={fileVersions}
        archived={archived}
        validated={validated}
        revision={revision}
        onRestore={handleRestore}
        restoring={restoring}
        onConvert={
          page?.capabilities.edit === false ? undefined : handleConvert
        }
        converting={converting}
        onCopyMarkdown={handleCopyMarkdown}
        onDownload={handleDownload}
        onRecoverOfflineEdits={recoverOfflineEditsAction}
        afterTitle={afterTitle}
      />
    )
  }

  return (
    <MediaBlockHost key={JSON.stringify([spaceId, docPath])}>
      <BlockNoteDocPage
        spaceId={spaceId}
        docPath={docPath}
        takeOpening={takeOpening}
        archived={archived}
        readOnly={!page || page.capabilities.edit === false}
        page={page}
        fileVersions={fileVersions}
        revision={revision}
        onRestore={handleRestore}
        restoring={restoring}
        onConvertToMarkdown={
          !archived && page?.capabilities.edit !== false
            ? handleConvertToMarkdown
            : undefined
        }
        convertingToMarkdown={convertingToMarkdown}
        onCopyMarkdown={handleCopyMarkdown}
        onDownload={handleDownload}
        onRecoverOfflineEdits={recoverOfflineEditsAction}
        afterTitle={afterTitle}
      />
    </MediaBlockHost>
  )
}

/** The scrolling pane of what shows while a rich Doc opens. */
function standInRoot(standIn: HTMLElement | null) {
  return standIn?.querySelector(
    "[data-document-preview], [data-document-scroll-root]"
  )
}

/**
 * A rich Doc for a reader without edit access. The saved preview shows at
 * once; the read-only editor is built from the same content behind it and
 * takes over once it has drawn, so the whole Doc reads as everyone else sees
 * it: links open, files and pictures open in their viewers, diagrams draw and
 * code copies. A newer saved version updates the editor in place.
 */
function ReadOnlyRichDoc({
  content,
  titlePlaceholder,
  afterTitle,
  files,
  links,
  mediaPlayer,
  editorAllowed,
  largeDocument,
  held,
}: {
  content: unknown[]
  titlePlaceholder: string
  afterTitle: ReactNode
  files: EditorFiles | undefined
  links: EditorLinks
  mediaPlayer: boolean
  /** The editor learns once what it can do with files, so it waits to know. */
  editorAllowed: boolean
  largeDocument: boolean
  /** A press on the preview is under way; the editor waits for it to end. */
  held: boolean
}) {
  const { resolvedTheme } = useTheme()
  const frameRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  // Mounted only once its code is in, so loading it never suspends the page.
  const [loaded, setLoaded] = useState(false)
  const [ready, setReady] = useState(false)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    // A failed download is tried again, sooner when the connection is back;
    // the preview reads meanwhile.
    let current = true
    let timer = 0
    let attempt = 0
    const load = () => {
      window.clearTimeout(timer)
      editor.preload().then(
        () => {
          if (current) setLoaded(true)
        },
        () => {
          if (!current) return
          attempt += 1
          timer = window.setTimeout(load, Math.min(30_000, 1000 * 2 ** attempt))
        }
      )
    }
    load()
    window.addEventListener("online", load)
    return () => {
      current = false
      window.clearTimeout(timer)
      window.removeEventListener("online", load)
    }
  }, [])
  const title = useMemo(
    () => ({ placeholder: titlePlaceholder, focus: false }),
    [titlePlaceholder]
  )
  const handleReady = useCallback(() => setReady(true), [])
  useEffect(() => {
    if (!ready || held || shown) return
    const preview = frameRef.current?.querySelector<HTMLElement>(
      "[data-document-preview]"
    )
    const editorRoot = frameRef.current?.querySelector(
      ".worktable-editor-scroll-root"
    )
    // The reader keeps their place if they scrolled the preview.
    const at = preview && preview.scrollTop > 1 ? readingPlace(preview) : null
    if (!at || !editorRoot) return setShown(true)
    restoreReadingPlace(editorRoot, at)
    const frame = requestAnimationFrame(() => {
      restoreReadingPlace(editorRoot, at)
      setShown(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [ready, held, shown])
  return (
    <div ref={frameRef} className="relative h-full">
      {/* Kept, hidden, once the editor shows, so a viewer opened from the
          preview stays open. */}
      <div
        ref={previewRef}
        className={shown ? "hidden" : "absolute inset-0 z-10"}
      >
        <StandInControls frameRef={previewRef} resolve={files?.resolve} />
        {shown ? null : (
          <DocumentPreview
            showStatus={false}
            content={content}
            titlePlaceholder={titlePlaceholder}
            afterTitle={afterTitle}
            resolveUrl={files?.resolve}
            mediaPlayer={mediaPlayer}
            theme={resolvedTheme}
          />
        )}
      </div>
      {loaded && editorAllowed && (
        <div
          className={`h-full ${largeDocument ? "worktable-large-document" : ""} ${shown ? "" : "invisible"}`}
          inert={!shown}
          aria-hidden={!shown}
        >
          <Editor
            initialContent={content as never[]}
            editable={false}
            title={title}
            afterTitle={afterTitle}
            files={files}
            links={links}
            onReady={handleReady}
          />
        </div>
      )}
    </div>
  )
}

/** A Markdown Doc as it was showing when Edit was pressed. */
interface DocOpening {
  markdown: string
  place: ReadingPlace | null
}

/** Content the server could not serve for a Doc it listed. */
function DocUnavailable({ docPath }: { docPath: string }) {
  return (
    <div
      data-document-state
      className="flex h-full items-center justify-center"
    >
      <div className="text-center">
        <p className="text-lg font-medium text-muted-foreground">
          Doc not found
        </p>
        <p className="mt-1 text-sm text-muted-foreground/60">
          The doc &ldquo;{docPath}&rdquo; does not exist in this space.
        </p>
      </div>
    </div>
  )
}

function ArchivedDocBanner({
  archived,
  onRestore,
  restoring,
  readOnly = false,
  disabled,
}: {
  archived: boolean
  readOnly?: boolean
  onRestore: () => void
  restoring: boolean
  /** Restoring waits for the route's check of this path. */
  disabled: boolean
}) {
  if (!archived) return null

  return (
    <div className="border-b border-border bg-amber-50/80 px-4 py-3 text-sm text-amber-950 dark:bg-amber-950/30 dark:text-amber-100 print:hidden">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Archive className="h-4 w-4 shrink-0" />
          <span>
            This doc is archived and hidden from the main doc list by default.
          </span>
        </div>
        {!readOnly && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void onRestore()}
            disabled={restoring || disabled}
          >
            <RotateCcw className="mr-2 h-4 w-4" />
            {restoring ? "Restoring..." : "Restore"}
          </Button>
        )}
      </div>
    </div>
  )
}

function MarkdownDocPage({
  readOnly,
  spaceId,
  docPath,
  page,
  fileVersions,
  archived,
  validated,
  revision,
  onRestore,
  restoring,
  onConvert,
  converting,
  onCopyMarkdown,
  onDownload,
  onRecoverOfflineEdits,
  afterTitle,
}: {
  readOnly?: boolean
  spaceId: string
  docPath: string
  page: DocumentPage | null
  /** The versions of the Doc's files, known before the page check lands. */
  fileVersions?: Readonly<Record<string, string>>
  archived: boolean
  validated: boolean
  revision: string | undefined
  onRestore: () => void
  restoring: boolean
  onConvert?: (from: DocOpening) => void
  converting: boolean
  onCopyMarkdown?: () => void
  onDownload?: () => void
  onRecoverOfflineEdits?: () => void
  afterTitle?: ReactNode
}) {
  const contentQuery = useDocumentContent(spaceId, docPath, revision, validated)
  const content = contentQuery.data?.content
  const readingRef = useRef<HTMLDivElement>(null)
  // Edit makes this a rich Doc, so it asks first; this is where it was.
  const [confirmingEdit, setConfirmingEdit] = useState<DocOpening | null>(null)
  const secondaryAction = useMemo<PageSecondaryAction | undefined>(
    () =>
      validated && onConvert && typeof content === "string"
        ? {
            label: "Edit",
            displayLabel: "Edit",
            icon: Pencil,
            pending: converting,
            onClick: () => {
              const root = readingRef.current?.querySelector(
                "[data-document-scroll-root]"
              )
              setConfirmingEdit({
                markdown: content,
                place: root ? readingPlace(root) : null,
              })
            },
          }
        : undefined,
    [content, converting, onConvert, validated]
  )
  const queryClient = useQueryClient()
  const [annotationsOpen, setAnnotationsOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null)
  const versionQuery = useVersionSnapshot(
    "doc",
    spaceId,
    docPath,
    previewVersionId
  )
  const previewVersion = versionQuery.data
  const links = useEditorLinks(spaceId, docPath)
  // An old version shows its files as they were when it was saved.
  const readingFiles = useEditorFiles(spaceId, docPath, {
    upload: false,
    ...(previewVersion ? { at: versionFilesAt(previewVersion) } : {}),
  })
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(
    null
  )
  useVisitorCommentsPanel(
    page?.sharing?.visitorComments,
    setAnnotationsOpen,
    setVersionsOpen,
    annotationsOpen,
    setActiveAnnotationId
  )
  // The selected comment belongs to the open panel: closing it lets go.
  if (!annotationsOpen && activeAnnotationId !== null)
    setActiveAnnotationId(null)
  const [belowXl, setBelowXl] = useState(false)
  const annotationsQuery = useDocAnnotations(spaceId, docPath, true)
  const annotationMutations = useAnnotationMutations(spaceId, docPath)
  const commentContext = useMemo(
    () => ({ spaceId, docPath, contributors: docContributors(page) }),
    [spaceId, docPath, page]
  )
  const annotations = annotationsQuery.data?.annotations ?? []
  const openAnnotationCount = annotations.filter(
    (annotation) => annotation.status !== "resolved"
  ).length
  const annotationsAction = useMemo<PageAnnotationsAction>(
    () => ({
      count: openAnnotationCount,
      open: annotationsOpen,
      onToggle: () => {
        if (!annotationsOpen) {
          setPreviewVersionId(null)
          setVersionsOpen(false)
        }
        setAnnotationsOpen(!annotationsOpen)
      },
    }),
    [annotationsOpen, openAnnotationCount]
  )
  const openVersions = useCallback(() => {
    setVersionsOpen(true)
    setAnnotationsOpen(false)
  }, [])
  const clearActiveAnnotation = useCallback(
    () => setActiveAnnotationId(null),
    []
  )
  // Original: the version a comment was written on, its passage marked.
  const originalRef = useRef<HTMLDivElement>(null)
  const [original, setOriginal] = useState<PassageSelector | null>(null)
  useMarkOriginal(originalRef, previewVersionId ? original : null)
  const showOriginal = useCallback(
    async (annotation: Annotation) => {
      try {
        const versionId = await versionCommentedOn(spaceId, docPath, annotation)
        if (!versionId) throw new Error("No versions")
        setOriginal(originalPassage(annotation))
        setPreviewVersionId(versionId)
        // Narrower, the version takes the screen; the lists would cover it.
        setVersionsOpen(!belowXl)
        if (belowXl) setAnnotationsOpen(false)
      } catch {
        toast.error("Couldn't open the original")
      }
    },
    [spaceId, docPath, belowXl]
  )
  const selectAnnotation = useCallback((annotation: Annotation) => {
    setActiveAnnotationId(annotation.id)
    setAnnotationsOpen(true)
    setVersionsOpen(false)
    setPreviewVersionId(null)
  }, [])

  useEffect(() => {
    const mql = window.matchMedia("(max-width: 1279px)")
    const update = () => setBelowXl(mql.matches)
    update()
    mql.addEventListener("change", update)
    return () => mql.removeEventListener("change", update)
  }, [])

  // Comments on a passage: select text in the Doc as it reads, no Edit needed.
  const canComment = validated && canCommentOn(page, readOnly)
  const passages = usePassageComments({
    rootRef: readingRef,
    ready: typeof content === "string",
    annotations,
    activeAnnotationId,
    onSelectAnnotation: selectAnnotation,
    onDeselect: clearActiveAnnotation,
  })
  const focusAnnotation = (annotation: Annotation) => {
    selectAnnotation(annotation)
    passages.reveal(annotation.id)
  }
  const emptyHint = canComment ? "Select text to comment on it." : ""

  if (typeof content !== "string") {
    return contentQuery.isError ? (
      <DocUnavailable docPath={docPath} />
    ) : (
      <EditorSkeleton />
    )
  }

  return (
    <div className="flex h-full flex-col">
      <DocPageMeta
        spaceId={spaceId}
        docPath={docPath}
        libraryTitle={
          validated && !archived && !readOnly ? page?.document.title : undefined
        }
        skillId={inLibrary(page)?.[0]?.id}
        onCopyMarkdown={onCopyMarkdown}
        onDownload={onDownload}
        onRecoverOfflineEdits={validated ? onRecoverOfflineEdits : undefined}
        secondaryAction={secondaryAction}
        onVersionHistory={openVersions}
        annotations={validated ? annotationsAction : undefined}
        sharing={page?.sharing}
      />
      <ConfirmDialog
        open={confirmingEdit !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmingEdit(null)
        }}
        title="Edit this Doc?"
        description="This becomes a Worktable Doc. Save Markdown changes it back."
        confirmLabel="Edit"
        icon={<Pencil className="size-5 text-primary" />}
        onConfirm={() => {
          if (confirmingEdit) onConvert?.(confirmingEdit)
          setConfirmingEdit(null)
        }}
      />
      <ArchivedDocBanner
        readOnly={readOnly}
        archived={archived}
        onRestore={onRestore}
        restoring={restoring}
        disabled={!validated}
      />
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          ref={readingRef}
          className={`min-w-0 overflow-hidden ${previewVersionId ? "hidden xl:block xl:flex-[1_1_50%] xl:border-r xl:border-border print:block print:flex-1 print:border-r-0" : "flex-1"}`}
        >
          <MarkdownViewer
            content={content}
            spaceId={spaceId}
            docPath={docPath}
            fileVersions={fileVersions}
            // Before the page check lands, with no versions from a page read
            // earlier, an image would load once without its version and
            // again with it: it waits for the check instead.
            fileVersionsPending={!page && fileVersions === undefined}
            afterTitle={
              afterTitle ?? (
                <DocumentByline
                  spaceId={spaceId}
                  docPath={docPath}
                  provenance={page?.provenance}
                  updatedAt={page?.document.updatedAt}
                  skills={inLibrary(page)}
                  contributors={page?.contributors}
                  backlinks={page?.backlinks}
                  referrers={page?.referrers}
                  onVersionHistory={openVersions}
                  tip={<TemporaryDocTip spaceId={spaceId} path={docPath} />}
                />
              )
            }
          />
        </div>

        {previewVersionId && (
          <VersionPreview
            canEdit={validated && !readOnly}
            key={previewVersionId}
            kind="doc"
            sourceRevision={revision}
            spaceId={spaceId}
            path={docPath}
            revision={
              page?.provenance?.versionId ?? page?.document.updatedAt ?? ""
            }
            version={previewVersion}
            error={versionQuery.isError}
            onRetry={() => void versionQuery.refetch()}
            onBack={() => setPreviewVersionId(null)}
            onHistory={openVersions}
            onRestored={() => {
              void queryClient.invalidateQueries({
                queryKey: documentQueryKeys.page(spaceId, docPath),
                exact: true,
              })
              setPreviewVersionId(null)
            }}
          >
            {(byline) => (
              <div ref={originalRef} className="contents">
                <Suspense fallback={<EditorSkeleton />}>
                  {previewVersion &&
                  Array.isArray(previewVersion.after.content) ? (
                    <Editor
                      key={previewVersion.id}
                      initialContent={previewVersion.after.content as never[]}
                      editable={false}
                      afterTitle={byline}
                      files={readingFiles}
                      links={links}
                    />
                  ) : previewVersion &&
                    typeof previewVersion.after.content === "string" ? (
                    <MarkdownViewer
                      filesAt={versionFilesAt(previewVersion)}
                      content={previewVersion.after.content}
                      afterTitle={byline}
                      spaceId={spaceId}
                      docPath={docPath}
                    />
                  ) : (
                    <EditorSkeleton />
                  )}
                </Suspense>
              </div>
            )}
          </VersionPreview>
        )}

        <DesktopContextPanel
          open={!previewVersionId && annotationsOpen && !belowXl}
          width={384}
        >
          <AnnotationPanel
            visitorComments={
              page?.sharing?.visitorComments &&
              page.sharing.visitorComments.available !== false
                ? {
                    spaceId,
                    path: page.document.path,
                    ...page.sharing.visitorComments,
                    contributors: docContributors(page),
                  }
                : undefined
            }
            readOnly={readOnly}
            canReply={canComment}
            annotations={annotations}
            activeAnnotationId={activeAnnotationId}
            onSelectAnnotation={focusAnnotation}
            onDeselectAnnotation={clearActiveAnnotation}
            detachedIds={passages.detached}
            onOriginal={showOriginal}
            emptyHint={emptyHint}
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
            className="bg-transparent"
          />
        </DesktopContextPanel>

        <VersionHistoryPanel
          canEdit={validated && !readOnly}
          kind="doc"
          spaceId={spaceId}
          path={docPath}
          revision={
            page?.provenance?.versionId ?? page?.document.updatedAt ?? ""
          }
          currentActor={page?.contributors?.lastEditor}
          provenance={page?.provenance}
          open={(versionsOpen || Boolean(previewVersionId)) && !belowXl}
          drawerMode={false}
          selectedVersionId={previewVersionId}
          onSelect={(id) => {
            setPreviewVersionId(id)
            setVersionsOpen(true)
          }}
          onClose={() => {
            setVersionsOpen(false)
            setPreviewVersionId(null)
          }}
        />
      </div>

      {belowXl && (
        <>
          <VersionHistoryPanel
            canEdit={validated && !readOnly}
            kind="doc"
            spaceId={spaceId}
            path={docPath}
            revision={
              page?.provenance?.versionId ?? page?.document.updatedAt ?? ""
            }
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
                Annotations for this doc.
              </DrawerDescription>
              <AnnotationPanel
                visitorComments={
                  page?.sharing?.visitorComments &&
                  page.sharing.visitorComments.available !== false
                    ? {
                        spaceId,
                        path: page.document.path,
                        ...page.sharing.visitorComments,
                        contributors: docContributors(page),
                      }
                    : undefined
                }
                readOnly={readOnly}
                canReply={canComment}
                annotations={annotations}
                activeAnnotationId={activeAnnotationId}
                onSelectAnnotation={focusAnnotation}
                onDeselectAnnotation={clearActiveAnnotation}
                detachedIds={passages.detached}
                onOriginal={showOriginal}
                emptyHint={emptyHint}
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
                className="max-h-[min(calc(86dvh-1.5rem),calc(var(--app-visual-viewport-height,100dvh)-2.5rem))]"
              />
            </DrawerContent>
          </Drawer>
        </>
      )}

      {canComment && !previewVersionId && (
        <PassageCommenting
          rootRef={readingRef}
          docPath={docPath}
          context={commentContext}
          onCreate={async (input) => {
            await annotationMutations.create.mutateAsync({
              ...input,
              category: "comment",
            })
            // The comments open where they sit beside the Doc. Narrower, they
            // would cover it: the highlight confirms the comment instead, and
            // the next passage stays a tap away.
            if (!belowXl) {
              setAnnotationsOpen(true)
              setVersionsOpen(false)
            }
          }}
        />
      )}
    </div>
  )
}

/**
 * Whether this person may comment on the Doc. With Teams the page says, as
 * a viewer may comment; without, whoever may edit may comment.
 */
function canCommentOn(page: DocumentPage | null, readOnly = false): boolean {
  return page?.capabilities.comment ?? !readOnly
}

// Custom Yjs message (mirrors the server's MESSAGE_INTENT = 43): tells the
// server this session has a genuine local (human) edit, so the resulting
// persist is attributed to a human rather than treated as machine drift.
const YJS_MESSAGE_PING = 42
const YJS_MESSAGE_INTENT = 43
const INTENT_FRAME = new Uint8Array([YJS_MESSAGE_INTENT])

function offlineRecoveryMarker(cacheKey: string): string {
  return `worktable-offline-recovery:${cacheKey}`
}

async function indexedDbExists(name: string): Promise<boolean> {
  if (typeof indexedDB.databases !== "function") return true
  const databases = await indexedDB.databases()
  return databases.some((database) => database.name === name)
}

/** Returns whether the frame was actually delivered to an open socket. */
function sendIntentFrame(provider: WebsocketProvider | null): boolean {
  const ws = provider?.ws
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(INTENT_FRAME)
    return true
  }
  return false
}

const POINTER_PRESS_ENDS = ["pointerup", "pointercancel"] as const
const KEY_PRESS_ENDS = ["keyup"] as const

function BlockNoteDocPage({
  spaceId,
  docPath,
  takeOpening,
  archived,
  readOnly = false,
  page,
  fileVersions,
  revision,
  onRestore,
  restoring,
  onConvertToMarkdown,
  convertingToMarkdown,
  onCopyMarkdown,
  onDownload,
  onRecoverOfflineEdits,
  afterTitle,
}: {
  spaceId: string
  docPath: string
  /** The Markdown this Doc was just converted from, as it was showing. */
  takeOpening: () => DocOpening | null
  archived: boolean
  readOnly?: boolean
  /** The route's check; the editor and its room wait for it. */
  page: DocumentPage | null
  /** The versions of the Doc's files, known before the page check lands. */
  fileVersions?: Readonly<Record<string, string>>
  revision: string | undefined
  onRestore: () => void
  restoring: boolean
  onConvertToMarkdown?: () => void
  convertingToMarkdown: boolean
  onCopyMarkdown?: () => void
  onDownload?: () => void
  onRecoverOfflineEdits?: () => void
  afterTitle?: ReactNode
}) {
  const { resolvedTheme } = useTheme()
  // The editor learns once whether files can be added, so it waits to know.
  const deployment = useDeploymentInfo().data
  const deploymentKnown = deployment !== undefined
  const mediaPlayer = deployment?.capabilities.mediaPlayer === true
  const editingFiles = useEditorFiles(spaceId, docPath, {
    upload: !readOnly && !archived,
    versions: fileVersions,
  })
  const validated = page !== null
  const ydocRef = useRef<Y.Doc | null>(null)
  const idbRef = useRef<IndexeddbPersistence | null>(null)
  const wsProviderRef = useRef<WebsocketProvider | null>(null)
  // A genuine local edit happened whose intent the server has NOT consumed
  // yet (the server sends MESSAGE_INTENT back only when a persist attributes
  // or spends the signal — a mere delivery receipt would be lost with the
  // server process if it crashed before the debounced persist). Only this —
  // never "edited at some point this session" — may be replayed on reconnect:
  // a consumed edit is durably attributed, and replaying it would defeat the
  // server's stale-cache protection over fresh agent versions.
  const pendingIntentRef = useRef(false)
  // Current known provenance, read at connect time to send the freshness base.
  const provenanceRef = useRef(page?.provenance)
  provenanceRef.current = page?.provenance
  // The room is joined with the epochs of the validated check only.
  const collaborationEpoch = page?.collaboration?.epoch
  const collaborationCacheEpoch = page?.collaboration?.cacheEpoch
  const [provider, setProvider] = useState<WebsocketProvider | null>(null)
  const editorPaneRef = useRef<HTMLDivElement>(null)
  // Until the editor shows, the Doc shows as it was: the Markdown it was
  // just converted from, or else its saved preview. The reader's place in
  // it carries over to the editor.
  const [opening, setOpening] = useState(takeOpening)
  const standInRef = useRef<HTMLDivElement>(null)
  const place = useRef(opening?.place ?? null)
  const placedTop = useRef(0)
  const caretPending = useRef(opening !== null)
  const editorHandle = useRef<EditorHandle | null>(null)
  const [readyEditor, setReadyEditor] = useState<WebsocketProvider | null>(null)
  const [readyContent, setReadyContent] = useState<WebsocketProvider | null>(
    null
  )
  const handleEditorReady = useCallback(
    (handle: EditorHandle) => {
      editorHandle.current = handle
      // A reader who scrolled the stand-in is reading somewhere new.
      const root = standInRoot(standInRef.current)
      if (root && Math.abs(root.scrollTop - placedTop.current) > 1) {
        place.current = readingPlace(root)
      }
      const at = place.current
      const editorRoot = editorPaneRef.current?.querySelector(
        ".worktable-editor-scroll-root"
      )
      if (!at || !editorRoot) return setReadyEditor(provider)
      // Put the place back while the editor is still hidden, and again a
      // frame later: blocks of a long Doc take their real height only once
      // they near the view.
      restoreReadingPlace(editorRoot, at)
      requestAnimationFrame(() => {
        restoreReadingPlace(editorRoot, at)
        setReadyEditor(provider)
      })
    },
    [provider]
  )
  // The preview and the editor each show the byline; one state keeps what
  // is open when the editor takes over.
  const bylineState = useBylineState()
  // The archive date is open only while the Doc is temporary: keeping it
  // here or elsewhere removes the chip without closing its popover, and a
  // stale open state would otherwise hold the editor back below.
  const archivable = useTemporaryArchiveLabel(spaceId, docPath) !== null
  const { lifetimeOpen, setLifetimeOpen } = bylineState
  useEffect(() => {
    if (!archivable && lifetimeOpen) setLifetimeOpen(false)
  }, [archivable, lifetimeOpen, setLifetimeOpen])
  // The editor takes over once the reader is done with the stand-in: not
  // between pointer down and up, which would send the click to neither,
  // and not while the archive date it opened is open, which the editor's
  // copy would reopen from its first step.
  const [standInPressed, setStandInPressed] = useState(false)
  // A pointer press ends at pointer up; a key press (Space activates a
  // button on key up) ends at key up. Leaving the window ends either, since
  // a press released outside it never reports its end.
  const holdStandIn = useCallback((ends: readonly string[]) => {
    setStandInPressed(true)
    const release = () => {
      for (const type of ends) window.removeEventListener(type, release, true)
      window.removeEventListener("blur", release)
      // After this press's click has reached the stand-in.
      window.setTimeout(() => setStandInPressed(false))
    }
    for (const type of ends) window.addEventListener(type, release, true)
    window.addEventListener("blur", release)
  }, [])
  // Once the editor shows for a room, opening the archive date from it
  // never brings the stand-in back.
  const [shownProvider, setShownProvider] = useState<WebsocketProvider | null>(
    null
  )
  if (
    provider &&
    readyEditor === provider &&
    readyContent === provider &&
    shownProvider !== provider &&
    !standInPressed &&
    !(archivable && lifetimeOpen)
  ) {
    setShownProvider(provider)
  }
  const editorReadable = Boolean(
    provider &&
    readyEditor === provider &&
    readyContent === provider &&
    shownProvider === provider
  )
  // The saved content shows until the editor is readable, following the
  // revision until then; after that, the room brings every change.
  const [previewRevision, setPreviewRevision] = useState(revision)
  if (!editorReadable && revision !== previewRevision) {
    setPreviewRevision(revision)
  }
  const previewQuery = useDocumentContent(
    spaceId,
    docPath,
    previewRevision,
    validated && previewRevision === revision
  )
  const previewContent = Array.isArray(previewQuery.data?.content)
    ? previewQuery.data.content
    : undefined
  const showsStandIn = Boolean(opening || previewContent)
  useLayoutEffect(() => {
    const root = standInRoot(standInRef.current)
    if (!root || !place.current) return
    restoreReadingPlace(root, place.current)
    placedTop.current = root.scrollTop
  }, [showsStandIn])
  useEffect(() => {
    if (!editorReadable) return
    const scrollRoot = editorPaneRef.current?.querySelector(
      ".worktable-editor-scroll-root"
    )
    const at = place.current
    const caret = caretPending.current
    // Used once. If the room reconnects, the saved preview stands in and the
    // editor stays where it is unless the reader scrolls that preview.
    place.current = null
    placedTop.current = 0
    caretPending.current = false
    setOpening(null)
    if (!scrollRoot || !at) return
    const block = restoreReadingPlace(scrollRoot, at)
    const active = document.activeElement
    // Leave focus with a field or dialog the reader turned to meanwhile.
    const elsewhere =
      active instanceof HTMLElement &&
      !editorPaneRef.current?.contains(active) &&
      (active.matches("input, textarea, select, [contenteditable='true']") ||
        active.closest("[role='dialog']") !== null)
    if (block && caret && !elsewhere) editorHandle.current?.placeCaret(block)
  }, [editorReadable])
  const [collabDoc, setCollabDoc] = useState<Y.Doc | null>(null)
  const [annotationsOpen, setAnnotationsOpen] = useState(false)
  const [versionsOpen, setVersionsOpen] = useState(false)
  const [previewVersionId, setPreviewVersionId] = useState<string | null>(null)
  const versionQuery = useVersionSnapshot(
    "doc",
    spaceId,
    docPath,
    previewVersionId
  )
  const previewVersion = versionQuery.data
  const links = useEditorLinks(spaceId, docPath)
  // An old version shows its files as they were when it was saved.
  const readingFiles = useEditorFiles(spaceId, docPath, {
    upload: false,
    ...(previewVersion ? { at: versionFilesAt(previewVersion) } : {}),
  })
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(
    null
  )
  useVisitorCommentsPanel(
    page?.sharing?.visitorComments,
    setAnnotationsOpen,
    setVersionsOpen,
    annotationsOpen,
    setActiveAnnotationId
  )
  // The selected comment belongs to the open panel: closing it lets go.
  if (!annotationsOpen && activeAnnotationId !== null)
    setActiveAnnotationId(null)
  const [composerDraft, setComposerDraft] = useState<AnnotationDraft | null>(
    null
  )
  const [composerOpen, setComposerOpen] = useState(false)
  const [belowXl, setBelowXl] = useState(false)
  useEffect(() => {
    const mql = window.matchMedia("(max-width: 1279px)")
    const update = () => setBelowXl(mql.matches)
    update()
    mql.addEventListener("change", update)
    return () => mql.removeEventListener("change", update)
  }, [])
  const queryClient = useQueryClient()
  const annotationsQuery = useDocAnnotations(spaceId, docPath, true)
  const annotationMutations = useAnnotationMutations(spaceId, docPath)
  const commentContext = useMemo(
    () => ({ spaceId, docPath, contributors: docContributors(page) }),
    [spaceId, docPath, page]
  )
  const annotations = annotationsQuery.data?.annotations ?? []
  const openAnnotationCount = annotations.filter(
    (annotation) => annotation.status !== "resolved"
  ).length
  const annotationsAction = useMemo<PageAnnotationsAction>(
    () => ({
      count: openAnnotationCount,
      open: annotationsOpen,
      onToggle: () => {
        if (!annotationsOpen) {
          setPreviewVersionId(null)
          setVersionsOpen(false)
        }
        setAnnotationsOpen(!annotationsOpen)
      },
    }),
    [annotationsOpen, openAnnotationCount]
  )
  const openVersions = useCallback(() => {
    setVersionsOpen(true)
    setAnnotationsOpen(false)
  }, [])

  useEffect(() => {
    // A preview never opens the room or its browser cache: a path the tab
    // has not checked may now name another document.
    if (readOnly || !collaborationEpoch || !collaborationCacheEpoch) return
    const wsUrl =
      import.meta.env.VITE_WS_URL ??
      `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}${RUNTIME_BASE_PATH}`

    // Fresh session for this doc: nothing to replay.
    pendingIntentRef.current = false

    const ydoc = new Y.Doc()
    ydocRef.current = ydoc

    const roomName = `${spaceId}/${docPath}`
    const cacheKey = workspaceCollaborationCacheKey(
      spaceId,
      docPath,
      collaborationEpoch,
      collaborationCacheEpoch
    )

    // Guest frames have no durable storage. Never replay another guest's
    // edits from a browser that does allow a cache here.
    const idbProvider = guestSpace
      ? null
      : new IndexeddbPersistence(cacheKey, ydoc)
    idbRef.current = idbProvider

    const connect = () => {
      // Left before the storage answered.
      if (ydocRef.current !== ydoc) return
      // Send the version/hash we currently show so the server can flag this
      // connection as stale if the doc changed underneath us.
      const base = provenanceRef.current
      const params: Record<string, string> = {
        collaborationEpoch,
        collaborationCacheEpoch,
      }
      const memberId = browserTeamMemberId()
      if (memberId) params.memberId = memberId
      if (base?.versionId) params.baseVersionId = base.versionId
      if (base?.contentHash) params.baseContentHash = base.contentHash

      const p = new WebsocketProvider(`${wsUrl}/yjs`, roomName, ydoc, {
        connect: false,
        disableBc: Boolean(guestSpace),
        params,
      })

      // The server sends MESSAGE_INTENT back when a persist CONSUMES the edit
      // signal (attributes a write, or spends it on a semantic no-op); only
      // that clears the pending flag. Intent whose edit was never durably
      // attributed — frame lost to a dropping socket, or the server crashing
      // before its debounced persist — therefore replays on reconnect, while
      // consumed intent never does: replaying it would let a stale reconnect
      // bypass the server's stale-cache guard over a fresh agent version.
      // (The ping handler just silences y-websocket's unknown-message error
      // for the server's keepalive frames.)
      p.messageHandlers[YJS_MESSAGE_PING] = () => {}
      p.messageHandlers[YJS_MESSAGE_INTENT] = () => {
        pendingIntentRef.current = false
      }

      // On (re)connect, deliver only an UNCONSUMED edit signal (its Yjs
      // update replays from local state now too).
      p.on("status", ({ status }: { status: string }) => {
        if (status === "connected" && pendingIntentRef.current) {
          sendIntentFrame(p)
        }
      })

      // Cached offline content can be used immediately. Otherwise keep the
      // saved preview until the first server sync, including for empty docs.
      if (ydoc.getXmlFragment("document-store").length > 0) setReadyContent(p)
      p.on("sync", (synced: boolean) => {
        if (synced) setReadyContent(p)
      })
      // The room admits only the path's current document and epochs. Refused
      // before its first sync, the path may have moved or gone since the
      // check (a move can race it while no Space socket reports changes):
      // check it once more, and the route follows.
      let rechecked = false
      p.on("connection-close", () => {
        if (rechecked || p.synced) return
        rechecked = true
        void queryClient.invalidateQueries({
          queryKey: documentQueryKeys.page(spaceId, docPath),
          exact: true,
        })
      })
      p.connect()
      wsProviderRef.current = p

      setProvider(p)
      setCollabDoc(ydoc)
    }
    if (!idbProvider) connect()
    else idbProvider.on("synced", connect)
    // Without storage, as in some chat apps' frames, nothing was kept from
    // before: the Doc comes from the server alone.
    void idbProvider?._db.catch(connect)

    const handleVisibility = () => {
      const ws = wsProviderRef.current
      if (!ws) return

      if (document.hidden) {
        ws.disconnect()
      } else {
        ws.connect()
      }
    }

    document.addEventListener("visibilitychange", handleVisibility)
    const refreshAnalyticsContext = () => {
      const ws = wsProviderRef.current
      if (ws && !document.hidden) {
        ws.disconnect()
        ws.connect()
      }
    }
    window.addEventListener(
      "worktable:analytics-enabled",
      refreshAnalyticsContext
    )

    return () => {
      document.removeEventListener("visibilitychange", handleVisibility)
      window.removeEventListener(
        "worktable:analytics-enabled",
        refreshAnalyticsContext
      )

      if (wsProviderRef.current) {
        wsProviderRef.current.destroy()
        wsProviderRef.current = null
      }
      idbProvider?.destroy()
      ydoc.destroy()
      ydocRef.current = null
      idbRef.current = null
      setProvider(null)
      setCollabDoc(null)
    }
  }, [
    spaceId,
    docPath,
    collaborationEpoch,
    collaborationCacheEpoch,
    queryClient,
    readOnly,
  ])

  const clearActiveAnnotation = useCallback(
    () => setActiveAnnotationId(null),
    []
  )
  // Original: the version a comment was written on, its passage marked.
  const originalRef = useRef<HTMLDivElement>(null)
  const [original, setOriginal] = useState<PassageSelector | null>(null)
  useMarkOriginal(originalRef, previewVersionId ? original : null)
  const showOriginal = useCallback(
    async (annotation: Annotation) => {
      try {
        const versionId = await versionCommentedOn(spaceId, docPath, annotation)
        if (!versionId) throw new Error("No versions")
        setOriginal(originalPassage(annotation))
        setPreviewVersionId(versionId)
        // Narrower, the version takes the screen; the lists would cover it.
        setVersionsOpen(!belowXl)
        if (belowXl) setAnnotationsOpen(false)
      } catch {
        toast.error("Couldn't open the original")
      }
    },
    [spaceId, docPath, belowXl]
  )
  const selectAnnotation = useCallback((annotation: Annotation) => {
    setActiveAnnotationId(annotation.id)
    setAnnotationsOpen(true)
    setVersionsOpen(false)
    setPreviewVersionId(null)
    if ("blockId" in annotation.target && annotation.target.blockId) {
      const node = document.querySelector(
        `[data-id="${CSS.escape(annotation.target.blockId)}"]`
      )
      node?.scrollIntoView({ behavior: "smooth", block: "center" })
    }
  }, [])

  // Without edit access the saved Doc stays on screen, and a viewer comments
  // on text selected there, as in a Markdown Doc.
  const canComment = validated && canCommentOn(page, readOnly)
  // The preview that stands in while the editor opens marks them too.
  const passages = usePassageComments({
    rootRef: standInRef,
    ready: (readOnly || !editorReadable) && Boolean(previewContent),
    annotations: readOnly || !editorReadable ? annotations : [],
    activeAnnotationId,
    onSelectAnnotation: selectAnnotation,
    onDeselect: clearActiveAnnotation,
  })
  const focusAnnotation = (annotation: Annotation) => {
    selectAnnotation(annotation)
    passages.reveal(annotation.id)
  }
  // While editing, the commented text is marked as in a Markdown Doc. Pressing
  // it shows the comment where the comments sit beside the Doc; narrower,
  // they would cover the text being edited, so the margin badge opens them.
  const [editorDetached, setEditorDetached] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const editorPassages = useMemo<EditorPassages | undefined>(
    () =>
      readOnly
        ? undefined
        : {
            onClick: (annotation) => {
              if (belowXl) return
              setActiveAnnotationId(annotation.id)
              setAnnotationsOpen(true)
              setVersionsOpen(false)
              setPreviewVersionId(null)
            },
            onDetached: setEditorDetached,
          },
    [readOnly, belowXl]
  )
  const detachedIds = readOnly ? passages.detached : editorDetached
  // An editor gets the panel's own hint about the editor's commands.
  const readerHint = !readOnly
    ? undefined
    : canComment
      ? "Select text to comment on it."
      : ""

  // A genuine local edit: tell the server so its next persist is attributed to
  // a human. Idempotent — safe to fire on every keystroke; the server just
  // re-marks the same flag. Pending until a persist consumes the signal (see
  // the message handler above), so intent that never became durable replays
  // on reconnect along with the edit it describes.
  const handleLocalEdit = useCallback(() => {
    pendingIntentRef.current = true
    sendIntentFrame(wsProviderRef.current)
  }, [])

  // While synced, this tab holds every save of this document; lists and the
  // page above use that to skip reading back their own echoes.
  useEffect(() => {
    if (!provider || !collabDoc) return
    return registerLiveDocument(spaceId, docPath, {
      synced: () => provider.synced,
      label: () => firstHeadingText(collabDoc.getXmlFragment("document-store")),
    })
  }, [collabDoc, docPath, provider, spaceId])

  const docName = useDocName(spaceId, docPath)
  const [focusTitle] = useState(() => takeJustCreated(spaceId, docPath))
  // The editor takes focus once it is shown; until then it is inert.
  const editorTitle = useMemo(
    () => ({ placeholder: docName, focus: focusTitle && editorReadable }),
    [docName, focusTitle, editorReadable]
  )
  useNameFromTitleOnLeave(spaceId, docPath, !readOnly && !archived)

  // The editor mounts hidden behind the stand-in first, so only the byline
  // in view may show the archive date.
  const bylineWith = (state: BylineState) => (
    <DocumentByline
      state={state}
      spaceId={spaceId}
      docPath={docPath}
      provenance={page?.provenance}
      updatedAt={page?.document.updatedAt}
      skills={inLibrary(page)}
      contributors={page?.contributors}
      backlinks={page?.backlinks}
      referrers={page?.referrers}
      onVersionHistory={openVersions}
      tip={<TemporaryDocTip spaceId={spaceId} path={docPath} />}
    />
  )
  const byline = afterTitle ?? bylineWith(bylineState)
  const editorByline =
    afterTitle ??
    bylineWith({
      ...bylineState,
      lifetimeOpen: bylineState.lifetimeOpen && editorReadable,
    })

  return (
    <div className="flex h-full flex-col">
      <DocPageMeta
        spaceId={spaceId}
        docPath={docPath}
        libraryTitle={
          validated && !archived && !readOnly ? page?.document.title : undefined
        }
        skillId={inLibrary(page)?.[0]?.id}
        onVersionHistory={openVersions}
        onConvertToMarkdown={
          convertingToMarkdown || !validated ? undefined : onConvertToMarkdown
        }
        onCopyMarkdown={onCopyMarkdown}
        onDownload={onDownload}
        onRecoverOfflineEdits={validated ? onRecoverOfflineEdits : undefined}
        annotations={validated ? annotationsAction : undefined}
        sharing={page?.sharing}
      />
      <ArchivedDocBanner
        readOnly={readOnly}
        archived={archived}
        onRestore={onRestore}
        restoring={restoring}
        disabled={!validated}
      />
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div
          className={`relative min-w-0 overflow-hidden ${previewVersionId ? "hidden xl:block xl:flex-[1_1_50%] xl:border-r xl:border-border print:block print:flex-1 print:border-r-0" : "flex-1"}`}
        >
          {/* Kept after the editor takes over, hidden, so a viewer opened
              from the preview stays open. */}
          <div
            ref={standInRef}
            className={editorReadable ? "hidden" : "absolute inset-0 z-10"}
            onPointerDown={
              editorReadable ? undefined : () => holdStandIn(POINTER_PRESS_ENDS)
            }
            onKeyDown={
              editorReadable ? undefined : () => holdStandIn(KEY_PRESS_ENDS)
            }
          >
            {/* Not for Markdown being turned into a rich Doc: its viewer
                has its own. */}
            {!opening && (!validated || !readOnly) ? (
              <StandInControls
                frameRef={standInRef}
                resolve={editingFiles?.resolve}
              />
            ) : null}
            {editorReadable ? null : opening ? (
              <MarkdownViewer
                content={opening.markdown}
                spaceId={spaceId}
                docPath={docPath}
                fileVersions={fileVersions}
                afterTitle={byline}
              />
            ) : previewContent && validated && readOnly ? (
              <ReadOnlyRichDoc
                content={previewContent}
                titlePlaceholder={docName}
                afterTitle={byline}
                files={editingFiles}
                links={links}
                editorAllowed={deploymentKnown}
                mediaPlayer={mediaPlayer}
                largeDocument={previewContent.length > 200}
                held={standInPressed}
              />
            ) : previewContent ? (
              <DocumentPreview
                showStatus={false}
                content={previewContent}
                titlePlaceholder={docName}
                afterTitle={byline}
                resolveUrl={editingFiles?.resolve}
                mediaPlayer={mediaPlayer}
                theme={resolvedTheme}
              />
            ) : (
              <EditorSkeleton />
            )}
          </div>
          <div
            ref={editorPaneRef}
            className={`h-full ${(previewContent?.length ?? 0) > 200 ? "worktable-large-document" : ""} ${editorReadable ? "" : "invisible"}`}
            inert={!editorReadable}
            aria-hidden={!editorReadable}
          >
            {/* Build the editor once its first usable Yjs state exists. Mounting an
                empty editor first runs its normalization/plugins again on sync. */}
            {provider &&
              collabDoc &&
              readyContent === provider &&
              deploymentKnown && (
                <Suspense fallback={<EditorSkeleton />}>
                  <Editor
                    // The editor learns what it can do with files once; turning the files
                    // preview on or off makes a new one that knows.
                    key={
                      editingFiles
                        ? editingFiles.upload
                          ? "files"
                          : "file-links"
                        : "no-files"
                    }
                    onReady={handleEditorReady}
                    collaboration={{
                      ydoc: collabDoc,
                      provider,
                      fragmentName: "document-store",
                      onLocalEdit: handleLocalEdit,
                    }}
                    editable={!convertingToMarkdown}
                    title={editorTitle}
                    afterTitle={editorByline}
                    files={editingFiles}
                    links={links}
                    annotations={annotations}
                    activeAnnotationId={activeAnnotationId}
                    onSelectAnnotation={selectAnnotation}
                    commentingPaused={composerOpen}
                    // The preview marks comments until the editor shows;
                    // only one of them may own the marks at a time.
                    passages={editorReadable ? editorPassages : undefined}
                    onCreateAnnotation={(draft) => {
                      setComposerDraft(draft)
                      setComposerOpen(true)
                    }}
                  />
                </Suspense>
              )}
          </div>
        </div>

        {previewVersionId && (
          <VersionPreview
            canEdit={validated && !readOnly}
            key={previewVersionId}
            kind="doc"
            sourceRevision={revision}
            spaceId={spaceId}
            path={docPath}
            revision={
              page?.provenance?.versionId ?? page?.document.updatedAt ?? ""
            }
            version={previewVersion}
            error={versionQuery.isError}
            onRetry={() => void versionQuery.refetch()}
            onBack={() => setPreviewVersionId(null)}
            onHistory={openVersions}
            onRestored={() => {
              void queryClient.invalidateQueries({
                queryKey: documentQueryKeys.page(spaceId, docPath),
                exact: true,
              })
              setPreviewVersionId(null)
            }}
          >
            {(byline) => (
              <div ref={originalRef} className="contents">
                <Suspense fallback={<EditorSkeleton />}>
                  {previewVersion &&
                  Array.isArray(previewVersion.after.content) ? (
                    <Editor
                      key={previewVersion.id}
                      initialContent={previewVersion.after.content as never[]}
                      editable={false}
                      afterTitle={byline}
                      files={readingFiles}
                      links={links}
                    />
                  ) : previewVersion &&
                    typeof previewVersion.after.content === "string" ? (
                    <MarkdownViewer
                      filesAt={versionFilesAt(previewVersion)}
                      content={previewVersion.after.content}
                      afterTitle={byline}
                      spaceId={spaceId}
                      docPath={docPath}
                    />
                  ) : (
                    <EditorSkeleton />
                  )}
                </Suspense>
              </div>
            )}
          </VersionPreview>
        )}

        <DesktopContextPanel
          open={!previewVersionId && annotationsOpen && !belowXl}
          width={384}
        >
          <AnnotationPanel
            visitorComments={
              page?.sharing?.visitorComments &&
              page.sharing.visitorComments.available !== false
                ? {
                    spaceId,
                    path: page.document.path,
                    ...page.sharing.visitorComments,
                    contributors: docContributors(page),
                  }
                : undefined
            }
            readOnly={readOnly}
            canReply={canComment}
            annotations={annotations}
            activeAnnotationId={activeAnnotationId}
            onSelectAnnotation={focusAnnotation}
            onDeselectAnnotation={clearActiveAnnotation}
            emptyHint={readerHint}
            detachedIds={detachedIds}
            onOriginal={showOriginal}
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
            className="bg-transparent"
          />
        </DesktopContextPanel>

        <VersionHistoryPanel
          canEdit={validated && !readOnly}
          kind="doc"
          spaceId={spaceId}
          path={docPath}
          revision={
            page?.provenance?.versionId ?? page?.document.updatedAt ?? ""
          }
          currentActor={page?.contributors?.lastEditor}
          provenance={page?.provenance}
          open={(versionsOpen || Boolean(previewVersionId)) && !belowXl}
          drawerMode={false}
          selectedVersionId={previewVersionId}
          onSelect={(id) => {
            setPreviewVersionId(id)
            setVersionsOpen(true)
          }}
          onClose={() => {
            setVersionsOpen(false)
            setPreviewVersionId(null)
          }}
        />
      </div>

      {belowXl && (
        <>
          <VersionHistoryPanel
            canEdit={validated && !readOnly}
            kind="doc"
            spaceId={spaceId}
            path={docPath}
            revision={
              page?.provenance?.versionId ?? page?.document.updatedAt ?? ""
            }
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
                Annotations for this doc.
              </DrawerDescription>
              <AnnotationPanel
                visitorComments={
                  page?.sharing?.visitorComments &&
                  page.sharing.visitorComments.available !== false
                    ? {
                        spaceId,
                        path: page.document.path,
                        ...page.sharing.visitorComments,
                        contributors: docContributors(page),
                      }
                    : undefined
                }
                readOnly={readOnly}
                canReply={canComment}
                annotations={annotations}
                activeAnnotationId={activeAnnotationId}
                onSelectAnnotation={focusAnnotation}
                onDeselectAnnotation={clearActiveAnnotation}
                emptyHint={readerHint}
                detachedIds={detachedIds}
                onOriginal={showOriginal}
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
                className="max-h-[min(calc(86dvh-1.5rem),calc(var(--app-visual-viewport-height,100dvh)-2.5rem))]"
              />
            </DrawerContent>
          </Drawer>
        </>
      )}

      <CommentBox
        draft={composerDraft}
        open={composerOpen && !readOnly}
        onOpenChange={setComposerOpen}
        context={commentContext}
        onSubmit={async (body, to, idempotencyKey) => {
          if (!composerDraft) return
          await annotationMutations.create.mutateAsync({
            target: {
              type: "block",
              docPath,
              blockId: composerDraft.blockId,
              blockType: composerDraft.blockType,
              quote: composerDraft.quote,
              prefix: composerDraft.prefix,
              suffix: composerDraft.suffix,
            },
            category: "comment",
            body,
            to,
            idempotencyKey,
          })
          if (!belowXl) {
            setVersionsOpen(false)
            setAnnotationsOpen(true)
          }
        }}
      />

      {readOnly && canComment && !previewVersionId && (
        <PassageCommenting
          rootRef={standInRef}
          docPath={docPath}
          context={commentContext}
          onCreate={async (input) => {
            await annotationMutations.create.mutateAsync({
              ...input,
              category: "comment",
            })
            if (!belowXl) {
              setVersionsOpen(false)
              setAnnotationsOpen(true)
            }
          }}
        />
      )}

      {!readOnly && !previewVersionId && <SyncStatusPill provider={provider} />}
    </div>
  )
}
