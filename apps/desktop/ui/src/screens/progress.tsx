import { Button } from "@worktable/ui/components/button"
import { BrandMark } from "../components"
import { Page } from "../frame"

/**
 * The full transition screen: the filled icon, one stable heading, one live
 * status line and an indeterminate cobalt line (DESIGN_SYSTEM.md).
 */
export function ProgressScreen({
  message,
  direction,
  onCancel,
}: {
  message: string
  direction: "forward" | "back" | "replace"
  onCancel?: () => void
}) {
  return (
    <Page layout="focused" direction={direction} labelledBy="progress-title">
      <BrandMark className="mb-5.5 size-16" />
      <h1
        id="progress-title"
        className="font-display text-[clamp(34px,4vw,44px)] leading-[1.1] font-medium"
      >
        Preparing Worktable
      </h1>
      <p
        role="status"
        aria-live="polite"
        className="mt-3.5 min-h-[22px] text-sm text-muted-foreground"
      >
        {message}
      </p>
      <div
        aria-hidden="true"
        className="mt-8 h-[3px] w-[min(280px,70vw)] overflow-hidden rounded-full bg-surface-tint"
      >
        <span className="progress-travel block h-full rounded-full bg-primary" />
      </div>
      {onCancel ? (
        <Button
          variant="ghost"
          className="mt-6 text-muted-foreground"
          onClick={onCancel}
        >
          Cancel
        </Button>
      ) : null}
    </Page>
  )
}
