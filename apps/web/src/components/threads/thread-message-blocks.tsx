import { lazy, Suspense, useRef, useState, type ReactNode } from "react"
import { DocTable } from "@/components/document/doc-table"
import { ImageViewControl } from "@/components/viewer/image-view-control"
import "@/styles/document-controls.css"

export { MarkdownPre } from "@/components/document/markdown-blocks"
export { CodeBlock } from "@/components/document/code-block"
export { DataTooltips } from "@/components/document/data-tooltip"
export { ImageViewControl }

const ContentViewer = lazy(() => import("@/components/viewer/content-viewer"))

// A thread has no wider reading pane. Expand its tables over the thread.
export function ThreadTable({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const frameRef = useRef<HTMLDivElement>(null)
  return (
    <>
      <DocTable onExpand={() => setOpen(true)}>{children}</DocTable>
      {open && (
        <Suspense fallback={null}>
          <ContentViewer fallbackTitle="Table" onOpenChange={setOpen}>
            <div
              ref={frameRef}
              className="worktable-markdown typeset-thread min-h-0 overflow-auto p-4"
            >
              <ImageViewControl frameRef={frameRef} openOnClick />
              <table>{children}</table>
            </div>
          </ContentViewer>
        </Suspense>
      )}
    </>
  )
}
