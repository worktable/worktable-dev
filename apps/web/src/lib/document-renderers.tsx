import { lazy, type ComponentType, type ReactNode } from "react"
import { preloadableComponent } from "@worktable/ui/lib/preloadable-component"
import type { DocumentPage, DocumentRenderer } from "@worktable/types"
import type { DocumentOpenHint } from "./document-rows.ts"

export interface DocumentRendererProps {
  spaceId: string
  documentPath: string
  formatId?: string
  /**
   * The route's check of this path for this open. Null while the document
   * opens from what the tab already knew (`preview`): shown read-only, with
   * editing, collaboration and actions waiting for the check.
   */
  page: DocumentPage | null
  preview?: DocumentOpenHint | null
  /**
   * Shown under the title in place of the Doc's byline, by a page that
   * shows the Doc inside itself.
   */
  afterTitle?: ReactNode
}

interface BrowserDocumentRendererRegistration {
  disposition: DocumentRenderer["disposition"]
  preload: (formatId: string) => Promise<unknown>
  /**
   * The component's own code, without what it loads behind its first view
   * (a rich-text Doc's editor), so a Doc opens mounted ready but no later.
   */
  ready?: () => Promise<unknown>
  component: ComponentType<DocumentRendererProps>
}

const loadDocRenderer = () => import("@/components/doc-document")
const loadHtmlRenderer = () => import("@/components/html-document")
const doc = preloadableComponent<DocumentRendererProps>(() =>
  loadDocRenderer().then((module) => ({ default: module.DocDocumentRenderer }))
)
const html = preloadableComponent<DocumentRendererProps>(() =>
  loadHtmlRenderer().then((module) => ({
    default: module.HtmlDocumentRenderer,
  }))
)

const preloadDocRenderer = (formatId: string) =>
  Promise.all([
    doc.preload(),
    loadDocRenderer().then((module) => module.preloadDocEditor(formatId)),
  ])

const DOCUMENT_RENDERERS: Readonly<
  Record<string, BrowserDocumentRendererRegistration>
> = {
  quickdraw: {
    disposition: "trusted-component",
    component: lazy(() => import("@/components/drawing-document")),
    preload: () => import("@/components/drawing-document"),
    ready: () => import("@/components/drawing-document"),
  },
  doc: {
    disposition: "trusted-component",
    preload: preloadDocRenderer,
    ready: doc.preload,
    component: doc.Component,
  },
  html: {
    disposition: "opaque-sandbox",
    preload: html.preload,
    ready: html.preload,
    component: html.Component,
  },
}

/** Resolve only code-owned renderer keys with their fixed trust disposition. */
export function browserDocumentRenderer(
  renderer: DocumentRenderer
): BrowserDocumentRendererRegistration | null {
  const registration = DOCUMENT_RENDERERS[renderer.key]
  return registration?.disposition === renderer.disposition
    ? registration
    : null
}

/**
 * Renderer code a first visit to each kind of document waits on, to load
 * ahead while the tab is idle: Markdown and rich text, HTML, then the
 * rich-text editor, the largest.
 */
export const rendererPreloads: readonly (() => Promise<unknown>)[] = [
  doc.preload,
  html.preload,
  () => preloadDocRenderer("worktable.rich-text"),
]

/** The renderer that shows a document opened from a hint, before its check. */
export function previewDocumentRenderer(
  renderer: DocumentOpenHint["renderer"]
): BrowserDocumentRendererRegistration {
  return DOCUMENT_RENDERERS[renderer]!
}

/** Code hint only: route and renderer requests still validate the live path. */
export function preloadOpeningDocumentRenderer() {
  try {
    const opening = JSON.parse(
      document.getElementById("worktable-opening-data")?.textContent ?? "null"
    )
    if (opening?.pathname !== location.pathname) return
    const preload =
      opening.preloadKey === "rich-text"
        ? preloadDocRenderer("worktable.rich-text")
        : opening.preloadKey === "markdown"
          ? preloadDocRenderer("worktable.markdown")
          : opening.preloadKey === "html"
            ? html.preload()
            : undefined
    void preload?.catch(() => {})
  } catch {
    // A missing or malformed optional hint falls back to normal route loading.
  }
}
