/**
 * An iPhone sends a tap as a mouse that moves and then clicks. If anything new
 * shows on the move, it takes the tap for a hover and never clicks, so showing
 * a block's handle cost the tap that would have put the cursor there. This
 * holds the move back until after the click.
 */
export function tapBeforeHover(root: HTMLElement) {
  let touched = -Infinity
  const again = new WeakSet<Event>()
  let held: MouseEvent | undefined
  const touch = (event: PointerEvent) => {
    touched = event.pointerType === "touch" ? event.timeStamp : -Infinity
    held = undefined
  }
  const move = (event: MouseEvent) => {
    if (again.has(event) || event.timeStamp - touched > 1000) return
    if (!root.contains(event.target as Node)) return
    event.stopImmediatePropagation()
    held = event
  }
  const click = () => {
    const from = held
    held = undefined
    if (!from) return
    setTimeout(() => {
      if (!from.target || !root.isConnected) return
      const { clientX, clientY } = from
      const event = new MouseEvent("mousemove", {
        bubbles: true,
        clientX,
        clientY,
      })
      again.add(event)
      from.target.dispatchEvent(event)
    })
  }
  // On the window, ahead of the editor's own listeners on the document.
  window.addEventListener("pointerdown", touch, true)
  window.addEventListener("mousemove", move, true)
  window.addEventListener("click", click, true)
  return () => {
    window.removeEventListener("pointerdown", touch, true)
    window.removeEventListener("mousemove", move, true)
    window.removeEventListener("click", click, true)
  }
}
