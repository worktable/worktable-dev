import { Library as LibraryIcon } from "lucide-react"
import { useState } from "react"
import { skillNameFrom } from "@worktable/types"
import { Button } from "@worktable/ui/components/button"
import { Input } from "@worktable/ui/components/input"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@worktable/ui/components/responsive-dialog"
import { LibrarySelect } from "@/components/library/library-picker"
import { useIsMobile } from "@/hooks/use-mobile"
import { type LibraryRef } from "@/lib/library"
import { useLibraryActions } from "@/lib/library-actions"
import { useLibraryChoice } from "@/lib/library-choice"

/** Add a Doc to a library: the Worktable's, its Space's, or an agent's. */
export function AddToLibraryDialog({
  spaceId,
  docPath,
  title,
  library: offered,
  onClose,
}: {
  spaceId: string
  docPath: string
  title: string
  /** The library offered first; the Doc's own Space otherwise. */
  library?: LibraryRef
  onClose: () => void
}) {
  const isMobile = useIsMobile()
  const { add } = useLibraryActions()
  // The Doc's own Space is the narrowest library, so it is the one offered first.
  const choice = useLibraryChoice({
    spaceId,
    initial:
      offered?.kind === "worktable" || offered?.kind === "agent"
        ? offered
        : { kind: "space", spaceId },
  })
  const [name, setName] = useState(() => skillNameFrom(title))
  const [description, setDescription] = useState("")
  const [pending, setPending] = useState(false)
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ready = name.trim() !== "" && description.trim() !== ""
  const checking = choice.checking

  const submit = async () => {
    if (pending || !ready || checking) return
    setPending(true)
    setError(null)
    const refused = await add({
      spaceId,
      path: docPath,
      name: name.trim(),
      description: description.trim(),
      library: choice.library,
    })
    setPending(false)
    if (refused) setError(refused)
    else onClose()
  }
  const submitOnEnter = (event: React.KeyboardEvent) => {
    if (event.key === "Enter") void submit()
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
          <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-lg bg-surface-tint">
            <LibraryIcon className="h-5 w-5 text-primary" />
          </div>
          <ResponsiveDialogTitle>Add to Library</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        <ResponsiveDialogBody>
          <div className="space-y-4">
            <LibrarySelect
              id="library-target"
              choice={choice}
              container={container}
              onChange={() => setError(null)}
            />
            <div className="space-y-2">
              <label
                htmlFor="library-name"
                className="block text-sm font-medium"
              >
                Name
              </label>
              <Input
                id="library-name"
                value={name}
                maxLength={64}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => {
                  setName(event.target.value)
                  setError(null)
                }}
                onKeyDown={submitOnEnter}
              />
            </div>
            <div className="space-y-2">
              <label
                htmlFor="library-description"
                className="block text-sm font-medium"
              >
                When to use
              </label>
              <Input
                id="library-description"
                value={description}
                maxLength={280}
                placeholder="For release notes, except internal builds"
                autoFocus={!isMobile}
                onChange={(event) => {
                  setDescription(event.target.value)
                  setError(null)
                }}
                onKeyDown={submitOnEnter}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "library-error" : undefined}
              />
            </div>
            {error && (
              <p
                id="library-error"
                role="alert"
                className="text-xs text-destructive"
              >
                {error}
              </p>
            )}
          </div>
        </ResponsiveDialogBody>
        <ResponsiveDialogFooter>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={!ready || pending || checking}
          >
            {pending ? "Adding…" : "Add"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}
