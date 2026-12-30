import { useState } from "react"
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
import { BASE_URL, fetchJSON, HttpError } from "@/lib/http"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { ThreadFileName } from "./thread-file-preview"
import { ThreadImage } from "./thread-image"

export function ThreadAttachment({
  compact,
  file,
  path,
  apart,
}: {
  compact?: boolean
  file: ThreadFile
  path: string
  /** Kept outside the thread, where it can be opened but not saved or played. */
  apart?: boolean
}) {
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const client = useQueryClient()
  const { data: spaces } = useSpaces()
  const capabilities = useDeploymentInfo().data?.capabilities
  const url = BASE_URL + path
  const policy = filePolicy(file.name, "page")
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
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) {
        toast.error(error.message, {
          description:
            "Download the file and rename it before uploading it to the Space.",
        })
      } else {
        toast.error(
          "Couldn’t save this file. Check your Space access and available storage."
        )
      }
    } finally {
      setSaving(false)
    }
  }
  return (
    <span
      className={`inline-flex max-w-full flex-col gap-1.5 align-middle ${policy === "media" && capabilities?.mediaPlayer ? "w-full max-w-xl" : ""}`}
    >
      {policy === "image" && !failed && (
        <ThreadImage
          src={url}
          alt={file.name}
          loading="lazy"
          className={
            compact
              ? "h-28 w-full rounded-lg bg-surface-inset object-contain"
              : "max-h-80 rounded-lg object-contain"
          }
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
          <ThreadFileName
            name={file.name}
            size={file.size}
            url={apart && policy === "media" ? undefined : url}
          />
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
        {capabilities?.files && !apart && !!spaces?.length && (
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
    </span>
  )
}
