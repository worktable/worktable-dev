import type { ComponentProps } from "react"
import { cn } from "@worktable/ui/lib/utils"

/**
 * The words a comment is about, marked in bronze as the Doc marks them, so
 * the comment and its passage read as one.
 */
export function PassageQuote({
  removed = false,
  className,
  ...props
}: ComponentProps<"blockquote"> & {
  /** The words are no longer in the Doc. */
  removed?: boolean
}) {
  return (
    <blockquote
      className={cn(
        "rounded-e-md border-s-2 border-accent-bronze/70 bg-accent-bronze/10 px-2.5 py-1 text-[0.8125rem] leading-5 break-words text-reading-foreground",
        removed &&
          "border-accent-bronze/35 bg-transparent text-muted-foreground line-through decoration-muted-foreground/50",
        className
      )}
      {...props}
    />
  )
}
