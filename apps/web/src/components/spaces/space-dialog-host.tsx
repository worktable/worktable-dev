import { lazy } from "react"
import { DeferredMount } from "@worktable/ui/components/deferred-mount"
import type { SpaceView } from "@/lib/api"

const SpaceDialogs = lazy(() => import("./space-dialogs"))

export type SpaceDialog = "share" | "access" | "rename" | "look" | "delete"

export interface SpaceDialogsProps {
  space: SpaceView
  open: SpaceDialog | null
  close: () => void
}

/** What a Space's menu opens, loaded when first asked for. */
export function SpaceDialogHost(props: SpaceDialogsProps) {
  return (
    <DeferredMount active={props.open !== null}>
      <SpaceDialogs {...props} />
    </DeferredMount>
  )
}
