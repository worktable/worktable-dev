import { useRef, useState } from "react"
import { ArrowUpRight, Download, Play } from "lucide-react"
import { filePolicy } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { documentHref } from "@/lib/document-views"
import { leavePage } from "@/lib/leave-page"
import { runtimePath } from "@/lib/runtime-path"
import { fileSourceUrl } from "@/lib/file-source-url"
import { mediaName, type MediaSource } from "@/lib/media-source"
import { ViewerDialog, ViewerHeader } from "./viewer-dialog"
import Player from "./media-player"

/** Threads supply their own name, download and Save to Space. */
export default function MediaCard({ source }: { source: MediaSource }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const name = mediaName(source)
  const audio = filePolicy(name, "icon") === "audio"
  const file = "file" in source ? source.file : null
  const href = file ? runtimePath(documentHref(file.spaceId, file.path)) : null
  const openLatest = href ? () => leavePage(href) : undefined
  const download =
    "attachment" in source
      ? source.attachment + "?download=1"
      : fileSourceUrl(
          source.file.spaceId,
          source.file.path,
          source.file.version,
          {
            download: true,
            at: source.file.at,
          }
        )
  const buttons = (
    <>
      {href && (
        <Button
          variant="ghost"
          size="icon-sm"
          nativeButton={false}
          render={<a href={href} />}
          title="Open file"
          aria-label={"Open " + name}
        >
          <ArrowUpRight />
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        nativeButton={false}
        render={<a href={download} download={name} />}
        title="Download"
        aria-label={"Download " + name}
      >
        <Download />
      </Button>
    </>
  )
  return (
    <span className="block min-w-0" contentEditable={false}>
      <span className="flex min-w-0 items-center gap-1">
        {audio && (open || file) ? (
          <span className="min-w-0 flex-1 truncate text-sm font-medium">
            {name}
          </span>
        ) : (
          <Button
            ref={trigger}
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-0 flex-1 justify-start px-0 text-start"
            aria-label={"Play " + name}
            onClick={() => setOpen(true)}
          >
            <Play className="fill-current text-primary-text" />
            <span className="truncate">{name}</span>
          </Button>
        )}
        {file && buttons}
      </span>
      {audio
        ? (open || file) && (
            <Player source={source} start={open} onChanged={openLatest} />
          )
        : open && (
            <ViewerDialog
              open
              onOpenChange={(next) => {
                setOpen(next)
                if (!next) trigger.current?.focus()
              }}
            >
              <div className="flex h-full min-h-0 flex-col">
                <ViewerHeader title={name} fallbackTitle="Video">
                  {buttons}
                </ViewerHeader>
                <div className="grid min-h-0 flex-1 place-items-center overflow-auto p-3">
                  <Player
                    source={source}
                    start
                    fullscreen
                    onChanged={openLatest}
                  />
                </div>
              </div>
            </ViewerDialog>
          )}
    </span>
  )
}
