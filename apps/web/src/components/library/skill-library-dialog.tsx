import { useState } from "react"
import { Button } from "@worktable/ui/components/button"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
import { LibrarySelect } from "@/components/library/library-picker"
import { type LibraryEntry } from "@/lib/library"
import { useLibraryActions } from "@/lib/library-actions"
import { useLibraryChoice } from "@/lib/library-choice"

/**
 * Put a skill in another library, an agent's proposal still waiting
 * included. Its text and history stay as they are.
 */
export function SkillLibraryDialog({
  entry,
  onClose,
}: {
  entry: LibraryEntry
  onClose: () => void
}) {
  const { describe } = useLibraryActions()
  const choice = useLibraryChoice({
    spaceId: entry.doc.spaceId,
    initial: entry.library,
  })
  const [pending, setPending] = useState(false)
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ready = !choice.unchanged && !choice.checking

  const submit = async () => {
    if (pending || !ready) return
    setPending(true)
    setError(null)
    const refused = await describe(entry.id, { library: choice.library })
    setPending(false)
    if (refused) setError(refused)
    else onClose()
  }

  return (
    <ResponsiveDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <ResponsiveDialogContent ref={setContainer}>
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Change Library</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          <div className="space-y-2">
            <LibrarySelect
              id="skill-library"
              choice={choice}
              container={container}
              onChange={() => setError(null)}
            />
            {error && (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={!ready || pending}>
            {pending ? "Saving…" : "Save"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
