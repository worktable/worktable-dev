import { useEffect, type RefObject } from "react"
import { CHECK_ICON, COPY_ICON } from "@worktable/ui/lib/code-icons"
import { ImageViewControl } from "@/components/viewer/image-view-control"
import { PdfViewControl } from "@/components/viewer/pdf-view-control"
import { copyText } from "@/lib/clipboard"
import { codeWrapEnabled, setCodeWrap } from "@/lib/code-wrap"

/**
 * What the saved preview of a rich Doc does while the editor opens, as the
 * editor does it: a picture or a PDF opens in its viewer, and a code block's
 * Wrap and Copy work. Kept on a frame that outlives the preview, so a viewer
 * opened from it stays open when the editor takes over.
 */
export function StandInControls({
  frameRef,
  resolve,
}: {
  /** The positioned element the preview shows in. */
  frameRef: RefObject<HTMLElement | null>
  /** Where a file the Doc names loads from. */
  resolve?: (ref: string) => string
}) {
  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const timers = new Set<number>()
    const click = (event: MouseEvent) => {
      const button = (event.target as Element | null)?.closest<HTMLElement>(
        "button.worktable-code-wrap, button.worktable-code-copy"
      )
      if (!button || !frame.contains(button)) return
      if (button.classList.contains("worktable-code-wrap")) {
        setCodeWrap(!codeWrapEnabled())
        return
      }
      const code = button.closest(".worktable-code")?.querySelector("pre")
      const settle = (copied: boolean) => {
        const label = copied ? "Copied" : "Couldn't copy"
        if (copied) button.innerHTML = CHECK_ICON
        button.setAttribute("aria-label", label)
        button.dataset.tooltip = label
        const timer = window.setTimeout(() => {
          timers.delete(timer)
          button.innerHTML = COPY_ICON
          button.setAttribute("aria-label", "Copy")
          button.dataset.tooltip = "Copy"
        }, 1500)
        timers.add(timer)
      }
      void copyText(code?.textContent ?? "").then(
        () => settle(true),
        () => settle(false)
      )
    }
    frame.addEventListener("click", click)
    return () => {
      frame.removeEventListener("click", click)
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [frameRef])
  return (
    <>
      <ImageViewControl frameRef={frameRef} openOnClick />
      {resolve ? (
        <PdfViewControl frameRef={frameRef} resolve={resolve} />
      ) : null}
    </>
  )
}
