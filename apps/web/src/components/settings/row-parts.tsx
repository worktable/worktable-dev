import type { ReactNode } from "react"
import { ChevronDown, Trash2 } from "lucide-react"
import { Button } from "@worktable/ui/components/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@worktable/ui/components/dropdown-menu"
import { cn } from "@worktable/ui/lib/utils"
import { useDrawerPortal } from "@/hooks/use-drawer-portal"

/**
 * One person, invitation or agent in a Settings list. Its role, access or
 * status and the remove button sit in fixed columns, so they line up down the
 * list. `wide` makes room for a longer status, such as Read and Reply. A list
 * whose rows have no remove button at all leaves `action` out, and its rows
 * drop that column.
 */
export function PersonRow({
  avatar,
  name,
  detail,
  status,
  action,
  wide = false,
}: {
  avatar: ReactNode
  name: ReactNode
  detail?: ReactNode
  status: ReactNode
  action?: ReactNode
  wide?: boolean
}) {
  const column = action !== undefined
  return (
    <li
      className={cn(
        "grid min-h-14 items-center gap-3 px-1 py-2",
        wide
          ? column
            ? "grid-cols-[auto_minmax(0,1fr)_9rem_2rem]"
            : "grid-cols-[auto_minmax(0,1fr)_9rem]"
          : "grid-cols-[auto_minmax(0,1fr)_7rem_2rem]"
      )}
    >
      {avatar}
      <div className="min-w-0">
        <p className="truncate text-sm font-medium text-foreground">{name}</p>
        {detail ? (
          <p className="truncate text-xs text-muted-foreground">{detail}</p>
        ) : null}
      </div>
      <div className="flex">{status}</div>
      {column ? <div className="flex justify-end">{action}</div> : null}
    </li>
  )
}

/** A role or status that opens choices; its text starts where a plain label's does. */
export function RowSelect({
  label,
  aria,
  disabled,
  children,
}: {
  label: string
  aria: string
  disabled?: boolean
  children: ReactNode
}) {
  const [ref, container] = useDrawerPortal<HTMLSpanElement>()
  return (
    // The wrapper only finds the drawer; the menu keeps its trigger's ref.
    <span ref={ref} className="contents">
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              aria-label={aria}
              className="w-full justify-between px-2 font-normal text-muted-foreground"
            />
          }
        >
          {label}
          <ChevronDown className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-72"
          container={container}
        >
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

export function RowLabel({ children }: { children: ReactNode }) {
  return <span className="px-2 text-sm text-muted-foreground">{children}</span>
}

export function RemoveButton({
  label,
  disabled,
  onClick,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      disabled={disabled}
      className="text-muted-foreground hover:text-destructive"
      onClick={onClick}
    >
      <Trash2 className="size-4" />
    </Button>
  )
}
