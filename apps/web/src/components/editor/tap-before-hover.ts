/**
 * An iPhone sends a tap as a mouse that moves and then clicks. If anything new
 * shows on the move, it takes the tap for a hover and never clicks, so showing
 * a block's handle cost the tap that would have put the cursor there. This
 * holds the move back until after the click. On the whole page, because a press
 * on the toolbar hides the handle again and was lost the same way.
 */
export function tapBeforeHover() {
  let touched = -Infinity
  let held: MouseEvent | undefined
  const stop = new AbortController()
  // On the window, ahead of the editor's own listeners on the document.
  const on = { capture: true, signal: stop.signal }
  window.addEventListener(
    "pointerdown",
    (event) => {
      touched = event.pointerType === "touch" ? event.timeStamp : -Infinity
      held = undefined
    },
    on
  )
  window.addEventListener(
    "mousemove",
    (event) => {
      // The one sent again below isn't trusted, and goes through.
      if (!event.isTrusted || event.timeStamp - touched > 1000) return
      event.stopImmediatePropagation()
      held = event
    },
    on
  )
  window.addEventListener(
    "click",
    () => {
      const from = held
      held = undefined
      touched = -Infinity
      if (from)
        setTimeout(() =>
          from.target?.dispatchEvent(new MouseEvent("mousemove", from))
        )
    },
    on
  )
  return () => stop.abort()
}
