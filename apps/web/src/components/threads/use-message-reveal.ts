import { useEffect, useRef, useState } from "react"

export function useMessageReveal() {
  // On a touch screen a tap on the message shows its time and actions, which
  // a pointer gets by hovering; a tap anywhere else hides them again.
  const [active, setActive] = useState(false)
  const rowRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!active) return
    const hide = (event: PointerEvent) => {
      if (!rowRef.current?.contains(event.target as Node)) setActive(false)
    }
    document.addEventListener("pointerdown", hide)
    return () => document.removeEventListener("pointerdown", hide)
  }, [active])
  const toggleOnTap = (event: { target: EventTarget }) => {
    if (!window.matchMedia("(hover: none)").matches) return
    const target = event.target as HTMLElement
    if (
      target.closest("a,button,input,textarea,[role=button],[data-popup-open]")
    )
      return
    setActive((current) => !current)
  }
  return { active, rowRef, toggleOnTap }
}
