import { lazy, Suspense, useState } from "react"
import { Download, FolderPlus } from "lucide-react"
import { useQueryClient } from "@tanstack/react-query"
import { filePolicy, type ThreadFile } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { toast } from "@worktable/ui/components/sonner"
import { useSpaces } from "@/lib/queries"
import { documentQueryKeys } from "@/lib/documents-queries"
import { BASE_URL, fetchJSON } from "@/lib/http"
import { ViewableImage } from "@/components/document/markdown-blocks"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"

const PdfViewer = lazy(() => import("@/components/viewer/pdf-viewer-dialog"))

export function ThreadAttachment({
  file,
  path,
}: {
  file: ThreadFile
  path: string
}) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const client = useQueryClient()
  const { data: spaces } = useSpaces()
  const capabilities = useDeploymentInfo().data?.capabilities
  const url = BASE_URL + path
  const policy = filePolicy(file.name, "page")
  const pdf = policy === "pdf" && capabilities?.pdfViewer
  const save = async (spaceId: string) => {
    setSaving(true)
    try {
      const { path: saved } = await fetchJSON<{ path: string }>(
        path + "/save",
        { method: "POST", body: JSON.stringify({ spaceId }) }
      )
      void client.invalidateQueries({
        queryKey: documentQueryKeys.list(spaceId),
        exact: true,
      })
      toast.success(`Saved ${saved}`)
    } catch {
      toast.error(
        "Couldn’t save this file. Check your Space access and available storage."
      )
    } finally {
      setSaving(false)
    }
  }
  return (
    <span className="inline-flex max-w-full flex-col gap-1.5 align-middle">
      {policy === "image" && !failed && (
        <ViewableImage
          src={url}
          alt={file.name}
          loading="lazy"
          className="max-h-80 rounded-lg object-contain"
          onError={() => setFailed(true)}
        />
      )}
      <span className="inline-flex max-w-full items-center gap-2 rounded-lg bg-surface-inset px-2.5 py-1.5 text-sm">
        <DocumentFormatIcon
          formatId="worktable.file"
          name={file.name}
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1">
          {pdf ? (
            <button
              type="button"
              className="block max-w-full truncate text-start hover:underline"
              onClick={() => setOpen(true)}
            >
              {file.name}
            </button>
          ) : (
            <span className="block truncate">{file.name}</span>
          )}
          <span className="block text-xs text-muted-foreground">
            {failed
              ? "Preview unavailable"
              : file.size < 1024
                ? file.size + " B"
                : file.size < 1048576
                  ? Math.ceil(file.size / 1024) + " KB"
                  : (file.size / 1048576).toFixed(1) + " MB"}
          </span>
        </span>
        {capabilities?.files && !!spaces?.length && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  disabled={saving}
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  title="Save to Space"
                  aria-label="Save to Space"
                >
                  <FolderPlus />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              {spaces.map((space) => (
                <DropdownMenuItem
                  key={space.id}
                  onClick={() => void save(space.id)}
                >
                  {space.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <Button
          nativeButton={false}
          render={<a href={url + "?download=1"} download={file.name} />}
          variant="ghost"
          size="icon-sm"
          title="Download"
          aria-label={`Download ${file.name}`}
        >
          <Download />
        </Button>
      </span>
      {open && (
        <Suspense fallback={null}>
          <PdfViewer
            pdf={{ path: file.name, url }}
            open
            onOpenChange={setOpen}
          />
        </Suspense>
      )}
    </span>
  )
}
