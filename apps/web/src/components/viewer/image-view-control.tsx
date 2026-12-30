import {
  lazy,
  useCallback,
  useEffect,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import { Maximize2 } from "lucide-react"
import { DeferredMount } from "@worktable/ui/components/deferred-mount"
import { DocIconButton } from "@/components/document/doc-icon-button"
import { fileSourceUrl, sourceFileOf } from "@/lib/file-source-url"
import { VIEWABLE_IMAGES, viewableImage } from "@/lib/viewable-images"
import type { ViewerImage } from "./image-viewer"

// The viewer loads when an image is first pointed at, so it opens at once.
const loadViewer = () => import("./image-viewer")
const ImageViewer = lazy(() =>
  loadViewer().then((module) => ({ default: module.ImageViewer }))
)

function viewerImage(image: HTMLImageElement): ViewerImage {
  const src = image.currentSrc || image.src
  const file = sourceFileOf(src)
  return {
    src,
    alt: image.alt,
    size: { width: image.naturalWidth, height: image.naturalHeight },
    ...(file && {
      file: {
        spaceId: file.spaceId,
        path: file.path,
        // At the version shown.
        download: fileSourceUrl(file.spaceId, file.path, file.version, {
          download: true,
          ...(file.at ? { at: file.at } : {}),
        }),
      },
    }),
  }
}

// An `svg` block's own Full screen button, and the drawing it opens.
const OPENER = "button[data-opens-image]"
const openerOf = (image: Element) =>
  image.closest(".worktable-code-drawing")?.querySelector(OPENER)
const imageOf = (opener: Element) =>
  viewableImage(
    opener
      .closest(".worktable-code-drawing")
      ?.querySelector("img[data-viewable]") ?? null
  )

type Target = { image: HTMLImageElement; top: number; right: number }

/**
 * Full screen for the images on a page. The control floats over the
 * pointed-at image's corner from outside the content, as table Expand does,
 * so neither Markdown's layout nor the editor's DOM changes. The viewer
 * moves through the page's images in order.
 */
export function ImageViewControl({
  frameRef,
  openOnClick,
  linksToFile,
  showButton = true,
  footer,
}: {
  /** The positioned element the images are in. */
  frameRef: RefObject<HTMLElement | null>
  /** Clicking an image opens it too, where a click has nothing else to do. */
  openOnClick: boolean
  /** A thread loads the floating button's styles after its first image appears. */
  showButton?: boolean
  /** Offer Open for a Space's file; off on the file's own page. */
  linksToFile?: boolean
  /** Stays under the open image. */
  footer?: (close: () => void) => ReactNode
}) {
  const [target, setTarget] = useState<Target | null>(null)
  const [viewer, setViewer] = useState<{
    images: ViewerImage[]
    index: number
  } | null>(null)
  const [open, setOpen] = useState(false)

  const show = useCallback(
    (image: HTMLImageElement) => {
      const frame = frameRef.current
      const shown = frame
        ? [...frame.querySelectorAll<HTMLImageElement>(VIEWABLE_IMAGES)].filter(
            (each) => viewableImage(each) === each
          )
        : []
      const index = shown.indexOf(image)
      setViewer(
        index === -1
          ? { images: [viewerImage(image)], index: 0 }
          : { images: shown.map(viewerImage), index }
      )
      setOpen(true)
    },
    [frameRef]
  )

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    let frameRequest = 0
    const select = (element: Element | null) => {
      if (frameRequest) return
      frameRequest = requestAnimationFrame(() => {
        frameRequest = 0
        if (element?.closest(".worktable-image-controls")) return
        const image = viewableImage(element)
        if (!image) {
          setTarget(null)
          return
        }
        void loadViewer()
        // A drawing being edited keeps Full screen beside its own tools.
        if (openerOf(image)) return setTarget(null)
        const box = image.getBoundingClientRect()
        const bounds = frame.getBoundingClientRect()
        setTarget({
          image,
          top: box.top - bounds.top + frame.scrollTop,
          right: bounds.right - box.right,
        })
      })
    }
    // Pointer moves, taps and keyboard focus find the image under them.
    const point = (event: Event) => select(event.target as Element | null)
    // Touch pointers leave after every tap; keep the control until the next tap.
    const leave = (event: PointerEvent) => {
      if (event.pointerType === "mouse") setTarget(null)
    }
    const click = (event: MouseEvent) => {
      const opener = (event.target as Element | null)?.closest(OPENER)
      const own = opener && imageOf(opener)
      if (own) return show(own)
      if (!openOnClick || event.button !== 0) return
      const image = viewableImage(event.target as Element | null)
      // An image inside a link keeps the link.
      if (!image || image.closest("a")) return
      event.preventDefault()
      show(image)
    }
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return
      const image = viewableImage(event.target as Element | null)
      if (!image || image !== event.target) return
      event.preventDefault()
      show(image)
    }
    if (showButton) {
      // The pointer may already be resting on an image when the styles arrive.
      const rested = frame.querySelectorAll(":hover")
      if (rested.length) select(rested[rested.length - 1]!)
      frame.addEventListener("pointermove", point)
      frame.addEventListener("pointerdown", point)
      frame.addEventListener("pointerleave", leave)
      frame.addEventListener("focusin", point)
    }
    frame.addEventListener("click", click)
    frame.addEventListener("keydown", key)
    return () => {
      frame.removeEventListener("pointermove", point)
      frame.removeEventListener("pointerdown", point)
      frame.removeEventListener("pointerleave", leave)
      frame.removeEventListener("focusin", point)
      frame.removeEventListener("click", click)
      frame.removeEventListener("keydown", key)
      cancelAnimationFrame(frameRequest)
    }
  }, [frameRef, openOnClick, show, showButton])

  return (
    <>
      {showButton && target && (
        <div
          className="worktable-image-controls"
          style={{ top: target.top + 5, right: target.right + 5, opacity: 1 }}
        >
          <DocIconButton label="Full screen" onClick={() => show(target.image)}>
            <Maximize2 />
          </DocIconButton>
        </div>
      )}
      <DeferredMount active={open}>
        {viewer && (
          <ImageViewer
            open={open}
            onOpenChange={setOpen}
            images={viewer.images}
            index={viewer.index}
            onIndexChange={(index) =>
              setViewer((current) => current && { ...current, index })
            }
            linksToFile={linksToFile ?? true}
            footer={footer?.(() => setOpen(false))}
          />
        )}
      </DeferredMount>
    </>
  )
}
