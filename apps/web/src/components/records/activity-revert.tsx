import { lazy, Suspense } from "react"
import type { RevertGroup } from "./activity-revert-dialog"

// What undoing the picked changes will do loads only when asked.
const ActivityRevertDialog = lazy(() => import("./activity-revert-dialog"))

/** Undo what was picked in Activity, after saying what will go back. */
export function ActivityRevert(props: {
  groups: RevertGroup[]
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  return (
    <Suspense fallback={null}>
      <ActivityRevertDialog {...props} />
    </Suspense>
  )
}
