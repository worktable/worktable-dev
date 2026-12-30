import { Link } from "@tanstack/react-router"
import { ChevronRight, FileText } from "lucide-react"
import { lazy, Suspense, useState } from "react"
import {
  filePolicy,
  questionFiles,
  type QuestionFile,
  type ThreadFile,
  type ThreadLocation,
  type ThreadQuestion,
} from "@worktable/types"
import { cn } from "@worktable/ui/lib/utils"
import { DocumentFormatIcon } from "@/components/document-format-icon"
import { ThreadAttachment } from "@/components/threads/thread-attachment"
import { ThreadImage } from "@/components/threads/thread-image"
import { ViewerFrame } from "@/components/viewer/viewer-frame"
import { useDeploymentInfo } from "@/hooks/use-deployment-info"
import { fileSourceUrl } from "@/lib/file-source-url"
import { BASE_URL } from "@/lib/http"
import { threadBase } from "@/lib/threads-api"

const PdfViewer = lazy(() => import("@/components/viewer/pdf-viewer-dialog"))

const isPicture = (name: string) => filePolicy(name, "page") === "image"

/** What an agent sent along to look at, under what it asks. */
export default function QuestionFiles({
  question,
  location,
  threadId,
  compact,
}: {
  question: ThreadQuestion
  location: ThreadLocation
  threadId: string
  compact: boolean
}) {
  const { pictures, others } = questionFiles(question, isPicture)
  const sent = (id: string) =>
    `${threadBase(location)}/${encodeURIComponent(threadId)}/files/${id}`
  return (
    <div className={cn("flex flex-col gap-2", compact ? "mt-2.5" : "mt-4")}>
      {pictures.length > 0 && (
        <div
          className={cn(
            pictures.length > 1 && "grid gap-2",
            // One row of two or three, so the choices stay in sight.
            pictures.length === 2 && "grid-cols-2",
            pictures.length > 2 && "grid-cols-3"
          )}
        >
          {pictures.map((file) => (
            <Picture
              key={file.href}
              name={file.name}
              src={
                file.file
                  ? BASE_URL + sent(file.file.id)
                  : fileSourceUrl(file.space!, file.path!)
              }
              alone={pictures.length === 1}
              compact={compact}
            />
          ))}
        </div>
      )}
      {others.map((file) =>
        file.file ? (
          <Sent
            key={file.href}
            file={file.file}
            path={sent(file.file.id)}
            compact={compact}
          />
        ) : (
          <InSpace key={file.href} file={file} />
        )
      )}
    </div>
  )
}

/** A picture, whole: alone as wide as it can be, or two beside each other. */
function Picture({
  name,
  src,
  alone,
  compact,
}: {
  name: string
  src: string
  alone: boolean
  compact: boolean
}) {
  const [failed, setFailed] = useState(false)
  if (failed)
    return (
      <p className="flex min-h-11 items-center gap-2 rounded-xl bg-surface-inset px-3 text-sm">
        <FileText className="size-4 shrink-0 text-muted-foreground" />
        <span className="truncate">{name}</span>
      </p>
    )
  return (
    <figure className="min-w-0">
      <ThreadImage
        src={src}
        alt={name}
        onError={() => setFailed(true)}
        className={cn(
          "w-full rounded-2xl bg-surface-inset object-contain",
          alone
            ? compact
              ? "max-h-44"
              : "max-h-[min(24rem,38dvh)]"
            : compact
              ? "h-28"
              : "aspect-square"
        )}
      />
      {!alone && (
        <figcaption className="mt-1 truncate px-1 text-xs text-muted-foreground">
          {name}
        </figcaption>
      )}
    </figure>
  )
}

// The same as a picture that loads by itself on the phone.
const COVER_MAX_BYTES = 12 * 1024 * 1024

/** A file sent along. A PDF shows how it starts, and opens whole. */
function Sent({
  file,
  path,
  compact,
}: {
  file: ThreadFile
  path: string
  compact: boolean
}) {
  const viewer = useDeploymentInfo().data?.capabilities.pdfViewer
  const [failed, setFailed] = useState(false)
  const [shown, setShown] = useState(false)
  const [open, setOpen] = useState(false)
  if (
    failed ||
    compact ||
    !viewer ||
    filePolicy(file.name, "page") !== "pdf" ||
    file.size > COVER_MAX_BYTES
  )
    return <ThreadAttachment file={file} path={path} />
  const url = BASE_URL + path
  const fail = () => setFailed(true)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="block w-full cursor-pointer overflow-hidden rounded-2xl card-surface-interactive card-surface text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span
          inert
          className="pointer-events-none block h-52 overflow-hidden bg-surface-inset"
        >
          <ViewerFrame
            viewer="pdf"
            title={file.name}
            fileUrl={url}
            byteLength={file.size}
            className={cn(
              "size-full transition-opacity",
              !shown && "opacity-0"
            )}
            onShown={() => setShown(true)}
            onState={() => {}}
            onRefused={fail}
            onChanged={fail}
            onPassword={fail}
          />
        </span>
        <span className="flex min-h-11 items-center gap-2 border-t border-border/60 px-3 text-sm">
          <DocumentFormatIcon
            formatId="worktable.file"
            name={file.name}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate">{file.name}</span>
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </span>
      </button>
      {open && (
        <Suspense>
          <PdfViewer
            pdf={{ path: file.name, url }}
            open
            onOpenChange={setOpen}
          />
        </Suspense>
      )}
    </>
  )
}

/** A file or Doc in a Space, which opens there. */
function InSpace({ file }: { file: QuestionFile }) {
  if (!file.space || !file.path) return null
  return (
    <Link
      to="/spaces/$spaceId/documents/$"
      params={{ spaceId: file.space, _splat: file.path }}
      className="flex min-h-11 items-center gap-2 rounded-xl bg-surface-inset px-3 text-sm outline-none hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring"
    >
      <DocumentFormatIcon
        formatId="worktable.file"
        name={file.name}
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate">{file.name}</span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  )
}
