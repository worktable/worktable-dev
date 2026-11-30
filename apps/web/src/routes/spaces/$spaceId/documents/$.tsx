import { lazy, Suspense, useCallback, useEffect, useState } from "react"
import { createFileRoute, Navigate } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Download, FileQuestion } from "lucide-react"
import type { DocumentPage } from "@worktable/types"
import { EditorSkeleton } from "@/components/editor/editor-skeleton"
import { pageShareTarget, useSetPageMeta } from "@/hooks/use-page-meta"
import { downloadDocumentSource } from "@/lib/documents-api"
import {
  browserDocumentRenderer,
  previewDocumentRenderer,
} from "@/lib/document-renderers"
import { documentOpenHint } from "@/lib/document-rows"
import { openDocument } from "@/lib/document-open"
import { DocumentCheckStatus, useDocumentOpen } from "@/lib/use-document-open"
import { toast } from "@worktable/ui/components/sonner"
import { HttpError } from "@/lib/http"

// A file's page loads with the Doc renderer when one opens.
const FilePage = lazy(() =>
  import("@/components/file-page-entry").then((module) => ({
    default: module.FilePage,
  }))
)

/**
 * Start what opening this document reads: its content at the revision the
 * tab knows and its renderer's code. Hints only start reads; what may be
 * edited is decided by the page check.
 */
export const Route = createFileRoute("/spaces/$spaceId/documents/$")({
  ssr: false,
  beforeLoad: async ({ context, params, preload, cause }) => {
    const path = params._splat ?? ""
    if (path) {
      await openDocument(context.queryClient, params.spaceId, path, {
        preload,
        cause,
      })
    }
  },
  pendingComponent: EditorSkeleton,
  // Keep the current page and the shell's progress bar while validating the
  // next path. Committing a pending match here also exposes a TanStack 1.167
  // race: concurrent renders can see it after its load promise was cleared.
  // Initial hydration and renderer Suspense still use the shared skeleton.
  pendingMs: Infinity,
  pendingMinMs: 0,
  component: DocumentPageRoute,
})

/** Where a Doc went when it moved to another Space, as a miss says. */
function movedToOf(error: unknown): { spaceId: string; path: string } | null {
  if (!(error instanceof HttpError)) return null
  const movedTo = (error.body as { movedTo?: unknown } | null)?.movedTo
  if (!movedTo || typeof movedTo !== "object") return null
  const { spaceId, path } = movedTo as { spaceId?: unknown; path?: unknown }
  return typeof spaceId === "string" && typeof path === "string"
    ? { spaceId, path }
    : null
}

function DocumentPageRoute() {
  const { spaceId, _splat } = Route.useParams()
  const path = _splat ?? ""
  const queryClient = useQueryClient()
  const { page, openError, temporarilyUnavailable } = useDocumentOpen(
    spaceId,
    path
  )
  if (!path) {
    return <Navigate to="/spaces/$spaceId" params={{ spaceId }} replace />
  }
  if (openError) {
    const status = openError instanceof HttpError ? openError.status : null
    const serverDetail =
      openError instanceof HttpError &&
      typeof openError.body === "object" &&
      openError.body !== null &&
      typeof (openError.body as { error?: unknown }).error === "string"
        ? (openError.body as { error: string }).error
        : null
    const notFound = status === 404
    const movedTo = notFound ? movedToOf(openError) : null
    if (movedTo) {
      // It moved to another Space this person can open: go there.
      return (
        <Navigate
          to="/spaces/$spaceId/documents/$"
          params={{ spaceId: movedTo.spaceId, _splat: movedTo.path }}
          // A link to one of its comments still opens that comment.
          search={(previous) => previous}
          hash={(previous) => previous ?? ""}
          replace
        />
      )
    }
    const conflict = status === 409
    return (
      <DocumentState
        icon={conflict ? AlertTriangle : FileQuestion}
        title={
          notFound
            ? "Document not found"
            : conflict
              ? "Document path conflict"
              : "Couldn’t open document"
        }
        detail={
          notFound
            ? "It may have been moved or deleted."
            : conflict
              ? (serverDetail ?? "This document path can’t be resolved.")
              : "Check your connection and try again."
        }
      />
    )
  }
  if (!page) {
    // Until the check, show what the tab already knows, read-only.
    const hint = documentOpenHint(queryClient, spaceId, path)
    if (!hint) return <EditorSkeleton />
    const Preview = previewDocumentRenderer(hint.renderer).component
    return (
      <Suspense fallback={<EditorSkeleton />}>
        <DocumentCheckStatus unavailable={false}>
          <Preview
            spaceId={spaceId}
            documentPath={path}
            formatId={hint.formatId}
            page={null}
            preview={hint}
          />
        </DocumentCheckStatus>
      </Suspense>
    )
  }

  if (page.kind === "conflict") {
    return <ConflictDocumentPage claimCount={page.conflict.claims.length} />
  }
  if (page.document.path !== path) {
    return (
      <Navigate
        to="/spaces/$spaceId/documents/$"
        params={{ spaceId, _splat: page.document.path }}
        search={(previous) => previous}
        hash={(previous) => previous ?? ""}
        replace
      />
    )
  }

  if (page.document.format.id === "worktable.file") {
    return (
      <Suspense fallback={<EditorSkeleton />}>
        <DocumentCheckStatus unavailable={temporarilyUnavailable}>
          <FilePage spaceId={spaceId} page={page} />
        </DocumentCheckStatus>
      </Suspense>
    )
  }
  const renderer = page.renderer ? browserDocumentRenderer(page.renderer) : null
  if (!renderer) {
    return <UnavailableDocumentPage spaceId={spaceId} page={page} />
  }
  const Renderer = renderer.component
  return (
    <Suspense fallback={<EditorSkeleton />}>
      <DocumentCheckStatus unavailable={temporarilyUnavailable}>
        <Renderer
          spaceId={spaceId}
          documentPath={page.document.path}
          formatId={page.document.format.id}
          page={page}
        />
      </DocumentCheckStatus>
    </Suspense>
  )
}

/** The breadcrumb names the conflicted path from the catalog, like the sidebar. */
function ConflictDocumentPage({ claimCount }: { claimCount: number }) {
  return (
    <DocumentState
      icon={AlertTriangle}
      title="Document conflict"
      detail={`${claimCount} documents use this path. Move or rename one of the source files to open it.`}
    />
  )
}

function unavailableDetail(page: DocumentPage): string {
  if (page.document.health === "unsupported-version") {
    return "This document was created by a newer version of Worktable."
  }
  if (page.document.health === "unsupported-format") {
    return "This document format isn’t supported in this version of Worktable."
  }
  if (page.unreadable) {
    return `Worktable couldn’t open this document. ${page.unreadable.reason}`
  }
  if (
    page.document.health === "invalid" ||
    page.document.health === "temporarily-unavailable"
  ) {
    return "Worktable couldn’t open this document safely."
  }
  return "This document doesn’t have a viewer in this version of Worktable."
}

function UnavailableDocumentPage({
  spaceId,
  page,
}: {
  spaceId: string
  page: DocumentPage
}) {
  const setPageMeta = useSetPageMeta()
  const [downloading, setDownloading] = useState(false)
  const download = useCallback(async () => {
    if (downloading) return
    setDownloading(true)
    try {
      await downloadDocumentSource(spaceId, page.document.path)
    } catch (error) {
      console.error("Document source download failed:", error)
      toast.error("Couldn’t download the source file. Try again.")
    } finally {
      setDownloading(false)
    }
  }, [downloading, page.document.path, spaceId])

  useEffect(() => {
    setPageMeta({
      titleOverride: page.document.title,
      primaryAction: page.capabilities.rawSource
        ? {
            label: "Download source",
            pendingLabel: "Downloading...",
            pending: downloading,
            icon: Download,
            onClick: () => void download(),
          }
        : undefined,
      shareTarget: page.capabilities.legacyShareKind
        ? pageShareTarget(
            {
              kind: page.capabilities.legacyShareKind,
              spaceId,
              artifactKey: page.document.path,
            },
            page.sharing?.activeLinks,
            page.sharing?.canCreate
          )
        : undefined,
    })
    return () => setPageMeta(null)
  }, [download, downloading, page, setPageMeta, spaceId])

  return (
    <DocumentState
      icon={FileQuestion}
      title="Preview unavailable"
      detail={
        page.capabilities.rawSource
          ? `${unavailableDetail(page)} Download the source file to open it elsewhere.`
          : unavailableDetail(page)
      }
    />
  )
}

function DocumentState({
  icon: Icon,
  title,
  detail,
}: {
  icon: typeof FileQuestion
  title: string
  detail: string
}) {
  return (
    <div
      data-document-state
      className="flex h-full items-center justify-center px-6 py-12"
    >
      <div className="max-w-md text-center">
        <div className="mx-auto mb-4 flex size-11 items-center justify-center rounded-xl bg-surface-tint text-muted-foreground">
          <Icon className="size-5" />
        </div>
        <h1 className="text-lg font-medium text-foreground">{title}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{detail}</p>
      </div>
    </div>
  )
}
