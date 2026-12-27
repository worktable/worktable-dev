import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@worktable/ui/components/empty"

/** A page or tab with nothing in it: what it is for, and what to do next. */
export function EmptyPlace({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon
  title: string
  description?: string
  /** Its actions. */
  children?: ReactNode
}) {
  return (
    <Empty className="min-h-72 animate-in duration-300 fade-in-50 motion-reduce:animate-none">
      <EmptyHeader>
        <EmptyMedia
          variant="icon"
          className="size-12 rounded-2xl bg-surface-tint text-muted-foreground [&_svg:not([class*='size-'])]:size-5"
        >
          <Icon />
        </EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description && <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {children && (
        <EmptyContent className="flex-row flex-wrap justify-center">
          {children}
        </EmptyContent>
      )}
    </Empty>
  )
}
