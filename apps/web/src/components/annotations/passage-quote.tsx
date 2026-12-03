import type { ReactNode } from "react"
import { cn } from "@worktable/ui/lib/utils"

/** The passage a comment refers to. */
export function PassageQuote({
  as: Element = "blockquote",
  presentation = "composer",
  removed = false,
  className,
  children,
}: {
  as?: "blockquote" | "span"
  presentation?: "composer" | "inline"
  /** The words are no longer in the Doc. */
  removed?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <Element
      className={cn(
        "block border-s-2 text-[0.8125rem] leading-5 wrap-break-word",
        presentation === "inline"
          ? "border-accent-bronze ps-2 text-reading-foreground"
          : "rounded-e-md border-accent-bronze/70 bg-accent-bronze/10 px-2.5 py-1 text-reading-foreground",
        removed && "border-accent-bronze/45 text-muted-foreground line-through decoration-muted-foreground/50",
        className
      )}
    >
      {children}
    </Element>
  )
}
