import { lazy, Suspense, useEffect, useState } from "react"
import { onOpenMove, type MoveTarget } from "@/lib/move-item"

const MoveDialog = lazy(() =>
  import("./move-dialog").then((module) => ({ default: module.MoveDialog }))
)

/**
 * The one Move dialog. Row menus, list rows and page menus open it with
 * openMove; its code loads the first time one does.
 */
export function MoveHost() {
  // Each open starts fresh, even for the item moved last time.
  const [target, setTarget] = useState<(MoveTarget & { seq: number }) | null>(
    null
  )
  // Kept after closing, so the dialog can animate away.
  const [open, setOpen] = useState(false)
  useEffect(
    () =>
      onOpenMove((next) => {
        setTarget((last) => ({ ...next, seq: (last?.seq ?? 0) + 1 }))
        setOpen(true)
      }),
    []
  )
  if (!target) return null
  return (
    <Suspense fallback={null}>
      <MoveDialog
        key={target.seq}
        target={target}
        open={open}
        onClose={() => setOpen(false)}
      />
    </Suspense>
  )
}
