import { useState } from "react"
import { Download } from "lucide-react"
import { Link } from "@tanstack/react-router"
import { Button } from "@worktable/ui/components/button"
import { documentRoute } from "@/lib/document-views"
import { fileSourceUrl, type SourceFile } from "@/lib/file-embeds"
import { leavePage } from "@/lib/leave-page"
import { ViewerDialog, ViewerHeader } from "./viewer-dialog"
import PdfFileView from "./pdf-file-view"

/** A PDF a Doc embeds, by the Space file it is. */
export type ViewerPdf = SourceFile

/**
 * A PDF full screen, over the Doc it is in: the same viewer as the file's
 * own page, with Download and Open.
 */
export default function PdfViewerDialog({
  open,
  onOpenChange,
  pdf,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  pdf: ViewerPdf | { path: string; url: string }
}) {
  const name = pdf.path.slice(pdf.path.lastIndexOf("/") + 1)
  // A file replaced while it is read opens again at its current version.
  const [opened, setOpened] = useState({
    version: "url" in pdf ? null : pdf.version,
    times: 0,
  })
  const at = "at" in pdf && pdf.at ? { at: pdf.at } : {}
  return (
    <ViewerDialog open={open} onOpenChange={onOpenChange}>
      <div className="flex h-full min-h-0 flex-col">
        <ViewerHeader title={name} fallbackTitle="PDF">
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => {
              leavePage(
                "url" in pdf
                  ? pdf.url + "?download=1"
                  : fileSourceUrl(pdf.spaceId, pdf.path, opened.version, {
                      download: true,
                      ...at,
                    })
              )
            }}
            title="Download"
            aria-label="Download"
          >
            <Download />
          </Button>
          {!("url" in pdf) && (
            <Button
              nativeButton={false}
              variant="ghost"
              size="sm"
              render={
                <Link
                  {...documentRoute(pdf.spaceId, pdf.path)}
                  onClick={() => onOpenChange(false)}
                />
              }
              aria-label="Open file page"
            >
              Open
            </Button>
          )}
        </ViewerHeader>
        <div className="min-h-0 flex-1">
          <PdfFileView
            key={opened.times}
            spaceId={"url" in pdf ? "" : pdf.spaceId}
            path={pdf.path}
            name={name}
            fileUrl={
              "url" in pdf
                ? pdf.url
                : fileSourceUrl(pdf.spaceId, pdf.path, opened.version, at)
            }
            onFileChanged={() =>
              setOpened(({ times }) => ({ version: null, times: times + 1 }))
            }
            onDismiss={() => onOpenChange(false)}
          />
        </div>
      </div>
    </ViewerDialog>
  )
}
