import type { ComponentProps, ReactNode } from "react"
import { Pencil } from "lucide-react"
import { cn } from "@worktable/ui/lib/utils"

/**
 * A logo or photo in Settings, which opens its picker. It takes a popover
 * trigger's props when a picker opens beside it.
 */
export function EditMarkButton({
  label,
  round,
  disabled,
  className,
  children,
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  label: string
  round?: boolean
  children?: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      {...props}
      disabled={disabled}
      className={cn(
        "group relative shrink-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-default",
        round ? "rounded-full" : "rounded-[25%]",
        className
      )}
    >
      <span className="block transition-[filter] duration-150 group-hover:brightness-95 group-disabled:brightness-100">
        {children}
      </span>
      {disabled ? null : (
        <span
          aria-hidden
          className="absolute -right-1 -bottom-1 flex size-[18px] items-center justify-center rounded-full border border-border bg-popover text-muted-foreground shadow-xs"
        >
          <Pencil className="size-2.5" />
        </span>
      )}
    </button>
  )
}
