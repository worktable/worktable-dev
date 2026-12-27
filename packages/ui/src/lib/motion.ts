/** Whether the reader asked their device for less movement. */
export function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

/**
 * Closes the gap an item leaves, before the change that removes it. Returns
 * a function that puts the item back, for when that change fails.
 */
export async function leave(
  element: HTMLElement | null,
  axis: "height" | "width" = "height"
): Promise<() => void> {
  if (!element || reducedMotion()) return () => {}
  const size = axis === "height" ? element.offsetHeight : element.offsetWidth
  const gap =
    axis === "width"
      ? parseFloat(getComputedStyle(element.parentElement!).columnGap) || 0
      : 0
  const motion = element.animate(
    [
      { [axis]: `${size}px`, opacity: 1, overflow: "clip" },
      { opacity: 0, overflow: "clip", offset: 0.5 },
      {
        [axis]: "0px",
        opacity: 0,
        overflow: "clip",
        ...(axis === "height"
          ? { minHeight: "0px" }
          : { minWidth: "0px", marginRight: `${-gap}px` }),
      },
    ],
    {
      duration: 260,
      easing: "cubic-bezier(0.33, 1, 0.68, 1)",
      fill: "forwards",
    }
  )
  await motion.finished.catch(() => undefined)
  return () => motion.cancel()
}

/** Brings the top of what just folded back into view, if it is above it. */
export function showTopOf(element: HTMLElement | null) {
  if (!element) return
  let scroller = element.parentElement
  while (
    scroller &&
    !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
  ) {
    scroller = scroller.parentElement
  }
  const top = scroller?.getBoundingClientRect().top ?? 0
  if (element.getBoundingClientRect().top >= top) return
  element.scrollIntoView({
    block: "start",
    inline: "nearest",
    behavior: reducedMotion() ? "auto" : "smooth",
  })
}
