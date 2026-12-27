// Every dialog, sheet, popover, menu and lightbox open on the page, so the
// phone's Back closes the top one.

import { useEffect, useRef, useState } from "react"
import { followOverlays } from "@worktable/ui/lib/overlays"
import { send } from "./bridge"

// One on its way out still fades, and no longer dims.
const BACKDROP = '.dialog-backdrop:not([data-closed], [data-state="closed"])'

const open: { close: () => void }[] = []
let told = false
let dimmed = false
let telling = false

function tell(): void {
  if (telling) return
  telling = true
  // One overlay giving way to another in the same update is no change.
  queueMicrotask(() => {
    telling = false
    // A dialog dims the page; a menu or popover doesn't.
    const dims = open.length > 0 && !!document.querySelector(BACKDROP)
    if (told === open.length > 0 && dimmed === dims) return
    told = open.length > 0
    dimmed = dims
    send({ type: "overlay", open: told, dims })
  })
}

function shown(close: () => void): () => void {
  const overlay = { close }
  open.push(overlay)
  tell()
  return () => {
    open.splice(open.indexOf(overlay), 1)
    tell()
  }
}

/** Close the top overlay; false when none is open. */
export function closeTopOverlay(): boolean {
  const top = open.at(-1)
  top?.close()
  return top !== undefined
}

/** Close them all, as leaving the page does in a browser. */
export function closeOverlays(): void {
  for (const overlay of [...open].reverse()) overlay.close()
}

function useShown(isOpen: boolean, close: () => void): void {
  const latest = useRef(close)
  useEffect(() => {
    latest.current = close
  })
  useEffect(
    () => (isOpen ? shown(() => latest.current()) : undefined),
    [isOpen]
  )
}

/** Why an overlay closed, as Base UI tells it. Back means what Escape does. */
function backDetails() {
  return {
    reason: "escape-key",
    event: new KeyboardEvent("keydown", { key: "Escape" }),
    trigger: undefined,
    isCanceled: false,
    isPropagationAllowed: false,
    cancel() {
      this.isCanceled = true
    },
    allowPropagation() {
      this.isPropagationAllowed = true
    },
  }
}

export function trackOverlays(): void {
  followOverlays({
    shown: useShown,
    // An overlay that keeps its own state keeps it here instead, so Back can
    // close it as its owner would.
    root: function useRoot(props) {
      const [own, setOwn] = useState(props.defaultOpen ?? false)
      const isOpen = props.open ?? own
      const change = (
        next: boolean,
        ...details: [{ isCanceled?: boolean }?, ...unknown[]]
      ) => {
        props.onOpenChange?.(next, ...details)
        if (!details[0]?.isCanceled) setOwn(next)
      }
      useShown(isOpen, () => change(false, backDetails()))
      return { ...props, open: isOpen, onOpenChange: change }
    },
  })
}
