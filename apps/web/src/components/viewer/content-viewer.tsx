import type { ReactNode } from "react"
import { ViewerDialog, ViewerHeader } from "./viewer-dialog"

/** Loaded on first expansion, alongside the table or file it displays. */
export default function ContentViewer({
  title,
  fallbackTitle,
  actions,
  children,
  onOpenChange,
}: {
  title?: string
  fallbackTitle: string
  actions?: ReactNode
  children: ReactNode
  onOpenChange: (open: boolean) => void
}) {
  return (
    <ViewerDialog open onOpenChange={onOpenChange}>
      <div className="flex h-full min-h-0 min-w-0 flex-col">
        <ViewerHeader title={title} fallbackTitle={fallbackTitle}>
          {actions}
        </ViewerHeader>
        {children}
      </div>
    </ViewerDialog>
  )
}
