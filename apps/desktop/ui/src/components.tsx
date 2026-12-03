import { useState, type ReactNode } from "react"
import { AlertTriangle, ChevronLeft } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@worktable/ui/components/dialog"
import { cn } from "@worktable/ui/lib/utils"
import iconUrl from "../worktable-icon.svg"

export function BrandMark({ className }: { className?: string }) {
  return (
    <img
      src={iconUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn(
        "glow-primary block size-14.5 shrink-0 rounded-full",
        className
      )}
    />
  )
}

/** Operational state titles use the body face at a larger semibold weight. */
export function StateTitle({
  children,
  id,
}: {
  children: ReactNode
  id?: string
}) {
  return (
    <h1
      id={id}
      className="max-w-[500px] text-[clamp(26px,3vw,32px)] leading-[1.2] font-semibold tracking-[-0.01em] text-balance"
    >
      {children}
    </h1>
  )
}

/** Major page headings use the display face. */
export function DisplayTitle({
  children,
  id,
  className,
}: {
  children: ReactNode
  id?: string
  className?: string
}) {
  return (
    <h1
      id={id}
      className={cn(
        "font-display text-[clamp(36px,4.2vw,48px)] leading-[1.08] font-medium tracking-[-0.005em] text-balance",
        className
      )}
    >
      {children}
    </h1>
  )
}

export function AlertMark() {
  return (
    <span
      aria-hidden="true"
      className="mb-4.5 grid size-9 place-items-center rounded-full bg-destructive/10 text-sm font-semibold text-destructive"
    >
      !
    </span>
  )
}

export function BackButton({
  onClick,
  disabled,
}: {
  onClick: () => void
  disabled?: boolean
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="mb-5 -ml-2.5 self-start pr-3 pl-2 text-muted-foreground hover:text-foreground"
      aria-label="Back to connection options"
      onClick={onClick}
      disabled={disabled}
    >
      <ChevronLeft aria-hidden="true" />
      Back
    </Button>
  )
}

export type Tone = "neutral" | "info" | "success" | "warning" | "error"

const toneDot: Record<Tone, string> = {
  neutral: "bg-muted-foreground/70",
  info: "bg-primary-text",
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-destructive",
}

/** A short status line under a control, marked by a tone dot. */
export function InlineMessage({
  message,
  tone = "neutral",
  className,
}: {
  message: string
  tone?: Tone
  className?: string
}) {
  return (
    <p
      role="status"
      aria-live="polite"
      data-tone={message ? tone : "neutral"}
      className={cn(
        "relative min-h-5 pl-[15px] text-[13px] text-pretty text-muted-foreground",
        !message && "invisible",
        className
      )}
    >
      {message ? (
        <span
          aria-hidden="true"
          className={cn(
            "absolute top-[0.62em] left-px size-1.5 rounded-full",
            toneDot[tone]
          )}
        />
      ) : null}
      {message}
    </p>
  )
}

export function PathWell({
  path,
  title,
  className,
}: {
  path: string
  title?: string
  className?: string
}) {
  return (
    <div
      className={cn(
        "well flex min-w-0 flex-col gap-1.5 rounded-lg border border-input px-3.5 py-3",
        className
      )}
    >
      <span className="text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase">
        Location
      </span>
      <code
        title={title ?? path}
        className="truncate font-mono text-xs text-code-accent"
      >
        {path}
      </code>
    </div>
  )
}

export interface Confirmation {
  title: string
  description: ReactNode
  confirmLabel: string
  destructive?: boolean
  onConfirm: () => void
  /**
   * What the question is about (the screen and connection it was asked on).
   * It closes once that is no longer what the shell shows.
   */
  scope: string
}

/**
 * The app's confirmation dialog, built on the shared Dialog. (The shared
 * ConfirmDialog adapts to phones through a drawer that injects its own
 * stylesheet, which the shell's content security policy refuses.)
 */
export function ConfirmationDialog({
  confirmation,
  onClose,
}: {
  confirmation: Confirmation | null
  onClose: () => void
}) {
  // Keep the last request on screen while the dialog animates closed.
  const [shown, setShown] = useState(confirmation)
  if (confirmation && confirmation !== shown) setShown(confirmation)
  const destructive = shown?.destructive ?? false
  return (
    <Dialog
      open={confirmation !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent showCloseButton={false} className="sm:max-w-md">
        {shown ? (
          <>
            <DialogHeader className="pb-4">
              <div
                className={cn(
                  "mb-1 flex size-10 items-center justify-center rounded-lg",
                  destructive ? "bg-destructive/10" : "bg-surface-tint"
                )}
              >
                <AlertTriangle
                  aria-hidden="true"
                  className={cn(
                    "size-5",
                    destructive ? "text-destructive" : "text-primary"
                  )}
                />
              </div>
              <DialogTitle>{shown.title}</DialogTitle>
              <DialogDescription>{shown.description}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                variant={destructive ? "destructive" : "default"}
                // Only an open question can be answered, not one closing.
                disabled={confirmation === null}
                onClick={() => {
                  if (!confirmation) return
                  onClose()
                  confirmation.onConfirm()
                }}
              >
                {shown.confirmLabel}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
