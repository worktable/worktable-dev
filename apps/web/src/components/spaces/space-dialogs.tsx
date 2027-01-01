import { lazy, Suspense, useState } from "react"
import { AlertTriangle, Pencil, Trash2 } from "lucide-react"
import { recognitionColor } from "@worktable/types/recognition"
import { Button } from "@worktable/ui/components/button"
import { DeferredMount } from "@worktable/ui/components/deferred-mount"
import { Input } from "@worktable/ui/components/input"
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
  ResponsiveDialogDescription,
  ResponsiveDialogBody,
  ResponsiveDialogFooter,
} from "@worktable/ui/components/responsive-dialog"
import { useIsMobile } from "@/hooks/use-mobile"
import type { SpaceView } from "@/lib/api"
import { useSpaceChanges } from "@/lib/space-changes"
import { ShareSpaceDialog } from "./share-space-action"

// Loaded when first opened: the icon catalog and colors stay off startup.
const SpaceAppearanceDialog = lazy(() =>
  import("./space-appearance-dialog").then((module) => ({
    default: module.SpaceAppearanceDialog,
  }))
)
const SpaceAccessEditor = lazy(() =>
  import("./space-access-editor").then((module) => ({
    default: module.SpaceAccessEditor,
  }))
)

export type SpaceDialog = "share" | "access" | "rename" | "look" | "delete"

/** The one that is open, for what a menu only starts. */
export function SpaceDialogs({
  space,
  open,
  close,
}: {
  space: SpaceView
  open: SpaceDialog | null
  close: () => void
}) {
  const { rename, look, remove } = useSpaceChanges(space.id)
  return (
    <>
      {open === "share" && (
        <Suspense fallback={null}>
          <ShareSpaceDialog spaceId={space.id} name={space.name} close={close} />
        </Suspense>
      )}
      {open === "access" && (
        <Suspense fallback={null}>
          <SpaceAccessEditor spaceId={space.id} onClose={close} />
        </Suspense>
      )}
      <DeferredMount active={open === "rename"}>
        <SpaceRenameDialog
          open={open === "rename"}
          onClose={close}
          onRename={(name) => void rename(name)}
          currentName={space.name}
        />
      </DeferredMount>
      <DeferredMount active={open === "delete"}>
        <SpaceDeleteDialog
          open={open === "delete"}
          onClose={close}
          onConfirm={() => void remove()}
          spaceName={space.name}
        />
      </DeferredMount>
      {open === "look" && (
        <Suspense fallback={null}>
          <SpaceAppearanceDialog
            open
            onClose={close}
            onSelect={(icon) => void look({ icon })}
            currentIcon={space.icon}
            currentColor={recognitionColor(space.settings?.color, space.id)}
            onSelectColor={(color) => look({ color })}
          />
        </Suspense>
      )}
    </>
  )
}

// ── Rename Dialog ────────────────────────────────────────────

function SpaceRenameDialog({
  open,
  onClose,
  onRename,
  currentName,
}: {
  open: boolean
  onClose: () => void
  onRename: (newName: string) => void
  currentName: string
}) {
  const [newName, setNewName] = useState(currentName)
  const isMobile = useIsMobile()
  // It starts from the current name each time it opens.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setNewName(currentName)
  }

  const handleRename = () => {
    if (hasChanged) onRename(newName.trim())
    onClose()
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && newName.trim()) {
      handleRename()
    }
  }

  const hasChanged = newName.trim() !== "" && newName.trim() !== currentName

  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-lg bg-surface-tint">
            <Pencil className="h-5 w-5 text-primary" />
          </div>
          <ResponsiveDialogTitle>Rename Space</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Enter a new name for this space.
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <ResponsiveDialogBody>
          <div className="space-y-2">
            <label htmlFor="space-new-name" className="text-sm font-medium">
              New name
            </label>
            <Input
              id="space-new-name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={handleKeyDown}
              className="h-9"
              autoFocus={!isMobile}
            />
          </div>
        </ResponsiveDialogBody>

        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={handleRename} disabled={!hasChanged}>
            Rename
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

// ── Delete Dialog ────────────────────────────────────────────

function SpaceDeleteDialog({
  open,
  onClose,
  onConfirm,
  spaceName,
}: {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  spaceName: string
}) {
  const handleConfirm = () => {
    onConfirm()
    onClose()
  }

  return (
    <ResponsiveDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <ResponsiveDialogContent>
        <ResponsiveDialogHeader>
          <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-lg bg-destructive/10">
            <Trash2 className="h-5 w-5 text-destructive" />
          </div>
          <ResponsiveDialogTitle>Delete Space</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            Are you sure you want to delete{" "}
            <span className="font-medium text-foreground">
              &ldquo;{spaceName}&rdquo;
            </span>
            ?
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>

        <ResponsiveDialogBody>
          <div className="flex items-start gap-3 rounded-lg border border-warning/25 bg-warning/5 p-3 text-sm">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
            <p className="text-muted-foreground">
              This space and all its documents and HTML docs will be moved to
              trash.
            </p>
          </div>
        </ResponsiveDialogBody>

        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={handleConfirm}>
            Delete
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
