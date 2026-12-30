import { leavePage } from "@/lib/leave-page"
import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { Link } from "@tanstack/react-router"
import { ChevronLeft, ChevronRight, Download } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import { documentRoute } from "@/lib/document-views"
import { IMAGE_PLACEMENT, type ViewSize } from "@/lib/zoom-view"
import { writes } from "@/lib/writes"
import { ViewerDialog, ViewerHeader } from "./viewer-dialog"
import { ZoomCanvas, type Beside, type ZoomContent } from "./zoom-canvas"

const PdfFileView = lazy(() => import("./pdf-file-view"))

/** An image a page shows, as the viewer opens it. */
export interface ViewerImage {
  /** The URL the page loaded it from. */
  src: string
  /** What the page says it shows. */
  alt: string
  /** Its own size, from the page that loaded it. */
  size: ViewSize | null
  /** A PDF among the images, called what `alt` says. */
  pdf?: boolean
  /** Where to download what isn't a Space's file. */
  download?: string
  /**
   * The Space's file it is, for Download and Open, as the page that loaded
   * it knows. The viewer reads no addresses itself, so an HTML Doc's page,
   * which has none, doesn't load the code that would.
   */
  file?: { spaceId: string; path: string; download: string }
}

/**
 * Images from a page in the full-window viewer, one at a time: zoom and pan,
 * move through the page's images in order, and, for a Space's file,
 * Download and Open its page.
 */
export function ImageViewer({
  open,
  onOpenChange,
  images,
  index,
  onIndexChange,
  linksToFile = true,
  footer,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  images: readonly ViewerImage[]
  index: number
  onIndexChange: (index: number) => void
  /** Offer Open for a Space's file; off on the file's own page. */
  linksToFile?: boolean
  /** Stays under what is open, such as the answer to what it came with. */
  footer?: ReactNode
}) {
  const image = images[index]
  const previous = index > 0 ? () => onIndexChange(index - 1) : undefined
  const next =
    index < images.length - 1 ? () => onIndexChange(index + 1) : undefined

  // The dialog keeps arrow keys from leaving it, as composite widgets need,
  // so they're heard on their way in.
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (writes(event.target)) return
      const move =
        event.key === "ArrowLeft"
          ? previous
          : event.key === "ArrowRight"
            ? next
            : undefined
      if (!move) return
      event.preventDefault()
      move()
    }
    document.addEventListener("keydown", handleKeyDown, true)
    return () => document.removeEventListener("keydown", handleKeyDown, true)
  }, [next, open, previous])

  const navigation =
    images.length > 1 ? (
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={previous}
          disabled={!previous}
          title="Previous image"
          aria-label="Previous image"
        >
          <ChevronLeft />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          onClick={next}
          disabled={!next}
          title="Next image"
          aria-label="Next image"
        >
          <ChevronRight />
        </Button>
        <span
          className="ml-1 font-mono text-[11px] whitespace-nowrap text-muted-foreground"
          aria-live="polite"
        >
          {index + 1} of {images.length}
        </span>
      </div>
    ) : undefined
  const beside = (to: number, go: (() => void) | undefined) => {
    const image = images[to]
    return image && go && { src: image.pdf ? undefined : image.src, go }
  }

  return (
    <ViewerDialog open={open} onOpenChange={onOpenChange}>
      {image ? (
        <div className="flex h-full min-h-0 min-w-0 flex-col">
          <div className="min-h-0 flex-1">
            {image.pdf ? (
              <PdfBody
                key={image.src}
                pdf={image}
                navigation={navigation}
                close={() => onOpenChange(false)}
              />
            ) : (
              <ImageBody
                image={image}
                linksToFile={linksToFile}
                onOpenFile={() => onOpenChange(false)}
                navigation={navigation}
                beside={{
                  previous: beside(index - 1, previous),
                  next: beside(index + 1, next),
                  close: () => onOpenChange(false),
                }}
              />
            )}
          </div>
          {footer}
        </div>
      ) : null}
    </ViewerDialog>
  )
}

function DownloadButton({ from }: { from: string }) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      onClick={() => {
        leavePage(from)
      }}
      title="Download"
      aria-label="Download"
    >
      <Download />
    </Button>
  )
}

/** A PDF among the images. Its own pages take the swipes over it. */
function PdfBody({
  pdf,
  navigation,
  close,
}: {
  pdf: ViewerImage
  navigation: ReactNode
  close: () => void
}) {
  const [times, setTimes] = useState(0)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <ViewerHeader title={pdf.alt} fallbackTitle="PDF" leading={navigation}>
        {pdf.download && <DownloadButton from={pdf.download} />}
      </ViewerHeader>
      <div className="min-h-0 flex-1">
        <Suspense>
          <PdfFileView
            key={times}
            spaceId=""
            path={pdf.alt}
            name={pdf.alt}
            fileUrl={pdf.src}
            onFileChanged={() => setTimes(times + 1)}
            onDismiss={close}
          />
        </Suspense>
      </div>
    </div>
  )
}

function ImageBody({
  image,
  linksToFile,
  onOpenFile,
  navigation,
  beside,
}: {
  image: ViewerImage
  linksToFile: boolean
  onOpenFile: () => void
  navigation: ReactNode
  beside: Beside
}) {
  const file = image.file
  const name = file
    ? file.path.slice(file.path.lastIndexOf("/") + 1)
    : image.alt.trim() || undefined
  const content = useMemo<ZoomContent>(
    () => ({ type: "image", src: image.src, alt: image.alt }),
    [image.alt, image.src]
  )

  return (
    <ZoomCanvas
      title={name}
      fallbackTitle="Image"
      leading={navigation}
      content={content}
      size={image.size}
      placement={IMAGE_PLACEMENT}
      beside={beside}
      tools={
        file ? (
          <>
            <DownloadButton from={file.download} />
            {linksToFile ? (
              <Button
                nativeButton={false}
                variant="ghost"
                size="sm"
                render={
                  <Link
                    {...documentRoute(file.spaceId, file.path)}
                    onClick={onOpenFile}
                  />
                }
                aria-label="Open file page"
              >
                Open
              </Button>
            ) : null}
          </>
        ) : (
          image.download && <DownloadButton from={image.download} />
        )
      }
    />
  )
}
