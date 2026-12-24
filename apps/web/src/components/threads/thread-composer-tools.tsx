import { useCallback, useRef, useState } from "react"
import {
  LockKeyhole,
  FileText,
  Paperclip,
  Plus,
  RotateCw,
  X,
} from "lucide-react"
import { filePolicy } from "@worktable/types"
import type { DraftUpload } from "@/lib/thread-content"
import type { ThreadDocOption } from "./use-thread-composer-tools"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { Spinner } from "@worktable/ui/components/spinner"
import { ViewableImage } from "@/components/document/viewable-image"
import { ImageViewControl } from "@/components/viewer/image-view-control"
import { useThreadBlocks } from "@/lib/thread-blocks"
import { ThreadFileName } from "./thread-file-preview"
import {
  DocLocation,
  DocumentFormatIcon,
} from "@/components/document-format-icon"

export function DocOption({ option }: { option: ThreadDocOption }) {
  const { path, spaceName, formatId } = option.doc
  return (
    <>
      <DocumentFormatIcon
        name={path}
        formatId={formatId}
        className="mx-1 size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate">{option.name}</span>
        <DocLocation
          path={path}
          spaceName={spaceName}
          className="flex truncate text-xs text-muted-foreground"
        />
      </span>
    </>
  )
}

export function DraftTray({
  uploads,
  base,
  remove,
  retry,
}: {
  uploads: DraftUpload[]
  base: string
  remove: (item: DraftUpload) => void
  retry: (item: DraftUpload) => void
}) {
  const frame = useRef<HTMLDivElement>(null)
  const blocks = useThreadBlocks()
  return (
    <div
      ref={frame}
      className="relative flex max-h-40 flex-wrap gap-1.5 overflow-auto px-3 pt-3"
    >
      {uploads.map((item) => (
        <div
          key={item.key}
          className="flex max-w-full items-center gap-2 rounded-lg bg-surface-inset px-2 py-1 text-xs"
        >
          <Thumbnail item={item} base={base} />
          <div className="min-w-0">
            <div
              className={
                filePolicy(item.name, "page") === "media"
                  ? "w-96 max-w-full"
                  : "max-w-44"
              }
            >
              <ThreadFileName
                name={item.name}
                size={item.file?.size ?? item.source?.size ?? 0}
                url={item.file ? base + "/" + item.file.id : undefined}
              />
            </div>
            {item.error && (
              <p role="alert" className="text-destructive">
                {item.error}
              </p>
            )}
          </div>
          {!item.file && !item.error && <Spinner aria-label="Uploading" />}
          {item.error && item.source && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Retry upload"
              onClick={() => retry(item)}
            >
              <RotateCw />
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`Remove ${item.name}`}
            onClick={() => remove(item)}
          >
            <X />
          </Button>
        </div>
      ))}
      <ImageViewControl
        frameRef={frame}
        openOnClick
        linksToFile={false}
        showButton={!!blocks}
      />
    </div>
  )
}

function Thumbnail({ item, base }: { item: DraftUpload; base: string }) {
  const [failed, setFailed] = useState(false)
  const image =
    filePolicy(item.name, "page") === "image" ||
    item.source?.type.startsWith("image/")
  const source = item.source
  const preview = useCallback(
    (img: HTMLImageElement | null) => {
      if (!img || !source) return
      const url = URL.createObjectURL(source)
      img.src = url
      return () => URL.revokeObjectURL(url)
    },
    [source]
  )
  return image && (source || item.file) && !failed ? (
    <ViewableImage
      ref={preview}
      src={!source && item.file ? base + "/" + item.file.id : undefined}
      alt={item.name}
      title="Preview image"
      className="size-12 shrink-0 cursor-zoom-in rounded object-cover"
      onError={() => setFailed(true)}
    />
  ) : (
    <DocumentFormatIcon formatId="worktable.file" name={item.name} />
  )
}

export function ThreadAddMenu({
  privateAgent,
  add,
  docs,
  disabled,
}: {
  privateAgent?: { name: string; select: () => void }
  add: (files: File[]) => void
  docs: () => void
  disabled: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          add(Array.from(event.target.files ?? []))
          event.target.value = ""
        }}
      />
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              disabled={disabled}
              variant="ghost"
              size="icon-sm"
              aria-label="Add to message"
              className="rounded-full max-sm:size-11"
            >
              <Plus />
            </Button>
          }
        />
        <DropdownMenuContent
          align="start"
          sideOffset={12}
          className="w-max max-w-[calc(100vw-2rem)] min-w-56"
        >
          <DropdownMenuItem onClick={() => input.current?.click()}>
            <Paperclip />
            Attach files or photos
          </DropdownMenuItem>
          <DropdownMenuItem onClick={docs}>
            <FileText />
            Link a Doc or file
          </DropdownMenuItem>
          {privateAgent && (
            <DropdownMenuItem onClick={privateAgent.select}>
              <LockKeyhole />
              <span className="truncate">
                Message {privateAgent.name} privately
              </span>
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}
